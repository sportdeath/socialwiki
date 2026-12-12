import type { TranscludeElement } from "../../kernel/src/transclude/element";
import { decodeUrlQuery } from "../../kernel/src/url-route";
import { draftRequest, draftResult, hasReference, needsStorage } from "./editor-drafts";

function localQuery(to: string) {
  if (to.startsWith("?")) return to;
  if (to.startsWith("#/")) return "?" + to.slice(1);
  if (to.startsWith("#?")) return to.slice(1);
  try {
    const url = new URL(to);
    const here = new URL(window.urlFor("?"));
    if (url.origin === here.origin && url.pathname === here.pathname && url.search === here.search) {
      return decodeUrlQuery(url.hash);
    }
  } catch { /* Forward other destinations unchanged. */ }
}

/** Translate drafts only at the boundary between the wiki URL and its browser. */
export function draftRoutes(browser: TranscludeElement) {
  // Ignore late storage replies after a different link or Back wins.
  let navigation = 0;
  let receive: ((query?: string) => void) | undefined;
  const display = (query: string) => browser.setAttribute("query", query);

  // A nested document may navigate, but cannot issue storage requests itself.
  browser.addEventListener(draftRequest, event => event.preventDefault());
  window.addEventListener(draftResult, event => {
    if (event.target !== window) return;
    event.preventDefault();
    const { id, query } = (event as CustomEvent).detail;
    if (id !== navigation) return;
    receive?.(query);
    receive = undefined;
  });

  window.handleNavigation((to, _browser, replace) => {
    ++navigation;
    receive = undefined;
    const query = localQuery(to);
    if (!query || !needsStorage(query)) return window.navigate(to, { replace });
    receive = short => { if (short) window.navigate(short, { replace }); };
    window.emit(draftRequest, { id: navigation, query });
  });

  return function syncBrowserRoute() {
    ++navigation;
    receive = undefined;
    const query = window.query;
    if (needsStorage(query)) {
      // A pasted inline draft is already readable even if storage is full.
      receive = short => short ? window.navigate(short) : display(query);
      window.emit(draftRequest, { id: navigation, query });
    } else if (hasReference(query)) {
      receive = expanded => { if (expanded) display(expanded); };
      window.emit(draftRequest, { id: navigation });
    } else {
      display(query);
    }
  };
}
