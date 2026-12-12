import { composeAddress, composeQuery, parseAddress, parseQuery } from "../../../kernel/src/route";
import { decodeUrlQuery, encodeUrlQuery } from "../../../kernel/src/url-route";
import { isGovernanceLens, lensDirectories, type GovernanceLens } from "./lenses";

const home = "Social.Wiki";

function browserPage(name: string, query: string): GovernanceLens | undefined {
  // The old v, e and h pages are redirects only with a delegated address.
  if (isGovernanceLens(name) && parseQuery(query).address !== undefined) return name;
  if (name === "edit") return "e";
  if (name === "history") return "h";
  if (name === "view") return "v";
}

/** A View wrapper is only needed for version parameters or a reserved page name. */
export function browserAddress(lens: GovernanceLens, site = home, params?: URLSearchParams): string {
  if (lens === "v" && !params?.size) {
    const { name, query } = parseAddress(site);
    if (!browserPage(name, query)) return site || home;
  }
  return composeAddress(lensDirectories[lens], composeQuery(params, site || home));
}

export function readBrowserAddress(address: string) {
  const { name, query } = parseAddress(address);
  const lens = browserPage(name, query);
  const nested = lens ? parseQuery(query) : { address };
  return { lens: lens ?? "v", site: nested.address || home, params: nested.params };
}

/** Only the wiki's own entry point can replace a legacy bookmark in history. */
export function pageRedirect(hash: string) {
  const query = decodeUrlQuery(hash);
  if (query === undefined) return;
  const { address, params } = parseQuery(query);
  if (address === undefined) return;
  const page = readBrowserAddress(address);
  const target = browserAddress(page.lens, page.site, page.params);
  if (target !== address) return encodeUrlQuery(composeQuery(params, target));
}
