import { afterEach, expect, it, vi } from "vitest";
import { createGamepadAdapter, gamepadReader } from "../src/bridges/peripherals/adapters/gamepads";
import { createSensorAdapter, sensorClass } from "../src/bridges/peripherals/adapters/sensors";
import { watchEvent } from "../src/bridges/peripherals/adapters/events";
import { createVibrationAdapter, vibrationControl } from "../src/bridges/peripherals/adapters/vibration";
import { createPeripheralsHost } from "../src/bridges/peripherals/host";
import { createPeripheralPermissions, type AskPermission } from "../src/bridges/peripherals/permissions";
import type { HostAdapter } from "../src/bridges/peripherals/shared";

afterEach(() => window.dispatchEvent(new Event("pagehide")));

function setup(name: string, adapter: HostAdapter) {
  const ask = vi.fn<AskPermission>(async () => ({ allow: true, remember: true }));
  const permissions = createPeripheralPermissions({ storage: null, ask });
  const service = createPeripheralsHost(new Map([[name, adapter]]), permissions);
  return { ask, service, revoke: (capability = name) => permissions.revoke({ source: [], capability }) };
}

it("asks for all underlying sensors and clears readings when a single grant is revoked", async () => {
  let hardware: Orientation;
  class Orientation extends EventTarget {
    quaternion = [1, 0, 0, 0];
    timestamp = 12;
    constructor(public options: object) { super(); hardware = this; }
    populateMatrix(target: Float64Array) { target[0] = 42; }
    start() { this.dispatchEvent(new Event("activate")); this.dispatchEvent(new Event("reading")); }
    stop = vi.fn();
  }
  const { service, ask, revoke } = setup("sensor", createSensorAdapter({ AbsoluteOrientationSensor: Orientation }));
  expect(service.features.sensors).toEqual(["AbsoluteOrientationSensor"]);
  const Sensor = sensorClass("AbsoluteOrientationSensor", service);
  const sensor = new Sensor({ frequency: 10 });
  const error = vi.fn();
  sensor.addEventListener("error", error);
  const read = new Promise(resolve => sensor.addEventListener("reading", resolve));
  sensor.start();
  await read;
  expect(ask.mock.calls[0][1].map(p => p.capability)).toEqual(["accelerometer", "gyroscope", "magnetometer"]);
  expect(hardware!.options).toMatchObject({ frequency: 10 });
  expect(sensor).toMatchObject({ activated: true, hasReading: true, timestamp: 12, quaternion: [1, 0, 0, 0] });
  const matrix = new Float32Array(16);
  Reflect.get(sensor, "populateMatrix").call(sensor, matrix);
  expect(matrix[0]).toBe(42);
  expect(() => Reflect.get(sensor, "populateMatrix").call(sensor, new Float32Array(8))).toThrow(TypeError);
  expect(() => Reflect.get(sensor, "populateMatrix").call(sensor, new Uint8Array(16))).toThrow(TypeError);
  revoke("gyroscope");
  expect(hardware!.stop).toHaveBeenCalledOnce();
  expect(error.mock.calls[0][0].error.name).toBe("NotAllowedError");
  expect(sensor).toMatchObject({ activated: false, hasReading: false, timestamp: null, quaternion: null });
});

it("releases a sensor whose native orientation reading becomes unavailable", async () => {
  let native: Orientation;
  class Orientation extends EventTarget {
    timestamp = 1;
    start() { native = this; this.dispatchEvent(new Event("activate")); }
    stop = vi.fn();
    populateMatrix() { throw new DOMException("No reading.", "NotReadableError"); }
  }
  const { service } = setup("sensor", createSensorAdapter({ RelativeOrientationSensor: Orientation }));
  const Sensor = sensorClass("RelativeOrientationSensor", service);
  const sensor = new Sensor();
  const error = vi.fn();
  sensor.addEventListener("error", error);
  sensor.start();
  await vi.waitFor(() => expect(sensor.activated).toBe(true));
  native!.dispatchEvent(new Event("reading"));
  expect(error.mock.calls[0][0].error.name).toBe("NotReadableError");
  expect(sensor.hasReading).toBe(false);
  expect(native!.stop).toHaveBeenCalledOnce();
});

