import { gattMethods, type DeviceCommand, type DeviceUpdate, type GattInfo } from "./shared";
import { createAdvertisementWatches, serviceUUID, type BluetoothGrant } from "./advertisements-host";

type GattKind = keyof typeof gattMethods;
type Attribute = { kind: GattKind; native: object };
type Server = { connect(): Promise<unknown>; disconnect(): void; connected: boolean };
type Connection = {
  id: string; owner: object; ready: Promise<unknown>; release(notify?: boolean): void;
  attributes: Map<number, Attribute>; handles: Map<EventTarget, number>; signal: AbortSignal;
};
const flags = ["broadcast", "read", "writeWithoutResponse", "write", "notify", "indicate",
  "authenticatedSignedWrites", "reliableWrite", "writableAuxiliaries"];

// Browser grants accumulate at the host origin. Restrict discovery to the
// services requested by this wiki scope, even for a previously paired device.
export function createBluetoothHost() {
  const grants = new Map<string, BluetoothGrant>();
  const watches = createAdvertisementWatches();
  const connections = new WeakMap<EventTarget, Connection>();
  let next = 0;

  return {
    grant(id: string, options: unknown) {
      const { filters = [], optionalServices = [], optionalManufacturerData = [] } = options as {
        filters?: { services?: unknown[] }[]; optionalServices?: unknown[];
        optionalManufacturerData?: number[];
      };
      const allowed = grants.get(id) ?? { services: new Set<string>(), manufacturers: new Set<number>() };
      for (const uuid of [...filters.flatMap(filter => filter.services ?? []), ...optionalServices]) {
        allowed.services.add(serviceUUID(uuid));
      }
      for (const company of optionalManufacturerData) allowed.manufacturers.add(company);
      grants.set(id, allowed);
    },
    forget(device: EventTarget, id: string) {
      watches.stop(device, id);
      const active = connections.get(device);
      if (active?.id === id) active.release();
      grants.delete(id);
    },
    release(device: EventTarget, owner: object) {
      watches.stop(device, owner);
      const active = connections.get(device);
      if (active?.owner === owner) active.release();
    },
    async execute(device: EventTarget, owner: object, emit: (update: DeviceUpdate) => void,
        { id, method, args }: DeviceCommand) {
      const grant = grants.get(id)!;
      if (method === "watchAdvertisements") return watches.start(device, owner, { id, grant, emit });
      if (method === "abortWatch") return watches.stop(device, owner);
      const active = connections.get(device);
      if (active && active.owner !== owner) throw new DOMException("Bluetooth device is in use.", "InvalidStateError");
      // The caller already disconnected synchronously. An echo could undo a new connect().
      if (method === "disconnect") { active?.release(false); return; }
      if (method === "connect") {
        if (active) { await active.ready; return; }
        const server = Reflect.get(device, "gatt") as Server;
        const controller = new AbortController();
        const { signal } = controller;
        function disconnected(notify = true) {
          if (signal.aborted) return;
          controller.abort();
          connections.delete(device);
          if (notify) emit({ type: "gattserverdisconnected", id });
        }
        const ready = server.connect();
        device.addEventListener("gattserverdisconnected", () => disconnected(), { signal });
        const connection: Connection = {
          id, owner, signal, ready, attributes: new Map(), handles: new Map(),
          release(notify) {
            disconnected(notify);
            server.disconnect();
          },
        };
        connections.set(device, connection);
        try {
          await ready;
          if (signal.aborted) {
            if (!connections.has(device) && server.connected) server.disconnect();
            throw new DOMException("Bluetooth access ended.", "AbortError");
          }
          connection.attributes.set(0, { kind: "server", native: server });
        } catch (error) { disconnected(); throw error; }
        return;
      }
      if (!active) throw new DOMException("Connect to the device first.", "NetworkError");
      const [handle, op, ...params] = args;
      const attribute = typeof handle === "number" && active.attributes.get(handle);
      if (!attribute || typeof op !== "string" || !gattMethods[attribute.kind].includes(op)) {
        throw new DOMException("Unknown Bluetooth attribute or operation.", "InvalidStateError");
      }
      const { native, kind } = attribute;
      const allowed = grant.services;
      const serviceLookup = kind === "server" || op.startsWith("getIncludedService");
      if (serviceLookup && params[0] !== undefined && !allowed.has(serviceUUID(params[0]))) {
        throw new DOMException("Select this service in requestDevice().", "SecurityError");
      }
      const result = await Reflect.get(native, op).apply(native, params);
      if (active.signal.aborted) throw new DOMException("Bluetooth disconnected.", "NetworkError");
      if (!op.startsWith("get")) return op === "readValue" ? result : undefined;

      const child = serviceLookup ? "service" : kind === "service" ? "characteristic" : "descriptor";
      const describe = (item: EventTarget): GattInfo => {
        const handle = active.handles.get(item) ?? ++next;
        if (!active.handles.has(item)) {
          active.attributes.set(handle, { kind: child, native: item });
          active.handles.set(item, handle);
          if (child === "characteristic") {
            item.addEventListener("characteristicvaluechanged", () => {
              emit({ type: "characteristicvaluechanged", id, handle, value: Reflect.get(item, "value") });
            }, { signal: active.signal });
          }
        }
        const methods = gattMethods[child].filter(method => typeof Reflect.get(item, method) === "function");
        const info: GattInfo = { handle, kind: child, methods, uuid: Reflect.get(item, "uuid") };
        if (child === "service") info.isPrimary = Reflect.get(item, "isPrimary");
        if (child === "characteristic") {
          const properties = Reflect.get(item, "properties");
          info.properties = Object.fromEntries(flags.map(flag => [flag, !!properties[flag]]));
        }
        return info;
      };
      const permitted = (item: EventTarget) => child !== "service" || allowed.has(Reflect.get(item, "uuid"));
      if (Array.isArray(result)) return result.filter(permitted).map(describe);
      if (!permitted(result)) throw new DOMException("Service not selected.", "SecurityError");
      return describe(result);
    },
  };
}
