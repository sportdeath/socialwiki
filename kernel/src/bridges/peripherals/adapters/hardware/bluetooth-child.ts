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

  function methods(target: object, kind: keyof typeof gattMethods, handle: number) {
    for (const op of gattMethods[kind]) {
      Object.defineProperty(target, op, { value: async (...args: unknown[]) => {
        if (!connected) throw new DOMException("Connect to the device first.", "NetworkError");
        const result = await call("gatt", handle, op, ...args);
        if (op === "readValue") Reflect.set(target, "value", result);
        if (op === "startNotifications" || op === "stopNotifications") return target;
        if (!op.startsWith("get")) return result;
        const describe = ({ handle, ...fields }: GattInfo) => {
          const existing = cache.get(handle);
          if (existing) return existing;
          const child = kind === "server" ? "service" : kind === "service" ? "characteristic" : "descriptor";
          const parent = kind === "server" ? { device } : { [kind]: target, value: null };
          const item = Object.assign(new EventTarget(), fields, parent);
          if (child === "characteristic") eventAttribute(item, "characteristicvaluechanged");
          methods(item, child, handle);
          cache.set(handle, item);
          return item;
        };
        return Array.isArray(result) ? result.map(describe) : describe(result as GattInfo);
      } });
    }
  }
  methods(server, "server", 0);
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
