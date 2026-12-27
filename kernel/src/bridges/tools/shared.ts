export type Schema = Record<string, unknown>;
export type JsonValue =
  | null
  | boolean
  | number
  | string
  | JsonValue[]
  | { [key: string]: JsonValue };
export type ToolDescription = Readonly<{
  name: string;
  title: string;
  description: string;
  inputSchema: Schema;
  outputSchema: Schema;
  annotations: Record<string, unknown>;
}>;

/** Host-stamped Guard identity. Names describe the scope and confer no authority. */
export type ToolIdentity = Readonly<{ id: string; path: readonly string[] }>;
/** A document-local route. The same identity can have several live routes. */
export type ToolRoute = Readonly<{ via: Window | HTMLElement; direct: boolean }>;
type CallContext = ToolRoute & Readonly<{ caller: ToolIdentity; signal: AbortSignal }>;

export type ToolDefinition = Omit<ToolDescription, "title" | "annotations" | "inputSchema"> &
  Partial<Pick<ToolDescription, "title" | "annotations" | "inputSchema">> & {
    execute: (input: Record<string, unknown>, context: CallContext) => unknown;
  };

/** Only the original live object can be used as a handle. */
export type Tool = ToolDescription & Readonly<{ source: ToolIdentity }>;
export type Registration = Tool & { unregister(): void };
export type ProvideToolOptions = {
  /** Ask on each use by default. False preserves any upstream requirement. */
  requirePermission?: boolean;
  /** Offer only when this child has no regular provision of the same name. */
  fallback?: boolean;
};
export type ToolListener = (tool: Tool, route: ToolRoute) => void | (() => void);

export interface DocumentTools {
  register(definition: ToolDefinition, options?: { signal?: AbortSignal }): Promise<Registration>;
  /** Visit each current and future match. A returned cleanup runs once on disappearance or stop. */
  watch(schema: Schema, listener: ToolListener): () => void;
  /** A name requires exactly one provided match. A handle selects an exact registration. */
  call(
    tool: Tool | string,
    input?: Record<string, unknown>,
    options?: { signal?: AbortSignal },
  ): Promise<JsonValue>;
}

export type ToolCallEvent = CustomEvent<
  CallContext & Readonly<{ tool: Tool; input: Record<string, unknown> }>
>;

declare global {
  interface Window {
    readonly tools: DocumentTools;
  }
  interface WindowEventMap {
    toolcall: ToolCallEvent;
  }
  interface HTMLElementEventMap {
    toolcall: ToolCallEvent;
  }
}

export type ToolPermission = {
  caller: string[];
  provider: string[];
  name: string;
  description: string;
  input: Record<string, unknown>;
};
export type AskTool = (request: ToolPermission, signal: AbortSignal) => Promise<boolean>;

// Only the containing document assigns the child slot and identity. The
// top-level host has no public registry of its own.
export type ToolEndpoint = {
  connect(port: MessagePort, host: HTMLElement, signal: AbortSignal): void;
  provide?(host: HTMLElement, tool: Tool, options?: ProvideToolOptions): () => void;
  reset?(host: HTMLElement): void;
  resolving?(host: HTMLElement, pending: boolean): void;
};

export const TOOLS_READY = "sw-tools";
export const gone = () => new DOMException("Tool is no longer available.", "InvalidStateError");
export const denied = () => new DOMException("The call was declined.", "NotAllowedError");
export const isObject = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === "object" && !Array.isArray(value);
export function onAbort(signal: AbortSignal, fn: () => void) {
  signal.addEventListener("abort", fn, { once: true });
  return () => signal.removeEventListener("abort", fn);
}
export function failure(error: unknown) {
  return error instanceof Error || error instanceof DOMException
    ? { name: error.name, message: error.message }
    : { name: "Error", message: "Tool failed." };
}
export function readError(data: Record<string, unknown>) {
  const message = typeof data.message === "string" ? data.message : "Tool failed.";
  return data.name === "TypeError"
    ? new TypeError(message)
    : new DOMException(message, typeof data.name === "string" ? data.name : "Error");
}
