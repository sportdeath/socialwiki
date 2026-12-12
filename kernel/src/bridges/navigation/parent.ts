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

  function navigate(to: string) {
    if (!to.startsWith("?")) {
      redirectNotice?.remove();
      redirectNotice = undefined;
    }
    dispatchNavigation(to, host, () => handleDefaultNavigation(host, to));
  }

  function offerRedirect(to: string) {
    if (redirectNotice || dismissedRedirect) return;
    const notice = document.createElement("aside");
    notice.className = "redirect-notice";
    const message = document.createElement("span");
    message.setAttribute("role", "status");
    message.textContent = `This page wants to open ${to}`;
    const follow = document.createElement("button");
    follow.textContent = "Follow redirect";
    follow.onclick = () => navigate(to);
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

  const stopListening = events.listen((event) => {
    if (event.type === NAVIGATE_EVENT) {
      const payload = event.detail;
      if (typeof payload !== "object" || payload === null) return;
      const { to } = payload as Record<string, unknown>;
      if (typeof to !== "string") return;

      event.preventDefault();
      // Relative queries update state inside the displayed document. Hold an
      // outgoing redirect if the user hasn't just interacted with this frame.
      if (host.hasAttribute("confirm-redirects") && !to.startsWith("?") &&
          !(navigator.userActivation?.isActive && document.activeElement === host)) {
        offerRedirect(to);
      } else {
        navigate(to);
      }
      return;
    }
    if (event.type !== NAVIGATION_READY_EVENT) return;
    event.preventDefault();

    // setQuery may run before the child is ready. Send its latest stored value
    // now and push subsequent changes directly.
    ready = true;
    sendQuery();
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
