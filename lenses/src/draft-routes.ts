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
  let saved: { short: string; inline: string } | undefined;
  const display = (query: string) => browser.setAttribute("query", query);

  // A nested document may navigate, but cannot issue storage requests itself.
  browser.addEventListener(draftRequest, event => event.preventDefault());
  window.addEventListener(draftResult, event => {
    if (event.target !== window) return;
    event.preventDefault();
    const { id, query } = (event as CustomEvent).detail;
    if (id !== navigation) return;
    const callback = receive;
    receive = undefined;
    callback?.(query);
  });

  // A destination is a request from the browser. Without one, the address
  // bar has already changed (for example, on Back or reload).
  function route(query: string, destination?: string) {
    ++navigation;
    receive = undefined;
    const previous = saved;
    saved = undefined;
    if (needsStorage(query)) {
      receive = short => {
        if (short) {
          saved = { short, inline: query };
          window.navigate(short);
        } else if (destination === undefined) {
          // A pasted inline draft is readable even if storage is full.
          display(query);
        }
      };
      window.emit(draftRequest, { id: navigation, query });
    } else if (destination !== undefined) {
      window.navigate(destination);
    } else if (previous?.short === query) {
      // Avoid reading and transferring the entire draft again after each save.
      display(previous.inline);
    } else if (hasReference(query)) {
      receive = expanded => { if (expanded) display(expanded); };
      window.emit(draftRequest, { id: navigation });
    } else {
      display(query);
    }
  }

  window.handleNavigation(to => route(localQuery(to) ?? "", to));
  return () => route(window.query);
}
