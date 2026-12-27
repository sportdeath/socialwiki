import type { DocumentTools } from "../tools/shared";
import { publishValue } from "../tools/value";
import { metadataContract, readDocumentMetadata } from "./shared";

/** Report only changes to serializable title/icon state. */
export function installDocumentMetadataChild(tools: DocumentTools) {
  let snapshot = readDocumentMetadata();
  const value = publishValue(tools, metadataContract, () => snapshot);
  function report() {
    const next = readDocumentMetadata();
    if (next.title === snapshot.title && next.icon === snapshot.icon) return;
    snapshot = next;
    value.changed();
  }

  const observer = new MutationObserver(report);
  observer.observe(document.head, {
    subtree: true,
    childList: true,
    characterData: true,
    attributes: true,
    attributeFilter: ["href", "rel"],
  });

  return {
    destroy() {
      observer.disconnect();
      value.destroy();
    },
  };
}
