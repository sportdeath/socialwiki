import assert from "node:assert/strict";
import { test } from "node:test";
import { createEditorDrafts, draftRequest, draftResult, hasReference, needsStorage } from "../src/editor-drafts.ts";
import { draftRoutes } from "../src/draft-routes.ts";

const unavailable = { open() { throw new Error("Unavailable"); } };
const drafts = createEditorDrafts(unavailable);
const large = "x".repeat(100_000);

test("handles ordinary routes without opening IndexedDB", () => {
  assert.equal(needsStorage("?/mypage"), false);
  assert.equal(hasReference("?/mypage?draftKey=missing/alice"), false);
  assert.equal(hasReference("?/edit?draftKey=missing/alice"), true);
});

test("recognizes large legacy and canonical editor drafts without interpreting a site's own parameters", () => {
  for (const lens of ["e", "edit"]) assert.equal(needsStorage(`?/${lens}?draft=${large}/mypage`), true);
  assert.equal(needsStorage("?/e?draft=short/mypage"), false);
  assert.equal(needsStorage(`?/v?/mypage?draft=${large}`), false);
});

test("marks an unavailable reference and preserves the return destination", async () => {
  assert.equal(await drafts.expand("?/edit?draftKey=missing&redirect_route=%23%2Fhome/alice"),
    "?/edit?redirect_route=%23%2Fhome&draftUnavailable=1/alice");
});

test("the loader shortens a MyPage link, restores its source and ignores stale replies", t => {
  const browser = new EventTarget();
  browser.setAttribute = (_, query) => { browser.query = query; };
  const requests = [];
  const visits = [];
  let navigate;
  globalThis.window = Object.assign(new EventTarget(), {
    handleNavigation: handler => { navigate = handler; },
    navigate: to => visits.push(to),
    emit: (type, detail) => requests.push({ type, ...detail }),
  });
  t.after(() => { delete globalThis.window; });
  const sync = draftRoutes(browser);
  const inline = `?/e?draft=${large}/alice`;
  const short = "?/e?draftKey=local/alice";
  const reply = (id, query) => window.dispatchEvent(new CustomEvent(draftResult, { detail: { id, query } }));

  navigate("#" + inline.slice(1));
  assert.deepEqual(visits, []);
  assert.equal(requests[0].query, inline);
  reply(requests[0].id, short);
  assert.deepEqual(visits, [short]);
  window.query = short;
  sync();
  assert.equal(requests.length, 1, "a save does not read the draft back from storage");
  assert.equal(browser.query, inline);

  window.query = "?/home";
  sync();
  window.query = short;
  sync();
  assert.equal(requests[1].query, undefined, "Back restores the current stored draft");
  reply(requests[1].id, inline);
  assert.equal(browser.query, inline);

  navigate(inline);
  navigate("#/home");
  reply(requests[2].id, short);
  assert.deepEqual(visits, [short, "#/home"]);
  const nested = new Event(draftRequest, { cancelable: true });
  browser.dispatchEvent(nested);
  assert.equal(nested.defaultPrevented, true);
});
