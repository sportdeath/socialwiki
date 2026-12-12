import assert from "node:assert/strict";
import { test } from "node:test";
import { draftRoutes } from "../src/draft-routes.ts";

const large = "×".repeat(100_000);

function loader(t, getMedia = () => assert.fail("unexpected media read")) {
  let navigate, displayed;
  globalThis.window = {
    handleNavigation: handler => { navigate = handler; },
    navigate: query => { window.query = query; },
  };
  t.after(() => { delete globalThis.window; });
  const sync = draftRoutes({ setAttribute: (_, query) => { displayed = query; } }, { getMedia });
  return { navigate, sync, displayed: () => displayed };
}

test("large source survives the e redirect and a browser remount on login", async t => {
  const { navigate, sync, displayed } = loader(t);
  const params = new URLSearchParams({ draft: large, redirect_route: "#/mypage?/alice" });
  navigate("#/e?" + params + "/alice");
  assert.equal(window.query, "?/e?redirect_route=%23%2Fmypage%3F%2Falice&draftOmitted=1/alice");
  window.query = window.query.replace("?/e?", "?/edit?");
  await sync();
  const draft = "draft=" + encodeURIComponent(large);
  assert.ok(displayed().includes(draft));
  await sync();
  assert.ok(displayed().includes(draft));
  const link = window.query;
  window.query = "?/home";
  await sync();
  window.query = link;
  await sync();
  assert.match(displayed(), /draftUnavailable=1/);
});

test("a large edit reopens the public media on reload without uploading anything", async t => {
  const calls = [];
  const getMedia = async (...args) => {
    calls.push(args);
    return { data: new Blob(["original"]) };
  };
  const { navigate, sync } = loader(t, getMedia);
  navigate(`?/edit?draft=${large}&baseDocument=one/site`);
  await sync();
  assert.equal(calls.length, 0);
  assert.ok(window.query.length < 100);
  const link = window.query;
  const reload = loader(t, getMedia);
  window.query = link;
  await reload.sync();
  assert.deepEqual(calls, [["one", { types: ["text/html"] }]]);
  assert.match(reload.displayed(), /draft=original/);
});

test("leaves small drafts, blank drafts and site parameters alone", async t => {
  const { navigate, sync, displayed } = loader(t);
  for (const query of ["?/e?draft=&baseDocument=old/site", "?/edit?draft=hi/site", `?/v?/site?draft=${large}`]) {
    navigate(query);
    await sync();
    assert.equal(displayed(), query);
  }
});

test("a delayed echo cannot consume a newer large draft", async t => {
  const { navigate, sync, displayed } = loader(t);
  navigate(`?/e?draftSeq=1&draft=${large}/site`);
  const first = window.query;
  navigate(`?/e?draftSeq=2&draft=${large}latest/site`);
  const second = window.query;
  window.query = first;
  await sync();
  window.query = second;
  await sync();
  assert.ok(displayed().endsWith("latest/site"));
});

test("a late media response cannot replace the next page", async t => {
  let resolve;
  const { navigate, sync, displayed } = loader(t, () => new Promise(done => { resolve = done; }));
  navigate("?/edit?baseDocument=one/site");
  const load = sync();
  navigate("?/home");
  await sync();
  resolve({ data: new Blob(["old"]) });
  await load;
  assert.equal(displayed(), "?/home");
});
