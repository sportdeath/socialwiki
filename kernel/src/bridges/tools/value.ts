import type { DocumentTools, Schema, Tool } from "./shared";
import { denied } from "./shared";
import type { TranscludeElement } from "../../transclude/element";

export type ValueContract = {
  get: string;
  receive: string;
  description: string;
  schema: Schema;
};

function report(error: unknown) {
  if (
    error instanceof DOMException &&
    ["AbortError", "InvalidStateError", "NotAllowedError"].includes(error.name)
  )
    return;
  reportError(error);
}

/** Read on demand. Providing a receiver also subscribes to the current and future values. */
export function publishValue<T extends Record<string, unknown>>(
  tools: DocumentTools,
  contract: ValueContract,
  read: () => T,
) {
  const lifetime = new AbortController();
  const receivers = new Set<Tool>();
  const send = (tool: Tool) => tools.call(tool, read(), { signal: lifetime.signal }).catch(report);
  void tools
    .register(
      {
        name: contract.get,
        description: "Read " + contract.description,
        outputSchema: contract.schema,
        execute: read,
      },
      { signal: lifetime.signal },
    )
    .catch(report);
  const stop = tools.watch({}, (tool, { via }) => {
    if (via !== parent || tool.name !== contract.receive) return;
    receivers.add(tool);
    void send(tool);
    return () => {
      receivers.delete(tool);
    };
  });
  return {
    changed() {
      for (const receiver of receivers) void send(receiver);
    },
    destroy() {
      stop();
      lifetime.abort();
    },
  };
}

/** A callback is an ordinary tool explicitly supplied to the selected child. */
export function receiveValue(
  tools: DocumentTools,
  child: TranscludeElement,
  contract: ValueContract,
  receive: (input: Record<string, unknown>) => void,
) {
  const lifetime = new AbortController();
  const { signal } = lifetime;
  void tools
    .register(
      {
        name: contract.receive,
        description: "Report " + contract.description,
        inputSchema: contract.schema,
        outputSchema: { type: "null" },
        execute(input, { via, direct }) {
          if (via !== child || !direct) throw denied();
          receive(input);
          return null;
        },
      },
      { signal },
    )
    .then((tool) => {
      if (!signal.aborted && child.isConnected)
        child.provideTool(tool, { requirePermission: false });
    })
    .catch(report);
  return () => lifetime.abort();
}
