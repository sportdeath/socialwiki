import type {
  GraffitiLoginEvent,
  GraffitiLogoutEvent,
  GraffitiSession,
  GraffitiSessionInitializedEvent,
} from "@graffiti-garden/api";
import { loadDocument } from "../../kernel/src/bridges/resolution/document";
import { lensesUrl } from "./utils/locator";
import { getSiteVersions } from "./utils/site-versions";
import { ErrorPage } from "./utils/status-pages";
import { draftRoutes } from "./draft-routes";
import {
  applyDocumentMetadata,
  DOCUMENT_METADATA_EVENT,
  isDocumentMetadata,
} from "../../kernel/src/bridges/document-metadata/shared";

function getBrowserElement() {
  const element = document.querySelector("sw-transclude");
  if (!element) {
    throw new Error("The browser loader needs a transclude element");
  }
  return element;
}

export function startBrowserLoader() {
  const browser = getBrowserElement();
  browser.addEventListener(DOCUMENT_METADATA_EVENT, (event) => {
    const metadata = (event as CustomEvent<unknown>).detail;
    if (!isDocumentMetadata(metadata)) return;
    event.preventDefault();
    applyDocumentMetadata(metadata, "Social.Wiki");
  });
  const graffiti = new window.Graffiti();
  let session: GraffitiSession | null = null;
  let initialized = false;
  let loadVersion = 0;

  // The selected browser still sees ordinary inline drafts, including when
  // the user has published a personal browser or editor.
  const syncBrowserRoute = window !== window.top && window.parent === window.top
    ? draftRoutes(browser, graffiti)
    : () => browser.setAttribute("query", window.query);

  async function defaultBrowser(signal?: AbortSignal) {
    return loadDocument(
      new URL("browser/index.html", lensesUrl),
      signal,
    );
  }

  async function publishedBrowser(currentSession: GraffitiSession) {
    // getSiteVersions returns reverse chronological/topological order, so
    // find() selects this actor's latest publication.
    const versions = await getSiteVersions(graffiti, "browser");
    const version = versions.find(
      (candidate) => candidate.actor === currentSession.actor,
    );
    if (!version) return null;

    const media = await graffiti.getMedia(
      version.value.document,
      { types: ["text/html"] },
      currentSession,
    );
    return media.data.text();
  }

  async function loadBrowser() {
    const version = ++loadVersion;
    applyDocumentMetadata({ title: "", icon: null }, "Social.Wiki");

    try {
      const html = session ? await publishedBrowser(session) : null;
      const source = html ?? (await defaultBrowser());
      if (version !== loadVersion) return;
      browser.setAttribute("srcdoc", source);
      syncBrowserRoute();
    } catch (error) {
      console.error("Could not load the personal browser", error);
      try {
        const source = await defaultBrowser();
        if (version !== loadVersion) return;
        browser.setAttribute("srcdoc", source);
        syncBrowserRoute();
      } catch (fallbackError) {
        console.error("Could not load the default browser", fallbackError);
        if (version !== loadVersion) return;
        browser.setAttribute(
          "srcdoc",
          ErrorPage(
            `Could not load the browser: ${fallbackError instanceof Error ? fallbackError.message : String(fallbackError)}`,
          ),
        );
      }
    }
  }

  // The loader is transparent to the selected browser: routes and unhandled
  // application events continue across this otherwise invisible document.
  browser.onUnhandledEvent = (event) => window.emit(event.type, event.detail);
  window.addEventListener("querychange", syncBrowserRoute);
  graffiti.sessionEvents.addEventListener("login", (event) => {
    const detail = (event as GraffitiLoginEvent).detail;
    if (detail.error) {
      console.error(detail.error);
      return;
    }
    // Site approvals can update the same account's session. Only an account
    // change can select a different personal browser.
    const changed = session?.actor !== detail.session.actor;
    session = detail.session;
    if (initialized && changed) void loadBrowser();
  });

  graffiti.sessionEvents.addEventListener("logout", (event) => {
    const detail = (event as GraffitiLogoutEvent).detail;
    if (detail.error) {
      console.error(detail.error);
      return;
    }
    if (session?.actor !== detail.actor) return;
    session = null;
    if (initialized) void loadBrowser();
  });

  // Initialization can be replayed for new consumers of the shared client.
  graffiti.sessionEvents.addEventListener("initialized", (event) => {
    const detail = (event as GraffitiSessionInitializedEvent).detail;
    if (detail?.error) console.error(detail.error);
    initialized = true;
    void loadBrowser();
  }, { once: true });
}
