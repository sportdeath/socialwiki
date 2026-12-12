import { afterEach, expect, it, vi } from "vitest";
import { createMotionAdapter, installMotion } from "../src/bridges/peripherals/adapters/motion";
import { createPeripheralsHost } from "../src/bridges/peripherals/host";
import { createPeripheralPermissions, type AskPermission } from "../src/bridges/peripherals/permissions";

class Reading extends Event {
  constructor(name: string, data: object) { super(name); Object.assign(this, data); }
}

function setup() {
  const requestPermission = vi.fn(async (_absolute?: boolean) => "granted");
  class HostEvent extends Reading { static requestPermission = requestPermission; }
  const native = Object.assign(new EventTarget(), {
    DeviceMotionEvent: HostEvent, DeviceOrientationEvent: HostEvent,
    ondevicemotion: null, ondeviceorientation: null, ondeviceorientationabsolute: null,
  });
  const ask = vi.fn<AskPermission>(async () => ({ allow: true, remember: false }));
  const permissions = createPeripheralPermissions({ ask, storage: null });
  const adapter = createMotionAdapter(native);
  const service = createPeripheralsHost(new Map([["motion", adapter]]), permissions);
  const child = Object.assign(new EventTarget(), {
    navigator: { userActivation: { isActive: true } },
    DeviceMotionEvent: class extends Reading {},
    DeviceOrientationEvent: class extends Reading { static requestPermission = vi.fn(); },
  });
  installMotion(service, child as unknown as Window);
  return { child, native, ask, requestPermission, permissions };
}

afterEach(() => window.dispatchEvent(new Event("pagehide")));

it("forwards motion fields through one subscription and stops when the last listener leaves", async () => {
  const { child, native, ask } = setup();
  const receive = vi.fn(), once = vi.fn();
  const remove = vi.spyOn(native, "removeEventListener");
  expect("requestPermission" in child.DeviceMotionEvent).toBe(false);
  expect(ask).not.toHaveBeenCalled();
  child.addEventListener("devicemotion", receive);
  child.addEventListener("devicemotion", once, { once: true });
  await vi.waitFor(() => expect(ask).toHaveBeenCalledOnce());
  expect(ask.mock.calls[0][1].map(p => p.capability)).toEqual(["accelerometer", "gyroscope"]);
  const fields = {
    acceleration: null, accelerationIncludingGravity: { x: 0, y: 1, z: 9.8 },
    rotationRate: { alpha: 1, beta: null, gamma: 2 }, interval: 16,
  };
  native.dispatchEvent(new Reading("devicemotion", fields));
  native.dispatchEvent(new Reading("devicemotion", fields));
  expect(once).toHaveBeenCalledOnce();
  expect(receive).toHaveBeenCalledTimes(2);
  expect(receive.mock.calls[0][0]).toBeInstanceOf(child.DeviceMotionEvent);
  expect(receive.mock.calls[0][0]).toMatchObject(fields);
  child.removeEventListener("devicemotion", receive);
  await Promise.resolve();
  expect(remove).toHaveBeenCalledOnce();
});

it("keeps compass fields and absolute orientation behind the magnetometer grant", async () => {
  const { child, native, ask, permissions, requestPermission } = setup();
  const orientation = child.DeviceOrientationEvent;
  const receive = vi.fn();
  expect(await orientation.requestPermission()).toBe("granted");
  expect(requestPermission).toHaveBeenCalledWith(false);
  const listen = vi.spyOn(native, "addEventListener");
  Reflect.set(child, "ondeviceorientation", receive);
  await vi.waitFor(() => expect(listen).toHaveBeenCalledOnce());
  const absolute = { alpha: 1, beta: 2, gamma: 3, absolute: true, webkitCompassHeading: 4 };
  native.dispatchEvent(new Reading("deviceorientation", absolute));
  native.dispatchEvent(new Reading("deviceorientation", { ...absolute, absolute: false }));
  expect(receive).toHaveBeenCalledOnce();
  expect(receive.mock.calls[0][0].webkitCompassHeading).toBeUndefined();
  expect(await orientation.requestPermission(true)).toBe("granted");
  expect(requestPermission).toHaveBeenCalledWith(true);
  expect(ask.mock.calls[1][1].map(p => p.capability)).toEqual(["magnetometer"]);
  native.dispatchEvent(new Reading("deviceorientation", absolute));
  expect(receive.mock.calls[1][0]).toMatchObject(absolute);
  permissions.revoke({ source: [], capability: "magnetometer" });
  native.dispatchEvent(new Reading("deviceorientation", absolute));
  expect(receive).toHaveBeenCalledTimes(2);
  child.dispatchEvent(new Event("pagehide"));
  await Promise.resolve();
  expect(permissions.state({ source: [], capability: "gyroscope" })).toBe("prompt");
});

it("checks activation and document approval before asking the browser", async () => {
  const { child, ask, requestPermission } = setup();
  child.navigator.userActivation.isActive = false;
  await expect(child.DeviceOrientationEvent.requestPermission()).rejects.toMatchObject({ name: "NotAllowedError" });
  expect(ask).not.toHaveBeenCalled();
  child.navigator.userActivation.isActive = true;
  ask.mockResolvedValueOnce({ allow: false, remember: false });
  expect(await child.DeviceOrientationEvent.requestPermission()).toBe("denied");
  expect(requestPermission).not.toHaveBeenCalled();
  requestPermission.mockResolvedValueOnce("denied");
  expect(await child.DeviceOrientationEvent.requestPermission()).toBe("denied");
  expect(requestPermission).toHaveBeenCalledOnce();
});

it("cancels a pending static permission request when the frame closes", async () => {
  const { child, requestPermission, permissions } = setup();
  const native = Promise.withResolvers<string>();
  requestPermission.mockImplementationOnce(() => native.promise);
  const pending = child.DeviceOrientationEvent.requestPermission(true);
  await vi.waitFor(() => expect(requestPermission).toHaveBeenCalledOnce());
  child.dispatchEvent(new Event("pagehide"));
  await expect(pending).rejects.toMatchObject({ name: "AbortError" });
  native.resolve("granted");
  expect(permissions.state({ source: [], capability: "magnetometer" })).toBe("prompt");
});
