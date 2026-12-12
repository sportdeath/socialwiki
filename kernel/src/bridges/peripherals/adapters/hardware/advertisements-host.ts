import type { HostAdapter } from "../../shared";
import { serializeError } from "../errors";
import type { Advertisement, DeviceUpdate, ScanUpdate } from "./shared";

export type BluetoothGrant = { services: Set<string>; manufacturers: Set<number> };
type AdvertisingEvent = Event & Advertisement & { device: EventTarget };
type DataFilter = { dataPrefix?: BufferSource; mask?: BufferSource };
type ScanFilter = {
  name?: string; namePrefix?: string; services?: unknown[];
  manufacturerData?: (DataFilter & { companyIdentifier: number })[];
  serviceData?: (DataFilter & { service: unknown })[];
};
type ScanOptions = { acceptAllAdvertisements?: boolean; keepRepeatedDevices?: boolean; filters?: ScanFilter[] };

export function serviceUUID(value: unknown): string {
  const uuid = Reflect.get(globalThis, "BluetoothUUID");
  if (uuid) return uuid.getService(value);
  if (typeof value === "number") return value.toString(16).padStart(8, "0") + "-0000-1000-8000-00805f9b34fb";
  return String(value).toLowerCase();
}

// A structured clone of a DataView includes its entire backing buffer.
function allowedData<K>(source: Map<K, DataView>, allowed?: Set<K>) {
  const data = new Map<K, DataView>();
  for (const [key, value] of source ?? []) {
    if (!allowed || allowed.has(key)) data.set(key, new DataView(bytes(value).slice().buffer));
  }
  return data;
}

function advertisement(event: AdvertisingEvent, grant?: BluetoothGrant): Advertisement {
  const { name, appearance, rssi, txPower } = event;
  return {
    name, appearance, rssi, txPower,
    uuids: (event.uuids ?? []).filter(uuid => !grant || grant.services.has(uuid)),
    serviceData: allowedData(event.serviceData, grant?.services),
    manufacturerData: allowedData(event.manufacturerData, grant?.manufacturers),
  };
}

// Aborting any native watch ends it for every caller. Share one per device,
// filtering each subscriber's events before they leave the host.
type Subscriber = { id: string; grant: BluetoothGrant; emit(update: DeviceUpdate): void };
type Watch = { ready: Promise<void>; controller: AbortController; subscribers: Map<object, Subscriber> };

export function createAdvertisementWatches() {
  const watches = new WeakMap<EventTarget, Watch>();
  function start(device: EventTarget, owner: object, subscriber: Subscriber) {
    let watch = watches.get(device);
    if (!watch) {
      const controller = new AbortController();
      const { signal } = controller;
      const subscribers = new Map<object, Subscriber>();
      const ready = Promise.resolve(Reflect.get(device, "watchAdvertisements").call(device, { signal })).catch(error => {
        if (!signal.aborted) { controller.abort(); watches.delete(device); }
        throw error;
      });
      watch = { ready, controller, subscribers };
      watches.set(device, watch);
      device.addEventListener("advertisementreceived", event => {
        const ad = event as AdvertisingEvent;
        if (ad.device && ad.device !== device) return;
        for (const { id, grant, emit } of subscribers.values()) {
          emit({ type: "advertisementreceived", id, data: advertisement(ad, grant) });
        }
      }, { signal });
    }
    watch.subscribers.set(owner, subscriber);
    return watch.ready;
  }
  function stop(device: EventTarget, ownerOrId: object | string) {
    const watch = watches.get(device);
    if (!watch) return;
    for (const [owner, { id }] of watch.subscribers) {
      if (owner === ownerOrId || id === ownerOrId) watch.subscribers.delete(owner);
    }
    if (watch.subscribers.size === 0) {
      watches.delete(device);
      watch.controller.abort();
    }
  }
  return { start, stop };
}

