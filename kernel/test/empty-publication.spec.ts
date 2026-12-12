import { afterEach, expect, it, vi } from "vitest";
import { createApp, nextTick, ref, type App } from "vue";
import PublishDialog from "../../lenses/src/edit/PublishDialog/main";
import publishTemplate from "../../lenses/src/edit/PublishDialog/template.html?raw";
import dialogTemplate from "../../lenses/src/utils/DialogFrame/template.html?raw";

vi.mock("@graffiti-garden/wrapper-vue", () => ({
  useGraffitiDiscover: () => ({ objects: ref([]), error: ref(null), isFirstPoll: ref(false), poll: async () => {} }),
}));

let app: App;
afterEach(() => {
  app?.unmount();
  document.body.replaceChildren();
});

it("requires an extra confirmation to publish an empty page and resets it when the target changes", async () => {
  document.body.innerHTML = publishTemplate + dialogTemplate + '<div id="app"></div>';
  const publish = vi.fn();
  app = createApp(PublishDialog, { modelValue: true, siteName: "garden", publishing: false, emptySource: true, onPublish: publish });
  app.config.compilerOptions.isCustomElement = tag => tag === "sw-transclude";
  app.mount("#app");
  await nextTick();
  const form = document.querySelector<HTMLFormElement>("#app form")!;
  const [audience, empty] = form.querySelectorAll<HTMLInputElement>("input[type=checkbox]");
  function check(input: HTMLInputElement) {
    input.checked = true;
    input.dispatchEvent(new Event("change", { bubbles: true }));
  }
  const submit = () => form.dispatchEvent(new Event("submit", { cancelable: true }));
  check(audience);
  submit();
  expect(empty.required).toBe(true);
  expect(publish).not.toHaveBeenCalled();
  check(empty);
  submit();
  await vi.waitFor(() => expect(publish).toHaveBeenCalledTimes(1));
  const site = form.querySelector<HTMLInputElement>("input[type=text]")!;
  site.value = "other-site";
  site.dispatchEvent(new Event("input", { bubbles: true }));
  await nextTick();
  expect(empty.checked).toBe(false);
  submit();
  expect(publish).toHaveBeenCalledTimes(1);
});
