import { sourceFromElement } from "../source";
import {
  checkInput,
  checkOutput,
  describe,
  freeze,
  jsonObject,
  matching,
  validator,
} from "./schema";
import {
  denied,
  failure,
  gone,
  isObject,
  onAbort,
  readError,
  TOOLS_READY,
  type Tool,
  type DocumentTools,
  type ToolDefinition,
  type ToolEndpoint,
  type ToolIdentity,
  type ToolRoute,
  type JsonValue,
} from "./shared";
import type { EventsChild } from "../events/child";

type LocalEntry = {
  id: number;
  tool: Tool;
  route: ToolRoute;
  input: ReturnType<typeof validator>;
  output: ReturnType<typeof validator>;
  life: AbortController;
  internal?: boolean;
  execute?: ToolDefinition["execute"];
};

type Provision = {
  count: number;
  regular: number;
  guarded: number;
  publish(hidden: boolean): void;
  withdraw(): void;
};

async function receive(
  entry: LocalEntry,
  route: ToolRoute,
  caller: ToolIdentity,
  input: Record<string, unknown>,
  signal: AbortSignal,
) {
  signal.throwIfAborted();
  checkInput(entry.input, input);
  const context = Object.freeze({ ...route, caller: freeze(caller), signal });
  const event = new CustomEvent("toolcall", {
    bubbles: true,
    composed: true,
    cancelable: true,
    detail: Object.freeze({ ...context, tool: entry.tool, input: freeze(input) }),
  });
  const { via } = route;
  (via === parent ? window : via).dispatchEvent(event);
  signal.throwIfAborted();
  if (event.defaultPrevented) throw denied();
  if (!entry.execute) return { pass: true };
  const result = await entry.execute(input, context);
  signal.throwIfAborted();
  const text = JSON.stringify(result);
  if (text === undefined) throw new TypeError("Return text or a JSON value.");
  checkOutput(entry.output, JSON.parse(text));
  return { text };
}

export function installToolsChild(events: EventsChild) {
  const client = createToolsClient((port) => events.emit(TOOLS_READY, port, [port]));
  Object.defineProperty(window, "tools", { value: client.api });
  return client;
}

export type ToolClient = ToolEndpoint & {
  api: DocumentTools;
  registerInternal(spec: ToolDefinition): Promise<Tool>;
};

