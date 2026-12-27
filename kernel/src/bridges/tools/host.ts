import { createToolsClient } from "./child";
import { encodeGuardSiteId } from "@graffiti-garden/wrapper-data-guard";
import { sourceFromElement, validateSource, type SourceSegment } from "../source";
import { checkInput, checkOutput, describe, validator } from "./schema";
import {
  denied,
  failure,
  gone,
  isObject,
  onAbort,
  readError,
  type AskTool,
  type Tool,
  type ToolIdentity,
  type ToolEndpoint,
} from "./shared";

type DocumentConnection = {
  parent?: DocumentConnection;
  slot: number;
  port: MessagePort;
  label: SourceSegment;
  inherited: boolean;
  scope: string;
  children: Map<number, DocumentConnection>;
  offers: Map<number, Offer>;
  calls: Map<number, AbortController>;
  replies: Map<number, (data: Record<string, unknown>) => void>;
  next: number;
  closed: boolean;
};

/** The trusted root has no parent iframe. Give it the same client as any other container. */
export function createRootTools(path: readonly string[], ask: AskTool) {
  const host = createToolsHost(path, ask);
  // An inherited root adds no permission segment to the document path.
  const container = document.createElement("div");
  container.setAttribute("permission-scope", "inherit");
  container.setAttribute("name", "Social.Wiki");
  return createToolsClient((port) => host.connect(port, container, new AbortController().signal));
}

// An offer points to the precise preceding offer. Following these links
// reconstructs the call route without trusting any caller-provided path.
type Offer = {
  doc: DocumentConnection;
  id: number;
  previous?: Offer;
  /** Only this handoff. Upward discovery adds no permission requirement. */
  requirePermission: boolean;
  owner: DocumentConnection;
  meta: Tool;
  life: AbortController;
};

function ancestry(doc: DocumentConnection) {
  const path: DocumentConnection[] = [];
  for (let p: DocumentConnection | undefined = doc; p; p = p.parent) path.unshift(p);
  return path;
}

function identity(doc: DocumentConnection): ToolIdentity {
  return {
    id: doc.scope,
    path: ancestry(doc)
      .filter((p) => !p.inherited)
      .map((p) => p.label.name),
  };
}

// Keep local calls and registrations consistent with remote ones. Already
// published descriptions retain the names they had at registration.
function identify(doc: DocumentConnection) {
  send(doc, { kind: "identity", identity: identity(doc) });
  for (const child of doc.children.values()) identify(child);
}

function send(doc: DocumentConnection, message: unknown) {
  if (!doc.closed) doc.port.postMessage(message);
}

function withdraw(offer: Offer) {
  if (!offer.doc.offers.delete(offer.id)) return;
  if (offer.previous) send(offer.doc, { kind: "remove", id: offer.id });
  offer.life.abort(gone());
}

function advertise(doc: DocumentConnection, previous: Offer, requirePermission = false) {
  const up = previous.doc.parent === doc;
  const offer: Offer = {
    ...previous,
    id: ++doc.next,
    doc,
    previous,
    requirePermission,
    life: new AbortController(),
  };
  doc.offers.set(offer.id, offer);
  const stop = onAbort(previous.life.signal, () => withdraw(offer));
  onAbort(offer.life.signal, stop);
  send(doc, {
    kind: "add",
    id: offer.id,
    meta: offer.meta,
    child: up ? previous.doc.slot : 0,
    direct: offer.owner === previous.doc,
  });
  if (up && doc.parent) advertise(doc.parent, offer);
}

function close(doc: DocumentConnection) {
  if (doc.closed) return;
  doc.closed = true;
  doc.parent?.children.delete(doc.slot);
  for (const child of doc.children.values()) close(child);
  for (const call of doc.calls.values()) call.abort(gone());
  for (const offer of doc.offers.values()) withdraw(offer);
  doc.port.close();
}

// A relay may veto the call. Only the registered provider can supply the result.
function step(
  offer: Offer,
  from: DocumentConnection,
  caller: ToolIdentity,
  direct: boolean,
  input: unknown,
  signal: AbortSignal,
) {
  return new Promise<string | undefined>((resolve, reject) => {
    signal.throwIfAborted();
    const doc = offer.doc;
    const stepId = ++doc.next;
    const stop = onAbort(signal, () => {
      doc.replies.delete(stepId);
      send(doc, { kind: "cancel", stepId });
      reject(signal.reason);
    });
    doc.replies.set(stepId, (data) => {
      stop();
      doc.replies.delete(stepId);
      if (offer.previous && data.pass === true) resolve(undefined);
      else if (!offer.previous && typeof data.text === "string") resolve(data.text);
      else reject(readError(data));
    });
    const up = from.parent === doc;
    send(doc, {
      kind: "step",
      stepId,
      id: offer.id,
      input,
      child: up ? from.slot : 0,
      caller,
      direct,
    });
  });
}

// Inspect the live chain on every call. A change at a relay applies even to
// handles that its descendants discovered before the change.
function needsPermission(offer: Offer) {
  for (let hop: Offer | undefined = offer; hop; hop = hop.previous) {
    if (hop.requirePermission) return true;
  }
  return false;
}

