// @vitest-environment-options {"url":"https://wiki.example/","settings":{"navigation":{"disableChildFrameNavigation":true}}}
import { afterEach, expect, it, vi } from "vitest";
import { createEmbedAdapter, installEmbed } from "../src/bridges/peripherals/adapters/embed";
import { createPeripheralsHost } from "../src/bridges/peripherals/host";
import { createPeripheralPermissions } from "../src/bridges/peripherals/permissions";

const src = "https://player.example:8443/embed/123?start=30&title=a%22b#chapter";
const viewer = () => document.querySelector<HTMLDialogElement>('dialog[aria-label="External content"]');

function setup(allow = true) {
  const userActivation = { isActive: true };
  vi.stubGlobal("navigator", { userActivation });
  const ask = vi.fn(async () => ({ allow, remember: false }));
  const permissions = createPeripheralPermissions({ ask, storage: null });
  const adapter = createEmbedAdapter();
  installEmbed(createPeripheralsHost(new Map([["embed", adapter]]), permissions));
  return { ask, userActivation, permissions, adapter };
}

afterEach(() => {
  window.dispatchEvent(new Event("pagehide"));
  delete window.openEmbed;
  vi.unstubAllGlobals();
});

it("accepts only external HTTPS URLs that name one origin in the frame policy", () => {
  const { adapter } = setup();
  for (const url of [
    "/relative", "http://player.example", "data:text/html,example", "javascript:void(0)",
    "https://wiki.example:443/embed", "https://user:password@player.example", "https://*.example",
    "https://player.example;test", new URL(src),
  ]) expect(() => adapter.prepare("open", [url])).toThrow(TypeError);
  expect(() => adapter.prepare("open", [src, {}])).toThrow(TypeError);
  expect(() => adapter.prepare("navigate", [src])).toThrow(TypeError);
});

it("requires a click and asks about the provider before creating any frame", async () => {
  const { userActivation, ask, adapter } = setup(false);
  userActivation.isActive = false;
  await expect(window.openEmbed!(src)).rejects.toMatchObject({ name: "InvalidStateError" });
  expect(() => adapter.prepare("open", [src])).toThrow(/click/);
  expect(ask).not.toHaveBeenCalled();
  userActivation.isActive = true;
  await expect(window.openEmbed!(src)).rejects.toMatchObject({ name: "NotAllowedError" });
  expect(ask).toHaveBeenCalledWith([], [expect.objectContaining({
    action: "show content from player.example:8443", singleUse: true,
  })], expect.anything());
  expect(viewer()).toBeNull();
});

it("confines the provider to its own origin, offers a fallback and closes on revocation", async () => {
  const { ask, permissions } = setup();
  const closed = window.openEmbed!(src);
  await vi.waitFor(() => expect(viewer()?.open).toBe(true));
  const dialog = viewer()!;
  const frame = dialog.querySelector("iframe")!;
  const wrapper = new DOMParser().parseFromString(frame.srcdoc, "text/html");
  expect(wrapper.querySelector("meta[http-equiv]")?.getAttribute("content"))
    .toContain("frame-src https://player.example:8443;");
  const provider = wrapper.querySelector("iframe")!;
  expect(provider.getAttribute("src")).toBe(src);
  expect(provider.sandbox.value).toBe("allow-scripts allow-same-origin");
  expect(provider.hasAttribute("credentialless")).toBe(true);
  expect(provider.getAttribute("referrerpolicy")).toBe("strict-origin");
  expect(dialog.querySelector("a")).toMatchObject({ href: src, target: "_blank", rel: "noopener" });
  dialog.querySelector("button")!.click();
  await closed;
  expect(viewer()).toBeNull();

  const reopened = window.openEmbed!(src);
  await vi.waitFor(() => expect(viewer()?.open).toBe(true));
  expect(ask).toHaveBeenCalledTimes(2);
  permissions.revoke({ source: [], capability: "embed" });
  await expect(reopened).rejects.toMatchObject({ name: "NotAllowedError" });
  expect(viewer()).toBeNull();
});