it("exposes read-only sensor fields and independent event handlers on the prototype", () => {
  const { service } = setup("sensor", createSensorAdapter({ Gyroscope: vi.fn() }));
  const Gyroscope = sensorClass("Gyroscope", service);
  const first = new Gyroscope(), second = new Gyroscope();
  expect("x" in Gyroscope.prototype).toBe(true);
  expect("onreading" in Gyroscope.prototype).toBe(true);
  expect("populateMatrix" in Gyroscope.prototype).toBe(false);
  expect(Reflect.set(first, "x", 42)).toBe(false);
  const calls: string[] = [];
  Reflect.set(first, "onreading", () => calls.push("old"));
  first.addEventListener("reading", () => calls.push("listener"));
  Reflect.set(first, "onreading", () => calls.push("new"));
  expect(Reflect.get(second, "onreading")).toBeNull();
  first.dispatchEvent(new Event("reading"));
  expect(calls).toEqual(["new", "listener"]);
});

it("never creates sensors after a denied request and rejects unrelated constructors", async () => {
  const Gyroscope = vi.fn();
  const host = createSensorAdapter({ Gyroscope });
  expect(() => host.prepare("constructor", [{}])).toThrow();
  const { service, ask } = setup("sensor", host);
  ask.mockResolvedValue({ allow: false, remember: false });
  const Sensor = sensorClass("Gyroscope", service);
  const sensor = new Sensor();
  const error = new Promise(resolve => sensor.addEventListener("error", resolve));
  sensor.start();
  await error;
  expect(Gyroscope).not.toHaveBeenCalled();
});

it("polls scoped gamepads synchronously, forwards rumble and releases active motors", async () => {
  const motor = { playEffect: vi.fn(async () => new Promise(() => {})), reset: vi.fn(async () => "complete") };
  const device = { id: "Gamepad", index: 0, connected: true, timestamp: 0, mapping: "standard",
    buttons: [{ pressed: true, touched: true, value: 1 }], axes: [0.5], vibrationActuator: motor };
  const read = vi.fn(() => [device as unknown as Gamepad, null]);
  const { service, revoke } = setup("gamepad", createGamepadAdapter(read));
  const { read: poll } = gamepadReader(service);
  const connected = new Promise(resolve => window.addEventListener("gamepadconnected", resolve, { once: true }));
  const disconnected = vi.fn();
  window.addEventListener("gamepaddisconnected", disconnected, { once: true });
  expect(poll()).toEqual([]);
  expect(read).not.toHaveBeenCalled();
  await connected;
  const first = poll()[0] as Gamepad;
  expect(first.timestamp).toBe(0);
  expect(first.buttons[0].pressed).toBe(true);
  expect(poll()[1]).toBe(null);
  device.axes[0] = 0.75;
  device.timestamp++;
  await vi.waitFor(() => expect(first.axes[0]).toBe(0.75));
  void first.vibrationActuator.playEffect("dual-rumble", { duration: 100 });
  expect(motor.playEffect).toHaveBeenCalledWith("dual-rumble", { duration: 100 });
  revoke();
  expect(motor.reset).toHaveBeenCalledOnce();
  expect(poll()).toEqual([]);
  expect(disconnected).toHaveBeenCalledOnce();
  expect(first.connected).toBe(false);
});

it("starts gamepad delivery for listeners and keeps the first snapshot visible in a once callback", async () => {
  const target = new EventTarget() as Window;
  const pad = { id: "Gamepad", index: 0, connected: true, buttons: [], axes: [], timestamp: 1 };
  const { service, ask } = setup("gamepad", createGamepadAdapter(() => [pad as unknown as Gamepad]));
  const start = vi.spyOn(service, "start");
  const { read, observe } = gamepadReader(service, target);
  watchEvent(target, "gamepadconnected", observe);
  const event = await new Promise(resolve => {
    target.addEventListener("gamepadconnected", e => resolve([e.gamepad, read()[0]]), { once: true });
  });
  expect(event).toMatchObject([pad, pad]);
  expect(ask).toHaveBeenCalledOnce();
  target.addEventListener("gamepaddisconnected", () => read());
  target.dispatchEvent(new Event("pagehide"));
  expect(read()).toEqual([]);
  expect(start).toHaveBeenCalledOnce();
});

