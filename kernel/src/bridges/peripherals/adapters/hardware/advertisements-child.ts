import type { PeripheralsService } from "../../shared";
import { restoreError } from "../errors";
import { eventAttribute } from "../events";
import type { Advertisement, ScanUpdate } from "./shared";

const eventName = "advertisementreceived";

function dispatch(manager: EventTarget, device: EventTarget, data: Advertisement) {
  const event = Object.assign(new Event(eventName, { bubbles: true }), { ...data, device });
  device.dispatchEvent(event);
  if (!event.cancelBubble) manager.dispatchEvent(event);
}

export function installWatch(manager: EventTarget, device: EventTarget, call: (method: string) => Promise<unknown>) {
  eventAttribute(device, eventName);
  if (!("onadvertisementreceived" in manager)) eventAttribute(manager, eventName);
  let watch: AbortController | undefined;
  let watching = false;
  function stop() {
    watch?.abort();
    watch = undefined;
    watching = false;
  }
  async function watchAdvertisements({ signal }: { signal?: AbortSignal } = {}) {
    if (signal?.aborted) {
      stop();
      throw new DOMException("Advertisement watch aborted.", "AbortError");
    }
    if (watch && !watching) throw new DOMException("A watch is already pending.", "InvalidStateError");
    watch ??= new AbortController();
    const current = watch;
    signal?.addEventListener("abort", stop, { once: true, signal: current.signal });
    if (watching) return;
    document.addEventListener("visibilitychange", () => {
      if (document.hidden) stop();
    }, { signal: current.signal });
    const aborted = new Promise<never>((_, reject) => current.signal.addEventListener("abort", () => {
      void call("abortWatch").catch(() => {});
      reject(new DOMException("Advertisement watch aborted.", "AbortError"));
    }, { once: true }));
    try {
      await Promise.race([call("watchAdvertisements"), aborted]);
      if (!current.signal.aborted) watching = true;
    } catch (error) {
      if (watch === current) stop();
      throw error;
    }
  }
  Object.defineProperties(device, {
    watchAdvertisements: { value: watchAdvertisements },
    watchingAdvertisements: { get: () => watching },
  });
  return { stop, receive(data: Advertisement) { if (watching) dispatch(manager, device, data); } };
}

export function installScan(manager: EventTarget, service: PeripheralsService,
    known: Map<string, EventTarget>, sessions: Set<() => void>) {
  eventAttribute(manager, eventName);
  Object.defineProperty(manager, "requestLEScan", { value: async (options = {}) => {
    if (navigator.userActivation?.isActive === false) {
      throw new DOMException("Start a Bluetooth scan from a click.", "SecurityError");
    }
    return new Promise((resolve, reject) => {
      const controller = new AbortController();
      const { signal } = controller;
      const devices = new Map<string, EventTarget>();
      function stop(error: Error = new DOMException("Bluetooth scan ended.", "AbortError")) {
        if (signal.aborted) return;
        controller.abort();
        sessions.delete(stop);
        session.stop();
        devices.clear();
        reject(error);
      }
      const session = service.start({ source: [], capability: "bluetooth", method: "requestLEScan", args: [options] }, event => {
        if (signal.aborted) return;
        if (event.type !== "data") { stop(event.type === "error" ? restoreError(event) : undefined); return; }
        const update = event.value as ScanUpdate;
        if (update.type === "started") {
          const { filters, keepRepeatedDevices, acceptAllAdvertisements } = update;
          resolve({ filters, keepRepeatedDevices, acceptAllAdvertisements, get active() { return !signal.aborted; }, stop });
        } else {
          const { id, data } = update;
          let device = known.get(id) ?? devices.get(id);
          if (!device) {
            device = Object.assign(new EventTarget(), { id, name: data.name, gatt: null });
            eventAttribute(device, eventName);
            devices.set(id, device);
          }
          dispatch(manager, device, data);
        }
      });
      sessions.add(stop);
      document.addEventListener("visibilitychange", () => {
        if (document.hidden) stop();
      }, { signal });
    });
  } });
}
