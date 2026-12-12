import { afterEach, expect, it, vi } from "vitest";
import { createXRAdapter, installXR } from "../src/bridges/peripherals/adapters/xr";
import { createPeripheralsHost } from "../src/bridges/peripherals/host";
import { createPeripheralPermissions } from "../src/bridges/peripherals/permissions";

const html = "<button>Enter VR</button>";
const viewer = () => document.querySelector<HTMLDialogElement>('dialog[aria-label="XR viewer"]');

function setup(allow = true) {
  const userActivation = { isActive: true };
  const xr = { requestSession: vi.fn() };
  vi.stubGlobal("navigator", { xr, userActivation });
  const ask = vi.fn(async () => ({ allow, remember: false }));
  const permissions = createPeripheralPermissions({ storage: null, ask });
  const adapter = createXRAdapter();
  installXR(createPeripheralsHost(new Map([["xr", adapter]]), permissions));
  return { ask, permissions, userActivation, adapter, xr };
}

afterEach(() => {
  window.dispatchEvent(new Event("pagehide"));
  delete window.openXR;
  vi.unstubAllGlobals();
});

it("requires a click and fresh consent before opening isolated XR content", async () => {
  const { ask, permissions, userActivation, xr } = setup();
  userActivation.isActive = false;
  await expect(window.openXR!(html)).rejects.toMatchObject({ name: "InvalidStateError" });
  expect(ask).not.toHaveBeenCalled();
  userActivation.isActive = true;
  const closed = window.openXR!(html);
  await vi.waitFor(() => expect(viewer()?.open).toBe(true));
  expect(ask).toHaveBeenCalledWith([], [expect.objectContaining({ capability: "xr", singleUse: true })], expect.anything());
  const frame = viewer()!.querySelector("iframe")!;
  expect(frame.sandbox.value).toBe("allow-scripts");
  expect(frame.allow).toContain("xr-spatial-tracking 'none'");
  expect(frame.allow).toContain("gamepad 'none'");
  expect(frame.srcdoc).toContain(html);
  expect(navigator).toHaveProperty("xr", xr);
  viewer()!.querySelector("button")!.click();
  await closed;
  expect(viewer()).toBeNull();

  const reopened = window.openXR!(html);
  await vi.waitFor(() => expect(viewer()?.open).toBe(true));
  expect(ask).toHaveBeenCalledTimes(2);
  permissions.revoke({ source: [], capability: "xr" });
  await expect(reopened).rejects.toMatchObject({ name: "NotAllowedError" });
  expect(viewer()).toBeNull();
});

it("rejects an invalid request before prompting and never mounts denied content", async () => {
  const { adapter, ask } = setup(false);
  expect(() => adapter.prepare("open", [new URL("https://example.org/")])).toThrow(TypeError);
  expect(ask).not.toHaveBeenCalled();
  await expect(window.openXR!(html)).rejects.toMatchObject({ name: "NotAllowedError" });
  expect(viewer()).toBeNull();
});

it("removes the viewer when the host leaves the page", async () => {
  setup();
  void window.openXR!(html);
  await vi.waitFor(() => expect(viewer()?.open).toBe(true));
  window.dispatchEvent(new Event("pagehide"));
  expect(viewer()).toBeNull();
});

it("keeps the viewer absent without native WebXR", () => {
  vi.stubGlobal("navigator", {});
  const permissions = createPeripheralPermissions({ storage: null });
  installXR(createPeripheralsHost(new Map([["xr", createXRAdapter()]]), permissions));
  expect(window.openXR).toBeUndefined();
});
