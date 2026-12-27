import { callParent } from "../tools/environment";
import type { DocumentTools } from "../tools/shared";
import { isResolvedDocument, type DocumentResolver } from "./shared";

/** The document creating a transclusion asks its own container for the source. */
export function installResolutionChild(tools: DocumentTools): DocumentResolver {
  return async (src, signal) => {
    const result = await callParent(tools, "resolveDocument", { src }, signal);
    if (!isResolvedDocument(result)) throw new TypeError("Resolver returned an invalid document");
    return result;
  };
}
