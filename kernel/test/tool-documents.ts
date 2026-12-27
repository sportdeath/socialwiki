import { onTestFinished, vi } from "vitest";
import { createToolsClient } from "../src/bridges/tools/child";
import { createRootTools } from "../src/bridges/tools/host";
import { installContainerTools } from "../src/bridges/tools/environment";
import { installNavigationParent } from "../src/bridges/navigation/parent";
import { createDocumentRouteState } from "../src/bridges/navigation/document-route";
import type { DocumentResolver } from "../src/bridges/resolution/shared";
import type { TranscludeElement } from "../src/transclude/element";

/** Use real ports, registrations and calls at both ends of one transclusion. */
export function connectDocuments(
  resolve: DocumentResolver = (src) => ({ srcdoc: src, query: "" }),
) {
  const sample = new MessageChannel();
  vi.stubGlobal("MessagePort", sample.port1.constructor);
  sample.port1.close();
  sample.port2.close();
  vi.stubGlobal("guard", { id: "document" });
  const ask = vi.fn(async () => false);
  const tools = createRootTools(["https://example.org"], ask);
  const documentRoute = createDocumentRouteState({
    rootUrl: "https://example.org",
    queryPrefix: "",
  });
  const install = installContainerTools({ tools, resolve, documentRoute });
  const child = document.createElement("sw-transclude") as TranscludeElement;
  Object.assign(child, {
    provideTool: (tool, options) => tools.provide!(child, tool, options),
    navigate: (to: string) => child.setAttribute("query", to),
  } satisfies Pick<TranscludeElement, "provideTool" | "navigate">);
  document.body.append(child);
  const life = new AbortController();
  const navigation = installNavigationParent(documentRoute);
  const unbind = install(child, navigation);
  const client = createToolsClient((port) => tools.connect(port, child, life.signal));
  onTestFinished(() => {
    unbind();
    navigation.destroy();
    life.abort();
    window.dispatchEvent(new Event("pagehide"));
    child.remove();
    vi.unstubAllGlobals();
  });
  return { container: tools.api, child, client: client.api, navigation, ask };
}
