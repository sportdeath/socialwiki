import { childDocumentRoute, type DocumentRouteState } from "../navigation/document-route";

/** A side transclusion must never traverse the tab's history. */
export function traverseHistory(
  host: HTMLElement,
  documentRoute: DocumentRouteState,
  delta: unknown,
) {
  if (typeof delta !== "number" || delta === 0 || (delta | 0) !== delta) return;
  const route = documentRoute.getDocumentRoute();
  const childRoute = host.getAttribute("route") ?? undefined;
  if (!route || !childDocumentRoute(route, childRoute)) return;
  window.history.go(delta);
}
