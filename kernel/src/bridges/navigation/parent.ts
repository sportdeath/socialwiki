import { childDocumentRoute, type DocumentRouteState, type DocumentRoute } from "./document-route";

type QuerySetter = (input: { query: string; documentRoute?: DocumentRoute }) => void;

export function installNavigationParent(documentRoute: DocumentRouteState) {
  let query: string | undefined;
  let route: string | undefined;
  const receivers = new Set<QuerySetter>();

  const sendQuery = (targets: Iterable<QuerySetter> = receivers) => {
    if (!receivers.size || query === undefined) return;
    const parentRoute = documentRoute.getDocumentRoute();
    const childRoute = parentRoute ? childDocumentRoute(parentRoute, route) : null;
    const input = childRoute ? { query, documentRoute: childRoute } : { query };
    for (const deliver of targets) deliver(input);
  };

  const stopRouteUpdates = documentRoute.onDocumentRouteChange(sendQuery);

  return {
    destroy() {
      stopRouteUpdates();
      receivers.clear();
    },
    connect(setQuery: QuerySetter) {
      receivers.add(setQuery);
      sendQuery([setQuery]);
      return () => receivers.delete(setQuery);
    },
    setRoute(nextRoute?: string) {
      route = nextRoute;
      sendQuery();
    },
    setQuery(nextQuery: string) {
      query = nextQuery;
      sendQuery();
    },
  };
}
