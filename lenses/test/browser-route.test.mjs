import assert from "node:assert/strict";
import test from "node:test";
import { browserAddress, readBrowserAddress } from "../src/utils/browser-route.ts";

test("legacy bookmarks redirect once and keep the selected document and its nested query", () => {
  for (const [legacy, canonical] of [
    ["v?/mypage", "mypage"], ["e?/mypage", "edit?/mypage"], ["h?/mypage", "history?/mypage"],
    ["v?/mypage?/alice", "mypage?/alice"], ["h?version=a%2Fb/mypage?/alice", "history?version=a%2Fb/mypage?/alice"],
    ["e?draft=a%2Fb%3Fc/mypage", "edit?draft=a%2Fb%3Fc/mypage"],
    ["v?version=one/mypage", "view?version=one/mypage"],
    ["v?/edit?/example", "view?/edit?/example"], ["v?/v?/example", "view?/v?/example"],
    ["", "Social.Wiki"],
  ]) {
    assert.equal(readBrowserAddress(legacy).canonical, canonical);
    assert.equal(readBrowserAddress(canonical).canonical, canonical);
  }
});

test("a site's query stays with the site, including on the Edit and History tabs", () => {
  const site = "mypage?tab=posts/alice";
  for (const [lens, path] of [["v", site], ["e", "edit?/" + site], ["h", "history?/" + site]]) {
    assert.equal(browserAddress(lens, site), path);
    assert.equal(readBrowserAddress(path).site, site);
    assert.equal(readBrowserAddress(path).lens, lens);
  }
});
