import { afterEach, expect, it, vi } from "vitest";
import { createApp, nextTick, ref, type App } from "vue";
import PublishDialog from "../../lenses/src/edit/PublishDialog/main";
import publishTemplate from "../../lenses/src/edit/PublishDialog/template.html?raw";
import dialogTemplate from "../../lenses/src/utils/DialogFrame/template.html?raw";

const poll = vi.fn(async () => {});
const objects = ref<ReturnType<typeof publication>[]>([]);
vi.mock("@graffiti-garden/wrapper-vue", () => ({
  useGraffitiDiscover: () => ({ objects, poll, error: ref(null), isFirstPoll: ref(false) }),
}));

function publication(time: number) {
  return {
    url: "version-" + time, actor: "alice", channels: ["site:garden"],
    value: { action: "Publish site", "site name": "garden", changes: "Edit", document: "media-" + time, time },
  };
}

let app: App;
afterEach(() => {
  app?.unmount();
  poll.mockReset();
  document.body.replaceChildren();
});

async function check(input: HTMLInputElement) {
  input.checked = true;
  input.dispatchEvent(new Event("change", { bubbles: true }));
  await nextTick();
}

async function openDialog(baseDocument?: string) {
  objects.value = [publication(1)];
  document.body.innerHTML = publishTemplate + dialogTemplate + '<div id="app"></div>';
  const publish = vi.fn();
  app = createApp(PublishDialog, {
    modelValue: true, siteName: "garden", baseDocument, publishing: false, onPublish: publish,
  });
  app.config.compilerOptions.isCustomElement = tag => tag === "sw-transclude";
  app.mount("#app");
  await nextTick();
  const form = document.querySelector<HTMLFormElement>("#app form")!;
  const audience = form.querySelector<HTMLInputElement>("#publish-audience-confirm")!;
  const submit = () => form.dispatchEvent(new Event("submit", { cancelable: true }));
  return { form, publish, audience, submit };
}

it("requires the author to review a revision discovered during the final publish check", async () => {
  const { form, publish, audience, submit } = await openDialog("media-1");
  poll.mockImplementationOnce(async () => { objects.value = [publication(1), publication(2)]; });
  await check(audience);
  submit();
  expect(poll).toHaveBeenCalledTimes(1);
  await vi.waitFor(() => expect(form.querySelector('[role="alert"]')?.textContent).toContain("latest published version differs"));
  expect(audience.checked).toBe(false);
  expect(publish).not.toHaveBeenCalled();
  await check(audience);
  submit();
  await vi.waitFor(() => expect(publish).toHaveBeenCalledTimes(1));
  expect(publish.mock.calls[0][2].map((version: { url: string }) => version.url)).toEqual(["version-2", "version-1"]);
});

it("also clears confirmation when a custom lens omitted the draft's base", async () => {
  const { audience, publish, submit } = await openDialog();
  poll.mockImplementationOnce(async () => { objects.value = [publication(2)]; });
  await check(audience);
  submit();
  await vi.waitFor(() => expect(audience.checked).toBe(false));
  expect(publish).not.toHaveBeenCalled();
});
