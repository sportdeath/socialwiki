import type { PeripheralSession, PeripheralsService } from "../../shared";
import { mediaException } from "../media/shared";
import { eventAttribute, expose } from "../events";
import { installGatt } from "./bluetooth-child";
import { deviceMethods, listMethod, pickMethod, type DeviceDescription, type DeviceUpdate, type HardwareKind } from "./shared";

export function createHardwareManager(kind: HardwareKind, service: PeripheralsService) {
  const manager = new EventTarget();
  const known = new Map<string, EventTarget>();
  const sessions = new Set<() => void>();
  const pick = pickMethod(kind);
  window.addEventListener("pagehide", () => { for (const end of sessions) end(); }, { once: true });
  if (kind !== "bluetooth") {
    for (const name of ["connect", "disconnect"]) eventAttribute(manager, name);
  }

  function request(method: string, args: unknown[]) {
    return new Promise<EventTarget | EventTarget[]>((resolve, reject) => {
      let seq = 0;
      const owned = new Set<string>();
      const states = new Map<string, Record<string, unknown>>();
      const servers = new Map<string, ReturnType<typeof installGatt>>();
      const pending = new Map<number, { resolve: (reply: Extract<DeviceUpdate, {type:"result"}>) => void; reject: (error: Error) => void }>();
      let session: PeripheralSession;
      function end(error: Error = new DOMException("Device access ended.", "AbortError")) {
        for (const p of pending.values()) p.reject(error);
        pending.clear();
        for (const id of owned) {
          servers.get(id)?.disconnect();
          known.delete(id);
          const state = states.get(id)!;
          if ("opened" in state) state.opened = false;
          if (kind === "serial") state.readable = state.writable = null;
        }
        sessions.delete(end);
        session?.stop(); reject(error);
      }
      function device({ id, state }: DeviceDescription) {
        const existing = known.get(id);
        if (existing) return existing;
        const target = new EventTarget();
        const properties = { ...state };
        states.set(id, properties);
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
          if (!owned.has(id) || !sessions.has(end)) throw new DOMException("Device access ended.", "InvalidStateError");
          const number = ++seq;
          const response = new Promise<Extract<DeviceUpdate, {type:"result"}>>((resolve, reject) => {
            pending.set(number, { resolve, reject });
            void session.send!({ seq: number, id, method, args }).catch(error => { pending.delete(number); reject(error); });
          });
          const reply = await response;
          Object.assign(properties, reply.state);
          if (kind === "serial" && method === "open") { properties.readable = reply.readable; properties.writable = reply.writable; }
          if (kind === "serial" && (method === "close" || method === "forget")) properties.readable = properties.writable = null;
          if (method === "forget") {
            servers.get(id)?.disconnect();
            known.delete(id); owned.delete(id);
            if (!owned.size) end();
          }
          return reply.value;
        }
        if (kind === "bluetooth") servers.set(id, installGatt(target, id, call));
        for (const method of kind === "bluetooth" ? ["forget"] : deviceMethods[kind]) {
          Object.defineProperty(target, method, { value: (...args: unknown[]) => call(method, ...args) });
        }
        owned.add(id); known.set(id, target);
        return target;
      }
      sessions.add(end);
      session = service.start({ source: [], capability: kind, method, args }, event => {
        if (event.type !== "data") { end(event.type === "error" ? mediaException(event) : undefined); return; }
        const value = event.value as DeviceUpdate;
        if (value.type === "devices") {
          const items = value.devices.map(device);
          resolve(method === pick && kind !== "hid" ? items[0] : items);
          if (!owned.size) end();
        } else if (value.type === "result") {
          const callback = pending.get(value.seq);
          pending.delete(value.seq);
          if (value.error) callback?.reject(mediaException(value.error));
          else callback?.resolve(value);
        } else if (value.type === "inputreport") {
          const target = known.get(value.id);
          target?.dispatchEvent(Object.assign(new Event("inputreport"), { device: target, reportId: value.reportId, data: value.data }));
        } else if (value.type === "gattserverdisconnected") {
          servers.get(value.id)?.disconnect();
        } else if (value.type === "characteristicvaluechanged") {
          servers.get(value.id)?.changed(value.handle, value.value);
        } else if (owned.has(value.device.id)) {
          const target = known.get(value.device.id)!;
          Object.assign(states.get(value.device.id)!, value.device.state);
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
        if (event.type === "error") reject(mediaException(event));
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
