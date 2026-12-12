export const hardwareKinds = ["serial", "usb", "hid"] as const;
export type HardwareKind = typeof hardwareKinds[number];
export const deviceMethods: Record<HardwareKind, readonly string[]> = {
  serial: ["open", "close", "getSignals", "setSignals", "forget"],
  usb: ["open", "close", "selectConfiguration", "claimInterface", "releaseInterface", "selectAlternateInterface",
    "controlTransferIn", "controlTransferOut", "transferIn", "transferOut", "isochronousTransferIn",
    "isochronousTransferOut", "clearHalt", "reset", "forget"],
  hid: ["open", "close", "sendReport", "sendFeatureReport", "receiveFeatureReport", "forget"],
};
export type DeviceState = Record<string, unknown>;
export type DeviceDescription = { id: string; state: DeviceState };
export type DeviceUpdate =
  | { type: "devices"; devices: DeviceDescription[] }
  | { type: "connect" | "disconnect"; device: DeviceDescription }
  | { type: "inputreport"; id: string; reportId: number; data: DataView }
  | { type: "result"; seq: number; state?: DeviceState; value?: unknown;
      readable?: ReadableStream<Uint8Array>; writable?: WritableStream<Uint8Array>; error?: { name: string; message: string } };
export type DeviceCommand = { id: string; seq: number; method: string; args: unknown[] };
export function listMethod(kind: HardwareKind) { return kind === "serial" ? "getPorts" : "getDevices"; }
export function pickMethod(kind: HardwareKind) { return kind === "serial" ? "requestPort" : "requestDevice"; }
