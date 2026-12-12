import { eventAttribute } from "../events";
import { gattMethods, type GattInfo } from "./shared";

export function installGatt(device: EventTarget, id: string, call: (method: string, ...args: unknown[]) => Promise<unknown>) {
  const cache = new Map<number, EventTarget>();
  let connected = false;
  let generation = 0;
  function disconnect() {
    generation++;
    cache.clear();
    if (!connected) return;
    connected = false;
    device.dispatchEvent(new Event("gattserverdisconnected"));
  }
  const server = {
    device,
    get connected() { return connected; },
    async connect() {
      const before = generation;
      await call("connect");
      if (before !== generation) throw new DOMException("Bluetooth disconnected.", "NetworkError");
      connected = true;
      return server;
    },
    disconnect() {
      void call("disconnect").catch(() => {});
      disconnect();
    },
  };
  Object.defineProperties(device, { id: { value: id }, gatt: { value: server } });
  eventAttribute(device, "gattserverdisconnected");

  function installMethods(target: object, handle: number, supported: string[]) {
    for (const op of supported) {
      Object.defineProperty(target, op, { value: async (...args: unknown[]) => {
        if (!connected) throw new DOMException("Connect to the device first.", "NetworkError");
        const result = await call("gatt", handle, op, ...args);
        if (op === "readValue") Reflect.set(target, "value", result);
        if (op === "startNotifications" || op === "stopNotifications") return target;
        if (!op.startsWith("get")) return result;
        const describe = ({ handle, kind, methods, ...fields }: GattInfo) => {
          const existing = cache.get(handle);
          if (existing) return existing;
          const item = Object.assign(new EventTarget(), fields);
          if (kind === "service") Object.assign(item, { device });
          if (kind === "characteristic") {
            Object.assign(item, { service: target, value: null });
            eventAttribute(item, "characteristicvaluechanged");
          }
          if (kind === "descriptor") Object.assign(item, { characteristic: target, value: null });
          installMethods(item, handle, methods);
          cache.set(handle, item);
          return item;
        };
        return Array.isArray(result) ? result.map(describe) : describe(result as GattInfo);
      } });
    }
  }
  installMethods(server, 0, gattMethods.server);
  return {
    disconnect,
    changed(handle: number, value: DataView) {
      const item = cache.get(handle);
      if (!item) return;
      Reflect.set(item, "value", value);
      item.dispatchEvent(new Event("characteristicvaluechanged"));
    },
  };
}