it("does not lose control of a running motor when another frame's effect is rejected", async () => {
  const motor = {
    playEffect: vi.fn().mockReturnValueOnce(new Promise(() => {})).mockRejectedValueOnce(new TypeError()),
    reset: vi.fn(async () => "complete"),
  };
  const pad = { id: "Gamepad", index: 0, connected: true, buttons: [], axes: [], timestamp: 1, vibrationActuator: motor };
  const { service } = setup("gamepad", createGamepadAdapter(() => [pad as unknown as Gamepad]));
  const update = vi.fn();
  const connect = (id: string) => service.start({
    source: [{ id, name: id }], capability: "gamepad", method: "getGamepads", args: [],
  }, update);
  const first = connect("first"), second = connect("second");
  await vi.waitFor(() => expect(update).toHaveBeenCalledTimes(2));
  const effect = { index: 0, effect: "dual-rumble" };
  void first.send!(effect);
  await expect(second.send!(effect)).rejects.toThrow(TypeError);
  await expect(second.send!({ index: 0 })).resolves.toBe("preempted");
  second.stop();
  expect(motor.reset).not.toHaveBeenCalled();
  first.stop();
  expect(motor.reset).toHaveBeenCalledOnce();
});

it("lets a new controller listener retry denial or revocation without prompting on every poll", async () => {
  const target = new EventTarget() as Window;
  const pad = { id: "Pad", index: 0, connected: true, buttons: [], axes: [], timestamp: 1 };
  const { service, ask, revoke } = setup("gamepad", createGamepadAdapter(() => [pad as unknown as Gamepad]));
  ask.mockResolvedValueOnce({ allow: false, remember: false });
  const { read, observe } = gamepadReader(service, target);
  watchEvent(target, "gamepadconnected", observe);
  const start = vi.spyOn(service, "start");
  const connected = vi.fn();
  read();
  await vi.waitFor(() => expect(ask).toHaveBeenCalledOnce());
  for (let i = 1; i <= 2; ++i) {
    expect(read()).toEqual([]);
    expect(read()).toEqual([]);
    expect(start).toHaveBeenCalledTimes(i);
    target.addEventListener("gamepadconnected", connected, { once: true });
    await vi.waitFor(() => expect(connected).toHaveBeenCalledTimes(i));
    expect(read()[0]).toMatchObject(pad);
    revoke();
  }
  target.dispatchEvent(new Event("pagehide"));
});

it("shares one subscription across listener styles until the last listener leaves", () => {
  const target = new EventTarget() as Window;
  const stop = vi.fn(), start = vi.fn(() => stop);
  const signal = new AbortController();
  watchEvent(target, "gamepadconnected", start);
  const listener = { handleEvent: vi.fn() };
  const other = new EventTarget();
  target.addEventListener.call(other, "gamepadconnected", listener);
  other.dispatchEvent(new Event("gamepadconnected"));
  expect(listener.handleEvent).toHaveBeenCalledOnce();
  expect(start).not.toHaveBeenCalled();
  listener.handleEvent.mockClear();
  target.addEventListener("gamepadconnected", listener, { signal: signal.signal });
  target.addEventListener("gamepadconnected", listener);
  target.ongamepadconnected = vi.fn();
  target.dispatchEvent(new Event("gamepadconnected"));
  expect(listener.handleEvent).toHaveBeenCalledOnce();
  expect(target.ongamepadconnected).toHaveBeenCalledOnce();
  expect(start).toHaveBeenCalledOnce();
  signal.abort();
  expect(stop).not.toHaveBeenCalled();
  target.ongamepadconnected = null;
  expect(stop).toHaveBeenCalledOnce();
});

it("cancelling a vibration cannot stop a different frame's newer pattern", async () => {
  const vibrate = vi.fn(() => true);
  const { service } = setup("vibration", createVibrationAdapter(vibrate));
  const one = vibrationControl(service);
  const two = vibrationControl(service);
  one(5000);
  await vi.waitFor(() => expect(vibrate).toHaveBeenCalledWith([5000]));
  two([3000, 20, 3000]);
  await vi.waitFor(() => expect(vibrate).toHaveBeenCalledWith([3000, 20, 3000]));
  one(0);
  expect(vibrate).toHaveBeenCalledTimes(2);
  two(0);
  expect(vibrate).toHaveBeenLastCalledWith(0);
});
