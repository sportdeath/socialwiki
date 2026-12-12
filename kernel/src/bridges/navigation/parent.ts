import type { EventsParent } from "../events/parent";
import {
  childDocumentRoute,
  type DocumentRouteState,
} from "./document-route";
import {
  dispatchNavigation,
  type NavigableTransclude,
  NAVIGATE_EVENT,
  NAVIGATION_READY_EVENT,
  QUERY_EVENT,
} from "./shared";
import { handleDefaultNavigation } from "./default";

export function installNavigationParent(
  host: NavigableTransclude,
  events: EventsParent,
  documentRoute: DocumentRouteState,
) {
  let query: string | undefined;
  let route: string | undefined;
  let ready = false;
  let redirectNotice: HTMLElement | undefined;
  let dismissedRedirect = false;

  function offerRedirect(to: string, followRequest: () => void) {
    if (redirectNotice || dismissedRedirect) return;
    const notice = document.createElement("aside");
    notice.className = "redirect-notice";
    const message = document.createElement("span");
    message.setAttribute("role", "status");
    message.textContent = `This page wants to open ${to}`;
    const follow = document.createElement("button");
    follow.textContent = "Follow redirect";
    follow.onclick = () => {
      notice.remove();
      redirectNotice = undefined;
      followRequest();
    };
    const stay = document.createElement("button");
    stay.textContent = "Stay here";
    stay.onclick = () => {
      dismissedRedirect = true;
      notice.remove();
      redirectNotice = undefined;
    };
    notice.append(message, follow, stay);
    host.shadowRoot?.append(notice);
    redirectNotice = notice;
  }

  const sendQuery = () => {
    if (!ready || query === undefined) return;
    const parentRoute = documentRoute.getDocumentRoute();
    const childRoute = parentRoute
      ? childDocumentRoute(parentRoute, route)
      : null;
    events.send(QUERY_EVENT, {
      query,
      ...(childRoute ? { documentRoute: childRoute } : {}),
    });
  };

  const stopRouteUpdates = documentRoute.onDocumentRouteChange(sendQuery);

  function receive(event: CustomEvent<unknown>) {
    if (event.type === NAVIGATE_EVENT) {
      const payload = event.detail;
      if (typeof payload !== "object" || payload === null) return;
      const { to } = payload as Record<string, unknown>;
      if (typeof to !== "string") return;

      event.preventDefault();
      dispatchNavigation(to, host, () =>
        handleDefaultNavigation(host, to),
      );
      return;
    }
    if (event.type !== NAVIGATION_READY_EVENT) return;
    event.preventDefault();

    // setQuery may run before the child is ready. Send its latest stored value
    // now and push subsequent changes directly.
    ready = true;
    sendQuery();
  }

  const stopListening = events.listen((event) => {
    const to = event.type === NAVIGATE_EVENT && (event.detail as { to?: unknown } | null)?.to;
    if (typeof to === "string" && !to.startsWith("?")) {
      if (host.hasAttribute("confirm-redirects") &&
          !(navigator.userActivation?.isActive && document.activeElement === host)) {
        event.preventDefault();
        offerRedirect(to, () => receive(event));
        return;
      }
      redirectNotice?.remove();
      redirectNotice = undefined;
    }
    receive(event);
  });

  return {
    destroy() {
      redirectNotice?.remove();
      stopListening();
      stopRouteUpdates();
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
