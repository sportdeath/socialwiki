import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { installAudioOutput } from "../src/bridges/peripherals/adapters/media/output-child";
import { createOutputAdapter } from "../src/bridges/peripherals/adapters/media/output-host";
import { createPeripheralsHost } from "../src/bridges/peripherals/host";
import { createPeripheralPermissions, type AskPermission } from "../src/bridges/peripherals/permissions";
import type { PeripheralSink, PeripheralsService, PeripheralUpdate } from "../src/bridges/peripherals/shared";

vi.mock("../src/bridges/peripherals/adapters/media/audio", () => ({
  createAudioEndpoint: () => ({
    context: {
      destination: defaultOutput,
      sampleRate: 48000,
      createMediaElementSource: () => ({ connect: connected, disconnect() {} }),
      createMediaStreamSource: () => ({ connect() {}, disconnect() {} }),
      createGain: () => ({ gain: { value: 1 }, connect() {}, disconnect() {} }),
      createMediaStreamDestination: () => ({ stream: new MediaStream([audioTrack()]) }),
    },
    ready: Promise.resolve(), stop() {},
    node: () => ({ port: { postMessage() {} }, connect() {}, disconnect() {} }),
  }),
}));

function audioTrack() {
  return { kind: "audio", enabled: true, stop: vi.fn() } as unknown as MediaStreamTrack;
}

const defaultOutput = {};
const connected = vi.fn();
const prototype = HTMLMediaElement.prototype;
const original = new Map(["setSinkId", "sinkId"].map(key => [key, Object.getOwnPropertyDescriptor(prototype, key)]));
beforeEach(() => {
  connected.mockClear();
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

async function chooseSpeaker() {
  const stop = vi.fn();
  const start = vi.fn<PeripheralsService["start"]>((request, update) => {
    const value = request.method === "select" ? { deviceId: "desk" } : { close() {} };
    queueMicrotask(() => update({ type: "data", value }));
    return { stop };
  });
  const devices = new EventTarget() as EventTarget & { selectAudioOutput(): Promise<MediaDeviceInfo> };
  installAudioOutput({ features: { audioOutput: true }, start }, devices);
  const { deviceId } = await devices.selectAudioOutput();
  return { deviceId, stop };
}

it.each(["before", "during", "after"])("routes a stream attached %s speaker selection without local audio", async timing => {
  const { deviceId, stop } = await chooseSpeaker();
  const track = audioTrack();
  const stream = new MediaStream([track]);
  const audio = new Audio();
  if (timing === "before") audio.srcObject = stream;
  const pending = audio.setSinkId(deviceId);
  if (timing === "during") audio.srcObject = stream;
  await pending;
  if (timing === "after") audio.srcObject = stream;

  const nativeSource = Object.getOwnPropertyDescriptor(prototype, "srcObject")!.get!;
  const silent = nativeSource.call(audio).getAudioTracks()[0];
  expect(audio.sinkId).toBe(deviceId);
  expect(audio.srcObject).toBe(stream);
  expect(silent.enabled).toBe(false);
  expect(track.enabled).toBe(true);
  const other = new Audio();
  other.srcObject = stream;
  expect(nativeSource.call(other)).toBe(stream);

  const replacement = new MediaStream([audioTrack()]);
  audio.srcObject = replacement;
  expect(silent.stop).toHaveBeenCalledOnce();
  expect(track.stop).not.toHaveBeenCalled();
  await audio.setSinkId("");
  expect(audio.srcObject).toBe(replacement);
  expect(Object.hasOwn(audio, "srcObject")).toBe(false);
  expect(stop).toHaveBeenCalledOnce();
});

it("announces a chosen speaker once and removes it on revocation", async () => {
  const devices = new EventTarget() as EventTarget & { selectAudioOutput(): Promise<MediaDeviceInfo> };
  const changed = vi.fn();
  devices.addEventListener("devicechange", changed);
  let revoke!: PeripheralSink;
  const speakers = installAudioOutput({ features: { audioOutput: true }, start(_, update) {
    revoke = update;
    queueMicrotask(() => update({ type: "data", value: { deviceId: "desk" } }));
    return { stop() {} };
  } }, devices);
  await devices.selectAudioOutput();
  const current = await devices.selectAudioOutput();
  expect(changed).toHaveBeenCalledOnce();
  expect(speakers()).toEqual([current]);
  revoke({ type: "error", name: "NotAllowedError", message: "Revoked" });
  expect(speakers()).toEqual([]);
  expect(changed).toHaveBeenCalledTimes(2);
  await expect(new Audio().setSinkId("desk")).rejects.toMatchObject({ name: "NotFoundError" });
});

it("keeps ordinary playback available if live stream setup fails", async () => {
  const { deviceId, stop } = await chooseSpeaker();
  const audio = new Audio();
  Object.defineProperty(audio, "srcObject", { value: null });
  await expect(audio.setSinkId(deviceId)).rejects.toMatchObject({ name: "NotSupportedError" });
  expect(audio.sinkId).toBe("");
  expect(connected).toHaveBeenCalledWith(defaultOutput);
  expect(stop).toHaveBeenCalledOnce();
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
  expect(() => adapter.prepare("play", [deviceId, NaN], context)).toThrow("Invalid speaker sample rate");
  const play = adapter.prepare("play", [deviceId, 44100], context);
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
