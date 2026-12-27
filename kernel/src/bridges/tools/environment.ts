import type { DocumentTools, Tool, ToolDefinition } from "./shared";
import { resolverContract } from "../resolution/shared";
import { denied } from "./shared";
import type { TranscludeElement } from "../../transclude/element";
import type { BridgedServices } from "../shared";
import { handleDefaultNavigation } from "../navigation/default";
import type { NavigableTransclude } from "../navigation/shared";
import { traverseHistory } from "../history/parent";
import type { installNavigationParent } from "../navigation/parent";

/** The initial parent offers arrive asynchronously, even for parser-created transclusions. */
export async function callParent(
  tools: DocumentTools,
  name: string,
  input: Record<string, unknown>,
  signal?: AbortSignal,
) {
  signal?.throwIfAborted();
  const { promise, resolve, reject } = Promise.withResolvers<void>();
  const stop = tools.watch({}, (tool, { via }) => {
    if (via === parent && tool.name === name) resolve();
  });
  const abort = () => reject(signal?.reason);
  signal?.addEventListener("abort", abort, { once: true });
  try {
    await promise;
  } finally {
    stop();
    signal?.removeEventListener("abort", abort);
  }
  return tools.call(name, input, { signal });
}

// A successful navigation can itself destroy the document waiting for a reply.
export function notify(request: Promise<unknown>) {
  void request.catch((error) => {
    if (
      error?.name !== "AbortError" &&
      error?.name !== "InvalidStateError" &&
      error?.name !== "NotAllowedError" &&
      error?.name !== "NotFoundError"
    )
      reportError(error);
  });
}

export function installContainerTools({
  tools: { api, registerInternal },
  documentRoute,
  resolve,
  navigate = handleDefaultNavigation,
}: Pick<BridgedServices, "tools" | "documentRoute" | "resolve" | "navigate">) {
  const children = new Set<NavigableTransclude>();
  function fromChild(
    description: Omit<ToolDefinition, "execute">,
    run: (
      child: NavigableTransclude,
      input: Record<string, unknown>,
      signal: AbortSignal,
    ) => unknown,
  ) {
    return registerInternal({
      ...description,
      execute(input, { via, signal }) {
        if (!children.has(via as NavigableTransclude)) throw denied();
        return run(via as NavigableTransclude, input, signal);
      },
    });
  }
  const registrations = Promise.all([
    fromChild(
      {
        name: "navigate",
        description: "Request navigation relative to this document.",
        inputSchema: {
          type: "object",
          properties: { to: { type: "string" } },
          required: ["to"],
          additionalProperties: false,
        },
        outputSchema: { type: "null" },
      },
      (child, { to }) => {
        if (typeof to !== "string") throw new TypeError("Expected a destination.");
        navigate(child, to);
        return null;
      },
    ),
    fromChild(
      {
        name: "traverseHistory",
        description: "Move through tab history from a routed document.",
        inputSchema: {
          type: "object",
          properties: { delta: { type: "integer" } },
          required: ["delta"],
          additionalProperties: false,
        },
        outputSchema: { type: "null" },
      },
      (child, { delta }) => {
        traverseHistory(child, documentRoute, delta);
        return null;
      },
    ),
    fromChild(resolverContract, (_, { src }, signal) => resolve(src as string, signal)),
  ]);

  const defaults = { fallback: true, requirePermission: false };
  return function bind(
    child: TranscludeElement,
    navigation: ReturnType<typeof installNavigationParent>,
  ) {
    const revokers: (() => void)[] = [];
    children.add(child);
    let active = true;
    let routed = false;
    let history: Tool | undefined;
    let stopHistory: (() => void) | undefined;
    function syncHistory() {
      if (routed && history) {
        stopHistory ??= child.provideTool(history, defaults);
      } else {
        stopHistory?.();
        stopHistory = undefined;
      }
    }
    notify(
      registrations.then((tools) => {
        if (!active) return;
        for (const tool of tools) {
          if (tool.name === "traverseHistory") history = tool;
          else revokers.push(child.provideTool(tool, defaults));
        }
        syncHistory();
      }),
    );
    const stop = api.watch({}, (setter, { via, direct }) => {
      if (via !== child || !direct || setter.name !== "setQuery") return;
      return navigation.connect((input) => {
        // Publish traversal only while this child has a route. Recheck
        // independently at invocation in case the route just changed.
        routed = !!input.documentRoute;
        syncHistory();
        notify(api.call(setter, input));
      });
    });
    return () => {
      active = false;
      children.delete(child);
      stop();
      stopHistory?.();
      for (const revoke of revokers) revoke();
    };
  };
}

/** Advertise the query receiver only once the document can process its initial state. */
export function installQueryReceiver(tools: DocumentTools, setQuery: (value: unknown) => void) {
  function ready() {
    notify(
      tools.register({
        name: "setQuery",
        description: "Receive the current query and public route from the containing document.",
        inputSchema: {
          type: "object",
          required: ["query"],
          additionalProperties: false,
          properties: { query: { type: "string" }, documentRoute: { type: "object" } },
        },
        outputSchema: { type: "null" },
        execute(input, { via, direct }) {
          if (via !== parent || !direct) throw denied();
          setQuery(input);
          return null;
        },
      }),
    );
  }
  if (document.readyState === "complete") ready();
  else window.addEventListener("load", ready, { once: true });
}
