import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createOutputAdapter } from "../src/bridges/peripherals/adapters/media/output-host";
import { createPeripheralsHost } from "../src/bridges/peripherals/host";
import { createPeripheralPermissions, type AskPermission } from "../src/bridges/peripherals/permissions";
import type { PeripheralUpdate } from "../src/bridges/peripherals/shared";

const sinkId = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, "setSinkId");
beforeEach(() => {
  Object.defineProperty(HTMLMediaElement.prototype, "setSinkId", { configurable: true, value: async () => {} });
  vi.stubGlobal("AudioWorkletNode", class {});
});
afterEach(() => {
  window.dispatchEvent(new Event("pagehide"));
  if (sinkId) Object.defineProperty(HTMLMediaElement.prototype, "setSinkId", sinkId);
  else Reflect.deleteProperty(HTMLMediaElement.prototype, "setSinkId");
  vi.unstubAllGlobals();
});

it("scopes selected speaker IDs, allows one-time selection and revokes the active route", async () => {
  const ask = vi.fn<AskPermission>(async () => ({ allow: true, remember: false }));
  const permissions = createPeripheralPermissions({ storage: null, ask });
  const selectAudioOutput = vi.fn(async () => ({ kind: "audiooutput", label: "Desk", deviceId: "physical-id" }));
  const adapter = createOutputAdapter({ selectAudioOutput } as unknown as MediaDevices);
  const source = [{ id: "music", name: "Music" }];
  const context = { source, permissions };
  const service = createPeripheralsHost(new Map([["audio-output", adapter]]), permissions);
  const updates = vi.fn<(value: PeripheralUpdate) => void>();
  service.start({ source, capability: "audio-output", method: "select", args: [""] }, updates);
  await vi.waitFor(() => expect(updates).toHaveBeenCalledTimes(1));
  const event = updates.mock.calls[0][0];
  expect(event.type).toBe("data");
  if (event.type !== "data") throw new Error("Missing device");
  const { deviceId, label } = event.value as MediaDeviceInfo;
  expect(label).toBe("Desk");
  expect(deviceId).toBeTruthy();
  expect(deviceId).not.toBe("physical-id");
  const play = adapter.prepare("play", [deviceId], context);
  const stop = vi.fn();
  const control = new AbortController();
  expect(await permissions.authorize(source, play.permissions, control.signal, stop)).toBe(true);
  expect(ask).toHaveBeenCalledTimes(1);
  expect(() => adapter.prepare("play", [deviceId], { permissions, source: [{ id: "other", name: "Other" }] }))
    .toThrow("Choose this speaker first");
  permissions.revoke({ source, capability: "speaker-selection" });
  expect(stop).toHaveBeenCalledTimes(1);
  expect(updates).toHaveBeenLastCalledWith(expect.objectContaining({ type: "error", name: "NotAllowedError" }));
  expect(() => adapter.prepare("play", [deviceId], context)).toThrow("Choose this speaker first");
  control.abort();
});

it("propagates a cancelled native speaker chooser", async () => {
  const permissions = createPeripheralPermissions({ storage: null, ask: async () => ({ allow: true, remember: false }) });
  const selectAudioOutput = vi.fn().mockRejectedValue(new DOMException("Cancelled", "NotAllowedError"));
  const adapter = createOutputAdapter({ selectAudioOutput } as unknown as MediaDevices);
  const service = createPeripheralsHost(new Map([["audio-output", adapter]]), permissions);
  const update = vi.fn();
  service.start({ source: [], capability: "audio-output", method: "select", args: [""] }, update);
  await vi.waitFor(() => expect(update).toHaveBeenCalledWith({ type: "error", name: "NotAllowedError", message: "Cancelled" }));
});
