import { composeAddress, composeQuery, parseAddress, parseQuery } from "../../../kernel/src/route";
import type { GovernanceLens } from "./lenses";

const pageNames = { v: "view", e: "edit", h: "history" } as const;
const home = "Social.Wiki";

/** A View wrapper is only needed for version parameters or a reserved page name. */
export function browserAddress(lens: GovernanceLens, site = home, params?: URLSearchParams): string {
  if (lens === "v" && !params?.size) {
    const { name, query } = parseAddress(site);
    if (name !== "edit" && name !== "history" && name !== "view"
        && !(query && (name === "v" || name === "e" || name === "h"))) return site || home;
  }
  return composeAddress(pageNames[lens], composeQuery(params, site || home));
}

export function readBrowserAddress(address: string) {
  const { name, query } = parseAddress(address);
  let lens: GovernanceLens = "v";
  let site = address || home;
  let params: URLSearchParams | undefined;
  if (name === "edit" || name === "history" || name === "view"
      || (query && (name === "e" || name === "h" || name === "v"))) {
    lens = name === "edit" || name === "e" ? "e" : name === "history" || name === "h" ? "h" : "v";
    const nested = parseQuery(query);
    site = nested.address || home;
    params = nested.params;
  }
  return { lens, site, params, canonical: browserAddress(lens, site, params) };
}
