import assert from "node:assert/strict";
import test from "node:test";
import { effectScope, nextTick, shallowReactive } from "vue";
import { useRedirectNotice } from "../src/utils/RedirectNotice/main.ts";

function setup(t, route = "") {
  const props = shallowReactive({ frame: { getAttribute: () => route }, source: "first" });
  const visits = [];
  let navigate;
  globalThis.window = {
    handleNavigation(handler) { navigate = handler; },
    navigate(to) { visits.push(to); },
  };
  globalThis.document = { activeElement: null };
  Object.defineProperty(navigator, "userActivation", { value: { isActive: false }, configurable: true });
  const scope = effectScope();
  const notice = scope.run(() => useRedirectNotice(props));
  t.after(() => {
    scope.stop();
    assert.equal(navigate, undefined);
    delete navigator.userActivation;
    delete globalThis.document;
    delete globalThis.window;
  });
  return { ...notice, visits, props, request: (to, frame = props.frame) => navigate(to, frame) };
}

test("hold the first destination while the page initializes and follow it once", t => {
  const { request, visits, pending, follow } = setup(t);
  request("#/first");
  request("#/instead");
  request("?tab=posts");
  assert.deepEqual(visits, ["?tab=posts"]);
  assert.equal(pending.value.to, "#/first");
  follow();
  follow();
  assert.deepEqual(visits, ["?tab=posts", "#/first"]);
  assert.equal(pending.value, undefined);
});

test("Stay suppresses retries but a click in the active page works", t => {
  const { request, visits, pending, stay, props } = setup(t);
  navigator.userActivation.isActive = true;
  request("#/elsewhere");
  assert.equal(pending.value.to, "#/elsewhere");
  stay();
  request("#/retry");
  assert.equal(pending.value, undefined);
  document.activeElement = props.frame;
  request("#/clicked");
  assert.deepEqual(visits, ["#/clicked"]);
});

test("replacing the source or refreshing the preview discards old decisions", async t => {
  const { request, visits, pending, stay, follow, props } = setup(t, "?draft=code/page");
  request("#/old");
  props.source = "second";
  await nextTick();
  follow();
  assert.deepEqual(visits, []);
  request("#/next");
  stay();
  props.frame = { ...props.frame };
  await nextTick();
  request("#/latest");
  assert.equal(pending.value.to, "#/latest");
  request("?tab=info");
  assert.deepEqual(visits, ["?draft=code/page?tab=info"]);
  const local = [];
  request("?state=preview", { getAttribute: () => null, navigate: to => local.push(to) });
  assert.deepEqual(local, ["?state=preview"]);
  assert.equal(pending.value.to, "#/latest");
});
