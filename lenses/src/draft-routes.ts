import type { Graffiti } from "@graffiti-garden/api";
import type { TranscludeElement } from "../../kernel/src/transclude/element";
import { composeAddress, composeQuery, parseAddress, parseQuery } from "../../kernel/src/route";
import { decodeUrlQuery } from "../../kernel/src/url-route";

const maxInline = 64 * 1024;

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

function editRoute(query: string) {
  const root = parseQuery(query);
  const { name, query: inner } = parseAddress(root.address);
  if (name !== "e" && name !== "edit") return;
  const { params, address } = parseQuery(inner);
  if (!params || !address) return;
  // The edit query stays the same when an old "e" bookmark redirects to "edit".
  const key = () => composeQuery(params, address);
  return { params, key, serialize: () => composeQuery(root.params, composeAddress(name, key())) };
}

/** Only the open editor holds oversized source. Reloading can retrieve its published revision. */
export function draftRoutes(
  browser: Pick<TranscludeElement, "setAttribute">,
  graffiti: Pick<Graffiti, "getMedia">,
) {
  let active: { key: string; html: string } | undefined;
  const inFlight = new Set<string>();
  let navigation = 0;

  function shorten(query: string) {
    const edit = editRoute(query);
    const html = edit?.params.get("draft");
    if (!edit || html == null) return;
    if (html.length <= maxInline) {
      if (!edit.params.has("draftOmitted")) return;
      edit.params.delete("draftOmitted");
      return edit.serialize();
    }
    edit.params.delete("draft");
    edit.params.set("draftOmitted", "1");
    active = { key: edit.key(), html };
    inFlight.add(active.key);
    return edit.serialize();
  }

  window.handleNavigation(to => {
    ++navigation;
    const query = localQuery(to);
    const short = query && shorten(query);
    if (short && short === window.query) void syncBrowserRoute();
    else window.navigate(short || to);
  });

  async function syncBrowserRoute() {
    const id = ++navigation;
    const query = window.query;
    const short = shorten(query);
    if (short) return window.navigate(short);

    const edit = editRoute(query);
    // Ignore an older edit arriving after the user typed again. Keep the
    // current source if signing in remounts the browser on the same route.
    const key = edit?.key();
    if (key && inFlight.delete(key) && key !== active?.key) return;
    inFlight.clear();
    if (key !== active?.key) active = undefined;
    if (!edit || edit.params.has("draft")) return browser.setAttribute("query", query);
    const { params } = edit;
    const media = params.get("baseDocument");
    if (active) {
      params.set("draft", active.html);
    } else if (media) {
      try {
        const { data } = await graffiti.getMedia(media, { types: ["text/html"] });
        params.set("draft", await data.text());
      } catch {
        params.set("draftUnavailable", "1");
      }
    } else if (params.has("draftOmitted")) {
      params.set("draftUnavailable", "1");
    }
    if (id === navigation) browser.setAttribute("query", edit.serialize());
  }
  return syncBrowserRoute;
}