export function createToolsClient(connect: (port: MessagePort) => void): ToolClient {
  const { port1: port, port2 } = new MessageChannel();
  const send = (data: unknown, transfer: Transferable[] = []) => port.postMessage(data, transfer);
  // A local registration uses the same host-issued identity as a forwarded one.
  const ready = Promise.withResolvers<void>();
  let identity: ToolIdentity;
  const entries = new Map<number, LocalEntry>();
  const handles = new WeakMap<Tool, LocalEntry>();
  const context = {} as DocumentTools;
  const watchers = new Set<() => void>();
  const frames = new Map<number, HTMLElement>();
  const slots = new WeakMap<HTMLElement, number>();
  const waiting = new WeakSet<HTMLElement>();
  const provisions = new WeakMap<HTMLElement, Map<LocalEntry, Provision>>();
  const calls = new Map<number, (reply: Record<string, unknown>) => void>();
  const steps = new Map<number, AbortController>();
  let sequence = 0;
  let queued = false;
  let visibleEntries: Set<LocalEntry> | undefined;
  function change() {
    visibleEntries = undefined;
    if (queued) return;
    queued = true;
    queueMicrotask(() => {
      queued = false;
      for (const refresh of [...watchers]) refresh();
    });
  }
  function add(entry: LocalEntry) {
    entries.set(entry.id, entry);
    handles.set(entry.tool, entry);
    change();
  }
  function remove(id: number) {
    const entry = entries.get(id);
    if (!entry) return;
    entries.delete(id);
    handles.delete(entry.tool);
    entry.life.abort(gone());
    change();
  }

  // Internal handlers are for children only. Each provision chooses its own priority.
  context.register = (spec, options) => register(spec, options, false);
  async function register(
    spec: ToolDefinition,
    { signal, ...unknown }: { signal?: AbortSignal } = {},
    internal: boolean,
  ) {
    // Fail closed if a caller still requests a private registration.
    if (Object.keys(unknown).length)
      throw new TypeError("Tool registration accepts only a signal.");
    signal?.throwIfAborted();
    const { execute, ...fields } = spec;
    if (typeof execute !== "function") throw new TypeError("Missing execute callback.");
    const meta = describe(jsonObject(fields));
    const input = validator(meta.inputSchema),
      output = validator(meta.outputSchema);
    signal?.throwIfAborted();
    if (!identity) {
      const aborted = Promise.withResolvers<void>();
      const stop = signal && onAbort(signal, aborted.resolve);
      await Promise.race([ready.promise, aborted.promise]);
      stop?.();
      signal?.throwIfAborted();
      if (!identity) throw gone();
    }
    const id = -++sequence,
      life = new AbortController();
    function unregister() {
      if (!entries.has(id)) return;
      send({ kind: "unregister", id });
      remove(id);
    }
    const tool = Object.freeze(
      Object.defineProperty({ ...meta, source: identity, unregister }, "unregister", {
        enumerable: false,
      }),
    );
    if (signal) onAbort(life.signal, onAbort(signal, unregister));
    const route = Object.freeze({ via: window, direct: true });
    add({ tool, id, input, output, execute, internal, life, route });
    send({ kind: "register", id, json: JSON.stringify(meta), internal });
    return tool;
  }

  function visible() {
    return (visibleEntries ??= new Set([...entries.values()].filter((entry) => !entry.internal)));
  }

  context.watch = (schema, listener) => {
    const match = matching(schema);
    const cleanups = new Map<LocalEntry, () => void>();
    let previous: Set<LocalEntry> | undefined;
    let stopped = false;
    function runCleanups(keep?: ReadonlySet<LocalEntry>) {
      for (const [entry, cleanup] of cleanups) {
        if (keep?.has(entry)) continue;
        cleanups.delete(entry);
        try {
          cleanup();
        } catch (error) {
          reportError(error);
        }
      }
    }
    const refresh = () => {
      const before = previous;
      const current = visible();
      if (before === current) return;
      previous = current;
      // Clean up disappearing matches before offering replacements.
      runCleanups(current);
      for (const entry of current) {
        if (stopped) return;
        if (before?.has(entry) || entry.life.signal.aborted || !match(entry.tool)) continue;
        try {
          const cleanup = listener(entry.tool, entry.route);
          if (typeof cleanup !== "function") continue;
          // A listener can stop the watch before it returns its cleanup.
          if (stopped) cleanup();
          else cleanups.set(entry, cleanup);
        } catch (error) {
          reportError(error);
        }
      }
    };
    refresh();
    watchers.add(refresh);
    return () => {
      if (stopped) return;
      stopped = true;
      watchers.delete(refresh);
      previous = undefined;
      runCleanups();
    };
  };

  context.call = async (tool, input = {}, { signal } = {}) => {
    if (typeof tool === "string") {
      const matches = [...visible()].filter(
        (entry) => !entry.execute && entry.route.via === parent && entry.tool.name === tool,
      );
      if (!matches.length)
        throw new DOMException("No tool with that name was provided.", "NotFoundError");
      if (matches.length !== 1)
        throw new DOMException(
          "Ambiguous tool name. Choose a specific handle.",
          "InvalidStateError",
        );
      tool = matches[0].tool;
    }
    const entry = handles.get(tool);
    if (!entry) throw gone();
    const args = jsonObject(input);
    const active = signal ? AbortSignal.any([signal, entry.life.signal]) : entry.life.signal;
    active.throwIfAborted();
    checkInput(entry.input, args);
    const text = await new Promise<string>((resolve, reject) => {
      const call = ++sequence;
      const stop = onAbort(active, () => {
        if (calls.delete(call)) send({ kind: "cancel", call });
        reject(active.reason);
      });
      if (entry.execute) {
        receive(entry, entry.route, identity, args, active)
          .then((result) => resolve(result.text!), reject)
          .finally(stop);
        return;
      }
      calls.set(call, (reply) => {
        calls.delete(call);
        stop();
        if (typeof reply.text === "string") resolve(reply.text);
        else reject(readError(reply));
      });
      send({ kind: "call", call, id: entry.id, json: JSON.stringify(args) });
    });
    const result: JsonValue = JSON.parse(text);
    checkOutput(entry.output, result);
    return result;
  };

  port.onmessage = async ({ data }) => {
    const { kind, id, child, stepId } = data;
    if (kind === "identity") {
      identity = freeze(data.identity);
      ready.resolve();
      return;
    }
    if (kind === "remove") return remove(id);
    if (kind === "cancel") {
      steps.get(stepId)?.abort(gone());
      steps.delete(stepId);
      return;
    }
    if (kind === "reply") return calls.get(data.call)?.(data);
    const via = child ? frames.get(child) : parent;
    if (kind === "add") {
      if (!via) return;
      const meta = describe(data.meta);
      add({
        tool: Object.freeze({ ...meta, source: freeze(data.meta.source) }),
        route: Object.freeze({ via, direct: data.direct }),
        id,
        life: new AbortController(),
        input: validator(meta.inputSchema, true),
        output: validator(meta.outputSchema, true),
      });
      return;
    }
    if (kind !== "step") return;
    const controller = new AbortController();
    steps.set(stepId, controller);
    try {
      const entry = entries.get(id);
      if (!via || !entry || !isObject(data.input)) throw gone();
      const active = AbortSignal.any([controller.signal, entry.life.signal]);
      const answer = await receive(
        entry,
        { via, direct: data.direct },
        data.caller,
        data.input,
        active,
      );
      send({ kind: "answer", stepId, ...answer });
    } catch (error) {
      send({ kind: "answer", stepId, ...failure(error) });
    } finally {
      steps.delete(stepId);
    }
  };
  connect(port2);
  window.addEventListener("pagehide", (event) => {
    if (event.persisted) return;
    ready.resolve();
    send({ kind: "end" });
    for (const id of entries.keys()) remove(id);
    port.close();
  });

  function publish(host: HTMLElement) {
    const active = provisions.get(host);
    if (!active) return;
    const overrides = new Set<string>();
    for (const [entry, provision] of active) {
      if (provision.regular) overrides.add(entry.tool.name);
    }
    // Withdraw first. The host invalidates this route and all onward offers
    // before the child receives a replacement. Priority stays on this edge.
    for (const [entry, provision] of active) {
      if (!provision.regular) provision.publish(overrides.has(entry.tool.name));
    }
    for (const provision of active.values()) {
      if (provision.regular) provision.publish(false);
    }
  }
  return {
    api: context,
    registerInternal: (spec) => register(spec, {}, true),
    connect(childPort, host, signal) {
      const child = ++sequence;
      frames.set(child, host);
      slots.set(host, child);
      send(
        {
          kind: "attach",
          child,
          port: childPort,
          label: sourceFromElement(host),
          inherited: host.getAttribute("permission-scope") === "inherit",
        },
        [childPort],
      );
      const names = new MutationObserver(() =>
        send({ kind: "rename", child, name: sourceFromElement(host).name }),
      );
      names.observe(host, { attributes: true, attributeFilter: ["name"] });
      onAbort(signal, () => {
        names.disconnect();
        slots.delete(host);
        frames.delete(child);
        send({ kind: "detach", child });
        for (const entry of entries.values()) if (entry.route.via === host) remove(entry.id);
      });
      publish(host);
    },
    provide(host, tool, { requirePermission = true, fallback = false } = {}) {
      if (typeof requirePermission !== "boolean")
        throw new TypeError("Expected a boolean for requirePermission.");
      if (typeof fallback !== "boolean") throw new TypeError("Expected a boolean for fallback.");
      const entry = handles.get(tool);
      if (!entry) throw gone();
      if (!host.isConnected)
        throw new DOMException("Mount the receiving element first.", "NotFoundError");
      if (entry.route.via === host)
        throw new DOMException("Tool already comes from this branch.", "InvalidStateError");
      if (!provisions.has(host)) provisions.set(host, new Map());
      const active = provisions.get(host)!;
      // Independent callers share one visible handle until the last one revokes.
      let provision = active.get(entry);
      if (!provision) {
        const withdraw = () => {
          stop();
          active.delete(entry);
          const child = slots.get(host);
          if (child && child === sentTo) send({ kind: "withdraw", child, id: entry.id });
          publish(host);
        };
        const stop = onAbort(entry.life.signal, withdraw);
        let sentTo: number | undefined;
        let lastRequirement: boolean;
        provision = {
          count: 0,
          regular: 0,
          guarded: 0,
          withdraw,
          publish(hidden) {
            const child = slots.get(host);
            if (hidden) {
              if (child && child === sentTo) send({ kind: "withdraw", child, id: entry.id });
              sentTo = undefined;
              return;
            }
            const ask = this.guarded > 0;
            if (!child || (sentTo === child && lastRequirement === ask)) return;
            // While resolving a new src, only tighten an existing offer.
            // Never delegate new authority to the outgoing document.
            if (waiting.has(host) && (sentTo !== child || !ask)) return;
            send({ kind: "provide", child, id: entry.id, requirePermission: ask });
            sentTo = child;
            lastRequirement = ask;
          },
        };
        active.set(entry, provision);
      }
      provision.count++;
      if (!fallback) provision.regular++;
      if (requirePermission) provision.guarded++;
      publish(host);
      let revoked = false;
      return () => {
        if (revoked || active.get(entry) !== provision) return;
        revoked = true;
        if (!fallback) provision.regular--;
        if (requirePermission) provision.guarded--;
        if (--provision.count === 0) provision.withdraw();
        else publish(host);
      };
    },
    reset(host) {
      const active = provisions.get(host);
      provisions.delete(host);
      for (const provision of active?.values() ?? []) provision.withdraw();
    },
    resolving(host, pending) {
      if (pending) waiting.add(host);
      else if (waiting.delete(host)) publish(host);
    },
  };
}