async function invoke(offer: Offer, input: unknown, signal: AbortSignal, ask: AskTool) {
  const { doc, owner, meta } = offer;
  checkInput(validator(meta.inputSchema, true), input);
  const caller = identity(doc);
  if (needsPermission(offer)) {
    const allowed = await ask(
      {
        caller: ancestry(doc).map((p) => p.label.name),
        provider: ancestry(owner).map((p) => p.label.name),
        name: meta.name,
        description: meta.description,
        input,
      },
      signal,
    );
    signal.throwIfAborted();
    if (!allowed) throw denied();
  }
  let from = doc;
  for (let hop = offer.previous; hop; hop = hop.previous) {
    const text = await step(hop, from, caller, from === doc, input, signal);
    signal.throwIfAborted();
    if (text !== undefined) {
      checkOutput(validator(meta.outputSchema, true), JSON.parse(text));
      return text;
    }
    from = hop.doc;
  }
  throw gone();
}

/** Each frame owns one private port. Nested frames are introduced over
 * their actual parent's connection. No registry or permission bit is public. */
export function createToolsHost(rootPath: readonly string[], ask: AskTool): ToolEndpoint {
  function connect(
    port: MessagePort,
    slot: number,
    label: SourceSegment,
    inherited: boolean,
    parent?: DocumentConnection,
  ) {
    const path = parent
      ? ancestry(parent)
          .filter((p) => !p.inherited)
          .map((p) => p.label.id)
      : [];
    if (!inherited) path.push(label.id);
    const doc: DocumentConnection = {
      parent,
      slot,
      port,
      label,
      inherited,
      scope: encodeGuardSiteId([...rootPath, ...path]),
      children: new Map(),
      offers: new Map(),
      calls: new Map(),
      replies: new Map(),
      next: 0,
      closed: false,
    };
    parent?.children.set(slot, doc);
    identify(doc);
    let lastRegistration = 0;
    let lastChild = 0;
    port.onmessageerror = () => close(doc);
    port.onmessage = async ({ data }: MessageEvent<unknown>) => {
      if (doc.closed || !isObject(data)) return;
      const { kind, id, child, call, stepId } = data;
      try {
        if (kind === "end") return close(doc);
        if (
          kind === "attach" &&
          typeof child === "number" &&
          Number.isSafeInteger(child) &&
          child > lastChild &&
          data.port instanceof MessagePort
        ) {
          const [segment] = validateSource([data.label]);
          lastChild = child;
          connect(data.port, child, segment, data.inherited === true, doc);
          return;
        }
        if (kind === "rename" && typeof child === "number" && typeof data.name === "string") {
          const target = doc.children.get(child);
          if (target && target.label.name !== data.name) {
            target.label.name = data.name;
            if (!target.inherited) identify(target);
          }
          return;
        }
        if (kind === "detach" && typeof child === "number") {
          const target = doc.children.get(child);
          if (target) close(target);
          return;
        }
        if (kind === "answer" && typeof stepId === "number") return doc.replies.get(stepId)?.(data);
        if (kind === "cancel" && typeof call === "number") return doc.calls.get(call)?.abort();
        if (typeof id !== "number" || !Number.isSafeInteger(id)) return;
        if (kind === "register") {
          // Negative IDs belong to this document's own registrations. Positive
          // IDs are minted here, local to their receiving port, never reused.
          if (id >= lastRegistration || typeof data.json !== "string") return;
          // Discard any claimed source. Only the registering port determines it.
          const meta = { ...describe(JSON.parse(data.json)), source: identity(doc) };
          lastRegistration = id;
          const tool = {
            id,
            doc,
            owner: doc,
            meta,
            requirePermission: false,
            life: new AbortController(),
          };
          doc.offers.set(id, tool);
          if (doc.parent && data.internal !== true) advertise(doc.parent, tool);
          return;
        }
        const offer = doc.offers.get(id);
        if (kind === "unregister" && offer && !offer.previous) return withdraw(offer);
        if ((kind === "provide" || kind === "withdraw") && typeof child === "number" && offer) {
          const target = doc.children.get(child);
          if (!target || target === offer.previous?.doc) return;
          const current = Array.from(target.offers.values()).find(
            (item) => item.previous === offer,
          );
          if (kind === "withdraw") {
            if (current) withdraw(current);
          } else {
            // Only an explicit false waives this document's own check.
            const requirePermission = data.requirePermission !== false;
            if (current) current.requirePermission = requirePermission;
            else advertise(target, offer, requirePermission);
          }
          return;
        }
        if (
          kind !== "call" ||
          typeof call !== "number" ||
          !Number.isSafeInteger(call) ||
          doc.calls.has(call)
        )
          return;
        if (!offer?.previous || typeof data.json !== "string") throw gone();
        const work = new AbortController();
        const signal = AbortSignal.any([work.signal, offer.life.signal]);
        doc.calls.set(call, work);
        try {
          const text = await invoke(offer, JSON.parse(data.json), signal, ask);
          signal.throwIfAborted();
          send(doc, { kind: "reply", call, text });
        } finally {
          doc.calls.delete(call);
        }
      } catch (error) {
        if (kind === "call") send(doc, { kind: "reply", call, ...failure(error) });
        else if (kind === "register") send(doc, { kind: "remove", id });
      }
    };
    return doc;
  }
  return {
    connect(port, host, signal) {
      const root = connect(
        port,
        0,
        sourceFromElement(host),
        host.getAttribute("permission-scope") === "inherit",
      );
      onAbort(signal, () => close(root));
    },
  };
}
