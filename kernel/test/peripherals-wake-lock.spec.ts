import { afterEach, expect, it, vi } from "vitest";
import { installWakeLockAdapter } from "../src/bridges/peripherals/adapters/wake-lock/child";
import { createWakeLockAdapter } from "../src/bridges/peripherals/adapters/wake-lock/host";
import { createPeripheralsHost } from "../src/bridges/peripherals/host";
import { createPeripheralPermissions } from "../src/bridges/peripherals/permissions";

class NativeLock extends EventTarget implements WakeLockSentinel {
  readonly type = "screen";
  onrelease = null;
  released = false;
  release = vi.fn(async () => {
    if (this.released) return;
    this.released = true;
    this.dispatchEvent(new Event("release"));
  });
}

const original = Object.getOwnPropertyDescriptor(navigator, "wakeLock");
afterEach(() => {
  window.dispatchEvent(new Event("pagehide"));
  if (original) Object.defineProperty(navigator, "wakeLock", original);
  else Reflect.deleteProperty(navigator, "wakeLock");
  vi.restoreAllMocks();
});

function setup(allow: boolean, request: WakeLock["request"]) {
  const permissions = createPeripheralPermissions({
    storage: null, ask: async () => ({ allow, remember: false }),
  });
  const host = createPeripheralsHost(new Map([["screen-wake-lock", createWakeLockAdapter({ request })]]), permissions);
  installWakeLockAdapter({ ...host, start: (request, update) =>
    host.start({ ...request, source: [{ id: "reader", name: "Reader" }] }, update) });
}

it("asks the wiki for permission before acquiring a native lock", async () => {
  const request = vi.fn(async () => new NativeLock());
  setup(false, request);
  await expect(navigator.wakeLock.request()).rejects.toMatchObject({ name: "NotAllowedError" });
  expect(request).not.toHaveBeenCalled();
});

it("releases once when the document makes concurrent release calls", async () => {
  const native = new NativeLock();
  setup(true, async () => native);
  const lock = await navigator.wakeLock.request();
  const released = vi.fn((event: Event) => { expect(event.currentTarget).toBe(lock); });
  lock.onrelease = released;
  await Promise.all([lock.release(), lock.release()]);
  expect(native.release).toHaveBeenCalledOnce();
  expect(released).toHaveBeenCalledOnce();
  expect(lock.released).toBe(true);
});

it("reports a lock released by the browser", async () => {
  const native = new NativeLock();
  setup(true, async () => native);
  const lock = await navigator.wakeLock.request();
  const released = vi.fn();
  lock.addEventListener("release", released);
  await native.release();
  expect(lock.released).toBe(true);
  expect(released).toHaveBeenCalledOnce();
});

it("does not release twice when a pending release overlaps page teardown", async () => {
  const native = new NativeLock();
  const pending = Promise.withResolvers<void>();
  native.release.mockImplementationOnce(() => pending.promise);
  setup(true, async () => native);
  const lock = await navigator.wakeLock.request();
  const release = lock.release();
  window.dispatchEvent(new Event("pagehide"));
  pending.resolve();
  await release;
  expect(native.release).toHaveBeenCalledOnce();
  expect(lock.released).toBe(true);
});

it("releases an acquisition that finishes after the page closes", async () => {
  const native = new NativeLock();
  const acquiring = Promise.withResolvers<WakeLockSentinel>();
  const started = Promise.withResolvers<void>();
  setup(true, () => { started.resolve(); return acquiring.promise; });
  const request = navigator.wakeLock.request();
  await started.promise;
  window.dispatchEvent(new Event("pagehide"));
  acquiring.resolve(native);
  await expect(request).rejects.toMatchObject({ name: "NotAllowedError" });
  expect(native.release).toHaveBeenCalledOnce();
});
