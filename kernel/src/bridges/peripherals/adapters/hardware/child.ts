import type { PeripheralSession, PeripheralsService } from "../../shared";
import { restoreError } from "../errors";
import { eventAttribute, expose } from "../events";
import { installGatt } from "./bluetooth-child";
import { installScan, installWatch } from "./advertisements-child";
import { listMethod, pickMethod, type DeviceDescription, type DeviceState, type DeviceUpdate, type HardwareKind } from "./shared";

type DeviceReply = Extract<DeviceUpdate, { type: "result" }>;
type Device = {
  target: EventTarget;
  state: DeviceState;
  server?: ReturnType<typeof installGatt>;
  watch?: ReturnType<typeof installWatch>;
};

export function createHardwareManager(kind: HardwareKind, service: PeripheralsService) {
  const manager = new EventTarget();
  const known = new Map<string, EventTarget>();
  const sessions = new Set<() => void>();
  const pick = pickMethod(kind);
  window.addEventListener("pagehide", () => { for (const end of sessions) end(); }, { once: true });
  if (kind !== "bluetooth") {
    for (const name of ["connect", "disconnect"]) eventAttribute(manager, name);
  } else if (service.features.bluetoothScan) {
    installScan(manager, service, known, sessions);
  }

  function request(method: string, args: unknown[]) {
    return new Promise<EventTarget | EventTarget[]>((resolve, reject) => {
      let seq = 0;
      const devices = new Map<string, Device>();
      const pending = new Map<number, { id: string; resolve: (reply: DeviceReply) => void; reject: (error: Error) => void }>();
      let session: PeripheralSession;
      function release(id: string, error: Error) {
        const device = devices.get(id);
        if (!device) return;
        devices.delete(id);
        known.delete(id);
        const { state, watch, server } = device;
        if ("opened" in state) state.opened = false;
        if (kind === "serial") state.readable = state.writable = null;
        watch?.stop();
        server?.disconnect();
        for (const [seq, command] of pending) {
          if (command.id !== id) continue;
          pending.delete(seq);
          command.reject(error);
        }
      }
      function end(error: Error = new DOMException("Device access ended.", "AbortError")) {
        if (!sessions.delete(end)) return;
        for (const id of devices.keys()) release(id, error);
        session?.stop();
        reject(error);
      }
      function forget(id: string) {
        release(id, new DOMException("Device forgotten.", "AbortError"));
        if (!devices.size) end();
      }
      function createDevice({ id, state: properties, methods, canWatch }: DeviceDescription) {
        const existing = known.get(id);
        if (existing) return existing;
        const target = new EventTarget();
        for (const key of Object.keys(properties)) {
          if (key !== "info") Object.defineProperty(target, key, { get: () => properties[key] });
        }
        if (kind === "serial") {
          properties.readable = properties.writable = null;
          Object.defineProperties(target, { getInfo: { value: () => structuredClone(properties.info) },
            readable: { get: () => properties.readable }, writable: { get: () => properties.writable } });
          for (const name of ["connect", "disconnect"]) eventAttribute(target, name);
        }
        if (kind === "hid") eventAttribute(target, "inputreport");
        async function call(method: string, ...args: unknown[]) {
          if (!devices.has(id) || !sessions.has(end)) throw new DOMException("Device access ended.", "InvalidStateError");
          const number = ++seq;
          const response = new Promise<DeviceReply>((resolve, reject) => {
            pending.set(number, { id, resolve, reject });
            void session.send!({ seq: number, id, method, args }).catch(error => { pending.delete(number); reject(error); });
          });
          const reply = await response;
          if (!devices.has(id)) throw new DOMException("Device access ended.", "AbortError");
          Object.assign(properties, reply.state);
          if (kind === "serial" && method === "open") { properties.readable = reply.readable; properties.writable = reply.writable; }
          if (kind === "serial" && method === "close") properties.readable = properties.writable = null;
          if (method === "forget") forget(id);
          return reply.value;
        }
        devices.set(id, {
          target, state: properties,
          server: kind === "bluetooth" ? installGatt(target, id, call) : undefined,
          watch: canWatch ? installWatch(manager, target, call) : undefined,
        });
        for (const method of methods) {
          Object.defineProperty(target, method, { value: (...args: unknown[]) => call(method, ...args) });
        }
        known.set(id, target);
        return target;
      }
      sessions.add(end);
      session = service.start({ source: [], capability: kind, method, args }, event => {
        if (!sessions.has(end)) return;
        if (event.type !== "data") { end(event.type === "error" ? restoreError(event) : undefined); return; }
        const value = event.value as DeviceUpdate;
        if (value.type === "devices") {
          const items = value.devices.map(createDevice);
          resolve(method === pick && kind !== "hid" ? items[0] : items);
          if (!devices.size) end();
        } else if (value.type === "forgotten") {
          forget(value.id);
        } else if (value.type === "result") {
          const callback = pending.get(value.seq);
          pending.delete(value.seq);
          if (value.error) callback?.reject(restoreError(value.error));
          else callback?.resolve(value);
        } else if (value.type === "inputreport") {
          const target = devices.get(value.id)?.target;
          target?.dispatchEvent(Object.assign(new Event("inputreport"), { device: target, reportId: value.reportId, data: value.data }));
        } else if (value.type === "gattserverdisconnected") {
          devices.get(value.id)?.server?.disconnect();
        } else if (value.type === "advertisementreceived") {
          devices.get(value.id)?.watch?.receive(value.data);
        } else if (value.type === "characteristicvaluechanged") {
          devices.get(value.id)?.server?.changed(value.handle, value.value);
        } else {
          const device = devices.get(value.device.id);
          if (!device) return;
          const { target, state } = device;
          Object.assign(state, value.device.state);
          if (kind === "serial" && value.type === "disconnect") state.readable = state.writable = null;
          const detail = kind === "serial" ? { port: target } : { device: target };
          if (kind === "serial") target.dispatchEvent(Object.assign(new Event(value.type), detail));
          manager.dispatchEvent(Object.assign(new Event(value.type), detail));
        }
      });
    });
  }
  if (kind !== "bluetooth" || service.features.bluetoothList) {
    Object.defineProperty(manager, listMethod(kind), { value: () => request(listMethod(kind), []) });
  }
  if (kind === "bluetooth" && service.features.bluetoothAvailability) {
    Object.defineProperty(manager, "getAvailability", { value: () => new Promise((resolve, reject) => {
      service.start({ source: [], capability: kind, method: "getAvailability", args: [] }, event => {
        if (event.type === "data") resolve(event.value);
        if (event.type === "error") reject(restoreError(event));
      });
    }) });
  }
  Object.defineProperty(manager, pick, { value: async (options = {}) => {
    if (navigator.userActivation?.isActive === false) throw new DOMException("Choose a device from a click.", "SecurityError");
    return request(pick, [options]);
  } });
  return manager;
}

export function installHardwareManager(kind: HardwareKind, service: PeripheralsService) {
  if (!service.features[kind]) return;
  expose(navigator, kind, createHardwareManager(kind, service));
}
