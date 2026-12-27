/**
 * The complete result of resolving a transclude's `src`. `srcdoc` identifies
 * the executable document, while `query` is replaceable state within it. Equal
 * `srcdoc` values can therefore be reused with different queries.
 */
export type ResolvedDocument = {
  srcdoc: string;
  query: string;
};

/**
 * Resolve `src` exactly as written by the transclude. The resolver owns its
 * URL or application-specific interpretation and should honor `signal` when
 * doing asynchronous work.
 */
export type DocumentResolver = (
  src: string,
  signal?: AbortSignal,
) => ResolvedDocument | Promise<ResolvedDocument>;

export function isResolvedDocument(value: unknown): value is ResolvedDocument {
  if (typeof value !== "object" || value === null) return false;
  const candidate = value as Record<string, unknown>;
  return (
    typeof candidate.srcdoc === "string" &&
    typeof candidate.query === "string"
  );
}

export const resolverContract = {
  name: "resolveDocument",
  description: "Resolve an address to a document and its query.",
  inputSchema: {
    type: "object", properties: { src: { type: "string" } },
    required: ["src"], additionalProperties: false,
  },
  outputSchema: {
    type: "object", required: ["srcdoc", "query"],
    properties: { srcdoc: { type: "string" }, query: { type: "string" } },
  },
};