function bytes(value: ArrayBuffer | ArrayBufferView) {
  return ArrayBuffer.isView(value)
    ? new Uint8Array(value.buffer, value.byteOffset, value.byteLength) : new Uint8Array(value);
}

function matchesData(data: DataView | undefined, filter: DataFilter) {
  if (!data || !filter.dataPrefix) return !!data;
  const mask = filter.mask && bytes(filter.mask);
  const prefix = bytes(filter.dataPrefix);
  return data.byteLength >= prefix.length && prefix.every((byte, i) =>
    ((data.getUint8(i) ^ byte) & (mask?.[i] ?? 0xff)) === 0);
}

// The host receives events for every active scan on navigator.bluetooth.
// Recheck the individual scan's filters, including masked byte prefixes.
function matches(ad: AdvertisingEvent, filter: ScanFilter) {
  return (filter.name === undefined || ad.name === filter.name)
    && (filter.namePrefix === undefined || ad.name?.startsWith(filter.namePrefix))
    && (filter.services ?? []).every(service => ad.uuids?.includes(serviceUUID(service)))
    && (filter.manufacturerData ?? []).every(item => matchesData(ad.manufacturerData?.get(item.companyIdentifier), item))
    && (filter.serviceData ?? []).every(item => matchesData(ad.serviceData?.get(serviceUUID(item.service)), item));
}

export function prepareScan(native: EventTarget, value: unknown,
    selected: (device: EventTarget) => string | undefined): ReturnType<HostAdapter["prepare"]> {
  const { acceptAllAdvertisements = false, keepRepeatedDevices = false, filters = [] } = value as ScanOptions;
  if (typeof acceptAllAdvertisements !== "boolean" || !Array.isArray(filters) || acceptAllAdvertisements === !!filters.length) {
    throw new TypeError("Specify filters or acceptAllAdvertisements.");
  }
  const grant: BluetoothGrant = { services: new Set(), manufacturers: new Set() };
  for (const filter of filters) {
    if (!filter.name && !filter.namePrefix && !filter.services?.length &&
        !filter.serviceData?.length && !filter.manufacturerData?.length) throw new TypeError("Empty Bluetooth filter.");
    for (const service of filter.services ?? []) grant.services.add(serviceUUID(service));
    for (const item of filter.serviceData ?? []) grant.services.add(serviceUUID(item.service));
    for (const item of filter.manufacturerData ?? []) grant.manufacturers.add(item.companyIdentifier);
  }
  return {
    permissions: [{ capability: "bluetoothScan", label: acceptAllAdvertisements
      ? "all nearby Bluetooth advertisements" : "filtered Bluetooth advertisements", needsActivation: true, singleUse: true }],
    start(update) {
      const controller = new AbortController();
      const { signal } = controller;
      const seen = new WeakMap<EventTarget, string>();
      const emit = (value: ScanUpdate) => update({ type: "data", value });
      void (async () => {
        const scan = await Reflect.get(native, "requestLEScan").call(native, value);
        if (signal.aborted) { scan.stop(); return; }
        signal.addEventListener("abort", () => scan.stop(), { once: true });
        native.addEventListener("advertisementreceived", event => {
          const ad = event as AdvertisingEvent;
          if (!scan.active || !ad.device || (!acceptAllAdvertisements && !filters.some(filter => matches(ad, filter)))) return;
          if (seen.has(ad.device) && !keepRepeatedDevices) return;
          // Scanning alone must never add devices to a scope's GATT grants.
          const id = selected(ad.device) ?? seen.get(ad.device) ?? crypto.randomUUID();
          seen.set(ad.device, id);
          emit({ type: "advertisementreceived", id, data: advertisement(ad, acceptAllAdvertisements ? undefined : grant) });
        }, { signal });
        emit({ type: "started", filters, keepRepeatedDevices, acceptAllAdvertisements });
      })().catch(error => update({ type: "error", ...serializeError(error) }));
      return { stop() { controller.abort(); } };
    },
  };
}
