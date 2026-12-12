import { expect, it, vi } from "vitest";
import { watchEvent } from "../src/bridges/peripherals/adapters/events";

it("stops watching a plain event target on pagehide and respects locked native properties", () => {
  const devices = new EventTarget();
  Object.defineProperty(devices, "ondevicechange", { value: null });
  const stop = vi.fn(), start = vi.fn(() => stop);
  watchEvent(devices, "devicechange", start);
  const changed = vi.fn();
  devices.addEventListener("devicechange", changed);
  expect(start).toHaveBeenCalledOnce();
  devices.dispatchEvent(new Event("devicechange"));
  window.dispatchEvent(new Event("pagehide"));
  devices.dispatchEvent(new Event("devicechange"));
  expect(changed).toHaveBeenCalledOnce();
  expect(stop).toHaveBeenCalledOnce();
});

it("keeps the subscription when a once listener registers itself again", () => {
  const target = new EventTarget();
  const stop = vi.fn(), start = vi.fn(() => stop);
  watchEvent(target, "devicechange", start);
  const listen = vi.fn().mockImplementationOnce(() => target.addEventListener("devicechange", listen, { once: true }));
  target.addEventListener("devicechange", listen, { once: true });
  target.dispatchEvent(new Event("devicechange"));
  expect(stop).not.toHaveBeenCalled();
  target.dispatchEvent(new Event("devicechange"));
  expect(start).toHaveBeenCalledOnce();
  expect(listen).toHaveBeenCalledTimes(2);
  expect(stop).toHaveBeenCalledOnce();
});
