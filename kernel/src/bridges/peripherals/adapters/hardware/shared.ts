export const hardwareKinds = ["serial", "usb", "hid", "bluetooth"] as const;
export type HardwareKind = typeof hardwareKinds[number];
export const deviceMethods: Record<HardwareKind, readonly string[]> = {
  serial: ["open", "close", "getSignals", "setSignals", "forget"],
  usb: ["open", "close", "selectConfiguration", "claimInterface", "releaseInterface", "selectAlternateInterface",
    "controlTransferIn", "controlTransferOut", "transferIn", "transferOut", "isochronousTransferIn",
    "isochronousTransferOut", "clearHalt", "reset", "forget"],
  hid: ["open", "close", "sendReport", "sendFeatureReport", "receiveFeatureReport", "forget"],
  bluetooth: ["connect", "disconnect", "gatt", "forget", "watchAdvertisements", "abortWatch"],
};
export type DeviceState = Record<string, unknown>;
type DeviceInfo = { id: string; state: DeviceState };
export type DeviceDescription = DeviceInfo & { methods: string[]; canWatch?: boolean };
export type Advertisement = {
  name?: string; appearance?: number; rssi?: number; txPower?: number;
  uuids: string[]; manufacturerData: Map<number, DataView>; serviceData: Map<string, DataView>;
};
type AdvertisementUpdate = { type: "advertisementreceived"; id: string; data: Advertisement };
export type ScanUpdate =
  | { type: "started"; filters: unknown[]; keepRepeatedDevices: boolean; acceptAllAdvertisements: boolean }
  | AdvertisementUpdate;
export type DeviceUpdate =
  | { type: "devices"; devices: DeviceDescription[] }
  | { type: "forgotten"; id: string }
  | { type: "connect" | "disconnect"; device: DeviceInfo }
  | { type: "inputreport"; id: string; reportId: number; data: DataView }
  | { type: "gattserverdisconnected"; id: string }
  | AdvertisementUpdate
  | { type: "characteristicvaluechanged"; id: string; handle: number; value: DataView }
  | { type: "result"; seq: number; state?: DeviceState; value?: unknown;
      readable?: ReadableStream<Uint8Array>; writable?: WritableStream<Uint8Array>; error?: { name: string; message: string } };
export type DeviceCommand = { id: string; seq: number; method: string; args: unknown[] };
export type GattInfo = {
  handle: number;
  kind: Exclude<keyof typeof gattMethods, "server">;
  methods: string[];
  uuid: string;
  isPrimary?: boolean;
  properties?: Record<string, boolean>;
};
export const gattMethods = {
  server: ["getPrimaryService", "getPrimaryServices"],
  service: ["getCharacteristic", "getCharacteristics", "getIncludedService", "getIncludedServices"],
  characteristic: ["getDescriptor", "getDescriptors", "readValue", "writeValue",
    "writeValueWithResponse", "writeValueWithoutResponse", "startNotifications", "stopNotifications"],
  descriptor: ["readValue", "writeValue"],
};
export function listMethod(kind: HardwareKind) { return kind === "serial" ? "getPorts" : "getDevices"; }
export function pickMethod(kind: HardwareKind) { return kind === "serial" ? "requestPort" : "requestDevice"; }
