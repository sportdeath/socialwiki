import assert from "node:assert/strict";
import test from "node:test";
import { browserAddress, pageRedirect, readBrowserAddress } from "../src/utils/browser-route.ts";

test("legacy bookmarks redirect once and keep the selected document and its nested query", () => {
  for (const [legacy, canonical] of [
    ["v?/mypage", "mypage"], ["e?/mypage", "edit?/mypage"], ["h?/mypage", "history?/mypage"],
    ["v?/mypage?/alice", "mypage?/alice"], ["h?version=a%2Fb/mypage?/alice", "history?version=a%2Fb/mypage?/alice"],
    ["e?draft=a%2Fb%3Fc/mypage", "edit?draft=a%2Fb%3Fc/mypage"],
    ["e?draft=&siteMode=create/unpublished", "edit?draft=&siteMode=create/unpublished"],
    ["v?version=one/mypage", "view?version=one/mypage"],
    ["v?/edit?/example", "view?/edit?/example"], ["v?/v?/example", "view?/v?/example"],
    ["", "Social.Wiki"],
  ]) {
    assert.equal(pageRedirect("#/" + legacy), "#/" + canonical);
    assert.equal(pageRedirect("#/" + canonical), undefined);
  }
});

test("redirects preserve root parameters, escaped values and non-ASCII site names", () => {
  assert.equal(pageRedirect("#?key=one&key=two/e?draft=a%2Bb%3D/caf%C3%A9?/alice"),
    "#?key=one&key=two/edit?draft=a%2Bb%3D/caf%C3%A9?/alice");
  assert.equal(pageRedirect("#/h?version=a%2Fb/mypage?tab=feed/alice"),
    "#/history?version=a%2Fb/mypage?tab=feed/alice");
});

test("leave ordinary fragments and single-letter sites alone", () => {
  for (const hash of ["#section", "#?tab=1", "#/v", "#/h", "#/e", "#/h?tab=feed", "#/other?/e?/alice"]) {
    assert.equal(pageRedirect(hash), undefined);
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
