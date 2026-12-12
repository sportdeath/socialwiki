import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { installAudioOutput } from "../src/bridges/peripherals/adapters/media/output-child";
import { createOutputAdapter } from "../src/bridges/peripherals/adapters/media/output-host";
import { createPeripheralsHost } from "../src/bridges/peripherals/host";
import { createPeripheralPermissions, type AskPermission } from "../src/bridges/peripherals/permissions";
import type { PeripheralsService, PeripheralUpdate } from "../src/bridges/peripherals/shared";

vi.mock("../src/bridges/peripherals/adapters/media/audio", () => ({
  createAudioEndpoint: () => ({
    context: { destination: {}, createMediaElementSource: () => ({ connect() {}, disconnect() {} }) },
    ready: Promise.resolve(), stop() {},
    node: () => ({ port: { postMessage() {} }, connect() {}, disconnect() {} }),
  }),
}));

const prototype = HTMLMediaElement.prototype;
const original = new Map(["setSinkId", "sinkId"].map(key => [key, Object.getOwnPropertyDescriptor(prototype, key)]));
beforeEach(() => {
  Object.defineProperty(HTMLMediaElement.prototype, "setSinkId", { configurable: true, value: async () => {} });
  vi.stubGlobal("AudioWorkletNode", class {});
});
afterEach(() => {
  window.dispatchEvent(new Event("pagehide"));
  for (const [key, descriptor] of original) {
    if (descriptor) Object.defineProperty(prototype, key, descriptor);
    else Reflect.deleteProperty(prototype, key);
  }
  vi.unstubAllGlobals();
});

it("rejects live streams assigned before, during or after speaker routing and restores default playback", async () => {
  const stop = vi.fn();
  const start = vi.fn<PeripheralsService["start"]>((request, update) => {
    const value = request.method === "select" ? { deviceId: "desk" } : { close() {} };
    queueMicrotask(() => update({ type: "data", value }));
    return { stop };
  });
  const devices = new EventTarget() as EventTarget & { selectAudioOutput(): Promise<MediaDeviceInfo> };
  installAudioOutput({ features: { audioOutput: true }, start }, devices);
  const { deviceId } = await devices.selectAudioOutput();
  const stream = new MediaStream();
  const audio = new Audio();
  audio.srcObject = stream;
  await expect(audio.setSinkId(deviceId)).rejects.toMatchObject({ name: "NotSupportedError" });
  expect(start).toHaveBeenCalledOnce();

  audio.srcObject = null;
  const pending = audio.setSinkId(deviceId);
  audio.srcObject = stream;
  await expect(pending).rejects.toMatchObject({ name: "NotSupportedError" });
  expect(stop).toHaveBeenCalledOnce();

  audio.srcObject = null;
  await audio.setSinkId(deviceId);
  expect(() => { audio.srcObject = stream; }).toThrow(/default speaker/);
  expect(audio.srcObject).toBeNull();
  expect(audio.sinkId).toBe(deviceId);
  const other = new Audio();
  other.srcObject = stream;
  expect(other.srcObject).toBe(stream);
  await audio.setSinkId("");
  expect(Object.hasOwn(audio, "srcObject")).toBe(false);
  audio.srcObject = stream;
  expect(audio.srcObject).toBe(stream);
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
