import type { DeviceState, HardwareKind } from "./shared";

// WebUSB descriptors and transfer results have Web IDL getters that structuredClone cannot copy.
function fields(value: object, keys: string[]): DeviceState {
  return Object.fromEntries(keys.filter(key => key in value).map(key => [key, Reflect.get(value, key)]));
}
function list(value: object, key: string, describe: (item: object) => DeviceState) {
  return Array.from(Reflect.get(value, key) ?? [], describe);
}
function alternate(value: object) {
  return { ...fields(value, ["alternateSetting", "interfaceClass", "interfaceSubclass", "interfaceProtocol", "interfaceName"]),
    endpoints: list(value, "endpoints", ep => fields(ep, ["endpointNumber", "direction", "type", "packetSize"])) };
}
function configuration(value: object, opened: boolean) {
  return { ...fields(value, ["configurationValue", "configurationName"]), interfaces: list(value, "interfaces", iface => ({
    interfaceNumber: Reflect.get(iface, "interfaceNumber"), claimed: opened && Reflect.get(iface, "claimed"),
    alternates: list(iface, "alternates", alternate),
    alternate: alternate(Reflect.get(iface, "alternate")),
  })) };
}
export function describeDevice(kind: HardwareKind, device: EventTarget, ownsDevice: boolean): DeviceState {
  if (kind === "bluetooth") return fields(device, ["name"]);
  if (kind === "serial") return { info: Reflect.get(device, "getInfo").call(device), connected: Reflect.get(device, "connected") };
  const opened = ownsDevice && Reflect.get(device, "opened");
  if (kind === "hid") return { opened, ...fields(device, ["vendorId", "productId", "productName", "collections"]) };
  const current = Reflect.get(device, "configuration");
  return { opened, ...fields(device, ["usbVersionMajor", "usbVersionMinor", "usbVersionSubminor",
    "deviceClass", "deviceSubclass", "deviceProtocol", "vendorId", "productId", "deviceVersionMajor",
    "deviceVersionMinor", "deviceVersionSubminor", "manufacturerName", "productName", "serialNumber"]),
    configurations: list(device, "configurations", item => configuration(item, opened)),
    configuration: current ? configuration(current, opened) : null };
}
export function transferResult(value: unknown) {
  if (!value || typeof value !== "object") return value;
  const result = fields(value, ["status", "data", "bytesWritten"]);
  if ("packets" in value) result.packets = list(value, "packets", item => fields(item, ["status", "data", "bytesWritten"]));
  return result;
}
