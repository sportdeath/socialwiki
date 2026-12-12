import { afterEach, expect, it, vi } from "vitest";
import { createHardwareManager } from "../src/bridges/peripherals/adapters/hardware/child";
import { createHardwareAdapter } from "../src/bridges/peripherals/adapters/hardware/host";
import { type HardwareKind } from "../src/bridges/peripherals/adapters/hardware/shared";
import { createPeripheralsHost } from "../src/bridges/peripherals/host";
import { createPeripheralPermissions, type AskPermission } from "../src/bridges/peripherals/permissions";

function setup<K extends HardwareKind, T extends EventTarget>(kind: K, device: T, extras = {}) {
  const ask = vi.fn<AskPermission>(async () => ({ allow: true, remember: true }));
  const permissions = createPeripheralPermissions({ storage: null, ask });
  const pick = vi.fn(async () => kind === "hid" ? [device] : device);
  const list = vi.fn(async () => [device]);
  const native = Object.assign(new EventTarget(), { requestDevice: pick, requestPort: pick, getPorts: list, getDevices: list }, extras);
  const host = createPeripheralsHost(new Map([[kind, createHardwareAdapter(kind, native)]]), permissions);
  function scope(id: string, dispatch = (deliver: () => void) => deliver()) {
    const source = [{ id, name: id }];
    const manager = createHardwareManager(kind, {
      ...host, start: (request, update) => host.start({ ...request, source }, event => dispatch(() => update(event))),
    });
    return manager as EventTarget & {
      requestPort(options?: object): Promise<T>;
      requestDevice(options: object): Promise<K extends "hid" ? T[] : T>;
      requestLEScan(options: object): Promise<{ active: boolean; keepRepeatedDevices: boolean; stop(): void }>;
      getDevices(): Promise<T[]>;
      getPorts(): Promise<T[]>;
    };
  }
  return { ask, native, pick, list, scope, permissions };
}

afterEach(() => window.dispatchEvent(new Event("pagehide")));

function advertisingDevice() {
  return Object.assign(new EventTarget(), {
    id: "private", name: "Meter", watchingAdvertisements: false,
    watchAdvertisements: vi.fn(async (_options?: { signal?: AbortSignal }) => {}),
    forget: async () => {},
  });
}

function advertisement(device: EventTarget, name = "Meter") {
  const data = new DataView(Uint8Array.of(0xff, 0x2a, 0x03, 0xff).buffer, 1, 2);
  return Object.assign(new Event("advertisementreceived"), {
    device, name, rssi: -42, uuids: ["battery", "heart"],
    manufacturerData: new Map([[1, data], [2, data]]), serviceData: new Map([["battery", data], ["heart", data]]),
  });
}

it("shares one native watch while filtering the data each Bluetooth chooser granted", async () => {
  const source = advertisingDevice();
  const { scope, permissions } = setup("bluetooth", source);
  const first = await scope("a").requestDevice({
    filters: [{ services: ["battery"], manufacturerData: [{ companyIdentifier: 2 }] }], optionalManufacturerData: [1],
  });
  const second = await scope("b").requestDevice({ acceptAllDevices: true, optionalServices: ["heart"] });
  const a = vi.fn(), b = vi.fn();
  first.addEventListener("advertisementreceived", a);
  second.addEventListener("advertisementreceived", b);
  const controller = new AbortController();
  await first.watchAdvertisements({ signal: controller.signal });
  await second.watchAdvertisements();
  expect(source.watchAdvertisements).toHaveBeenCalledOnce();
  const signal = source.watchAdvertisements.mock.calls[0][0]!.signal!;
  source.dispatchEvent(advertisement(source));
  expect(a.mock.calls[0][0]).toMatchObject({ device: first, rssi: -42, uuids: ["battery"] });
  expect([...a.mock.calls[0][0].manufacturerData.keys()]).toEqual([1]);
  expect(a.mock.calls[0][0].manufacturerData.get(1).buffer.byteLength).toBe(2);
  expect([...a.mock.calls[0][0].serviceData.keys()]).toEqual(["battery"]);
  expect([...b.mock.calls[0][0].serviceData.keys()]).toEqual(["heart"]);
  expect(b.mock.calls[0][0].manufacturerData.size).toBe(0);
  controller.abort();
  expect(first.watchingAdvertisements).toBe(false);
  expect(signal.aborted).toBe(false);
  source.dispatchEvent(advertisement(source));
  expect(a).toHaveBeenCalledOnce();
  expect(b).toHaveBeenCalledTimes(2);
  permissions.revoke({ source: [{ id: "b", name: "b" }], capability: "bluetooth" });
  expect(signal.aborted).toBe(true);
  expect(second.watchingAdvertisements).toBe(false);
});

it("aborts pending watches, releases forgotten devices and leaves unsupported methods absent", async () => {
  const native = advertisingDevice();
  native.watchAdvertisements.mockImplementationOnce(() => new Promise(() => {}));
  const { scope } = setup("bluetooth", native);
  const device = await scope("meter", queueMicrotask).requestDevice({ acceptAllDevices: true });
  const controller = new AbortController();
  const pending = device.watchAdvertisements({ signal: controller.signal });
  await expect(device.watchAdvertisements()).rejects.toMatchObject({ name: "InvalidStateError" });
  controller.abort();
  await expect(pending).rejects.toMatchObject({ name: "AbortError" });
  await expect(device.watchAdvertisements({ signal: controller.signal })).rejects.toMatchObject({ name: "AbortError" });
  expect(native.watchAdvertisements.mock.calls[0][0]?.signal?.aborted).toBe(true);
  await device.watchAdvertisements();
  expect(device.watchingAdvertisements).toBe(true);
  await device.forget();
  expect(device.watchingAdvertisements).toBe(false);
  expect(native.watchAdvertisements.mock.calls[1][0]?.signal?.aborted).toBe(true);
  const basic = setup("bluetooth", new EventTarget()).scope("basic");
  expect("requestLEScan" in basic).toBe(false);
  expect("watchAdvertisements" in await basic.requestDevice({ acceptAllDevices: true })).toBe(false);
});

it("filters multiplexed LE scans by service, name and masked data without granting GATT access", async () => {
  const device = advertisingDevice();
  const stop = vi.fn();
  const { native, permissions, scope } = setup("bluetooth", device, { requestLEScan: async () => ({ active: true, stop }) });
  const first = scope("a"), second = scope("b");
  const a = vi.fn(), b = vi.fn();
  first.addEventListener("advertisementreceived", a);
  second.addEventListener("advertisementreceived", b);
  const scan = await first.requestLEScan({ filters: [{
    namePrefix: "Me", services: ["battery"], serviceData: [{ service: "battery", dataPrefix: Uint8Array.of(0x2a) }],
    manufacturerData: [{ companyIdentifier: 1, dataPrefix: Uint8Array.of(0x20), mask: Uint8Array.of(0xf0) }],
  }] });
  const all = await second.requestLEScan({ acceptAllAdvertisements: true, keepRepeatedDevices: true });
  native.dispatchEvent(advertisement(device, "Other"));
  native.dispatchEvent(advertisement(device));
  native.dispatchEvent(advertisement(device));
  expect(a).toHaveBeenCalledOnce();
  expect(b).toHaveBeenCalledTimes(3);
  const event = a.mock.calls[0][0];
  expect(event.device.id).not.toBe(device.id);
  expect(event.device.id).not.toBe(b.mock.calls[0][0].device.id);
  expect(event.device.gatt).toBeNull();
  expect(await first.getDevices()).toEqual([]);
  expect([...event.manufacturerData.keys()]).toEqual([1]);
  expect(event.uuids).toEqual(["battery"]);
  expect(b.mock.calls[0][0].device).toBe(b.mock.calls[1][0].device);
  scan.stop();
  expect(scan.active).toBe(false);
  expect(all.active).toBe(true);
  permissions.revoke({ source: [{ id: "b", name: "b" }], capability: "bluetoothScan" });
  expect(all.active).toBe(false);
  expect(stop).toHaveBeenCalledTimes(2);
});

it("never starts a denied scan and stops a late native scan after revocation", async () => {
  const deferred = Promise.withResolvers<{ active: boolean; stop(): void }>();
  const requestLEScan = vi.fn(() => deferred.promise);
  const { ask, scope, permissions } = setup("bluetooth", advertisingDevice(), { requestLEScan });
  const manager = scope("a");
  ask.mockResolvedValueOnce({ allow: false, remember: false });
  await expect(manager.requestLEScan({ acceptAllAdvertisements: true })).rejects.toMatchObject({ name: "NotAllowedError" });
  expect(requestLEScan).not.toHaveBeenCalled();
  const pending = manager.requestLEScan({ acceptAllAdvertisements: true });
  await vi.waitFor(() => expect(requestLEScan).toHaveBeenCalledOnce());
  permissions.revoke({ source: [{ id: "a", name: "a" }], capability: "bluetoothScan" });
  await expect(pending).rejects.toMatchObject({ name: "NotAllowedError" });
  const stop = vi.fn();
  deferred.resolve({ active: true, stop });
  await vi.waitFor(() => expect(stop).toHaveBeenCalledOnce());
});

it("can reconnect immediately when Bluetooth responses cross an asynchronous boundary", async () => {
  const gatt = { async connect() { return this; }, disconnect() {} };
  const { scope } = setup("bluetooth", Object.assign(new EventTarget(), { gatt }));
  const device = await scope("meter", queueMicrotask).requestDevice({ acceptAllDevices: true });
  const server = await device.gatt.connect();
  server.disconnect();
  await expect(server.connect()).resolves.toBe(server);
});

it("keeps GATT services scoped, delivers notifications and invalidates handles on disconnect", async () => {
  const data = new DataView(Uint8Array.of(90).buffer);
  const descriptor = { uuid: "label", readValue: async () => data };
  const characteristic = Object.assign(new EventTarget(), {
    uuid: "level", value: data, properties: { read: true, notify: true },
    readValue: async () => data, writeValueWithResponse: vi.fn(async () => {}),
    getDescriptor: async () => descriptor, startNotifications: async () => {},
  });
  const included = { uuid: "included", isPrimary: false };
  const battery = {
    uuid: "battery", isPrimary: true, getCharacteristic: async () => characteristic,
    getIncludedServices: async () => [included, { uuid: "other" }],
    getIncludedService: async (_uuid: string) => included,
  };
  const gatt = {
    connected: false,
    async connect() { this.connected = true; return this; },
    disconnect() { this.connected = false; },
    getPrimaryServices: async () => [battery, { uuid: "other" }],
    getPrimaryService: vi.fn(async (_uuid: string) => battery),
  };
  const device = Object.assign(new EventTarget(), { name: "Meter", gatt });
  const { scope, permissions } = setup("bluetooth", device);
  const meter = scope("meter"), sibling = scope("other");
  const selected = await meter.requestDevice({ filters: [{ services: ["battery"] }], optionalServices: ["included"] });
  expect(await meter.getDevices()).toEqual([selected]);
  expect(await sibling.getDevices()).toEqual([]);
  const server = await selected.gatt.connect();
  expect(server.connected).toBe(true);
  expect((await server.getPrimaryServices()).map(item => item.uuid)).toEqual(["battery"]);
  await expect(server.getPrimaryService("other")).rejects.toMatchObject({ name: "SecurityError" });
  expect(gatt.getPrimaryService).not.toHaveBeenCalled();
  const service = await server.getPrimaryService("battery");
  expect((await service.getIncludedServices()).map(item => item.uuid)).toEqual(["included"]);
  await expect(service.getIncludedService("other")).rejects.toMatchObject({ name: "SecurityError" });
  const level = await service.getCharacteristic();
  expect("writeValueWithoutResponse" in level).toBe(false);
  expect(level.properties.read).toBe(true);
  expect(await level.readValue()).toEqual(data);
  expect(await (await level.getDescriptor()).readValue()).toEqual(data);
  await level.writeValueWithResponse();
  expect(characteristic.writeValueWithResponse).toHaveBeenCalledOnce();
  const changed = vi.fn();
  level.addEventListener("characteristicvaluechanged", changed);
  await level.startNotifications();
  characteristic.dispatchEvent(new Event("characteristicvaluechanged"));
  expect(changed).toHaveBeenCalledOnce();
  const other = await sibling.requestDevice({ acceptAllDevices: true, optionalServices: ["other"] });
  await expect(other.gatt.connect()).rejects.toMatchObject({ name: "InvalidStateError" });
  const disconnected = vi.fn();
  selected.addEventListener("gattserverdisconnected", disconnected);
  device.dispatchEvent(new Event("gattserverdisconnected"));
  expect(disconnected).toHaveBeenCalledOnce();
  expect(server.connected).toBe(false);
  await server.connect();
  await expect(level.readValue()).rejects.toMatchObject({ name: "InvalidStateError" });
  permissions.revoke({ source: [{ id: "meter", name: "meter" }], capability: "bluetooth" });
  expect(gatt.connected).toBe(false);
  characteristic.dispatchEvent(new Event("characteristicvaluechanged"));
  expect(changed).toHaveBeenCalledOnce();
  const fresh = await meter.requestDevice({ acceptAllDevices: true, optionalServices: ["other"] });
  await fresh.gatt.connect();
  await expect(fresh.gatt.getPrimaryService("battery")).rejects.toMatchObject({ name: "SecurityError" });
});

it("keeps USB choices scoped and returns transfer data and packet descriptors", async () => {
  const data = new DataView(Uint8Array.of(0x24).buffer);
  const configuration = { interfaces: [{ interfaceNumber: 0, claimed: true, alternate: {} }] };
  const usb = Object.assign(new EventTarget(), {
    vendorId: 42, productId: 5, configuration, configurations: [configuration], opened: false,
    async open() { this.opened = true; },
    async close() { this.opened = false; },
    async transferIn(_endpoint: number, _length: number) { return { status: "ok", data }; },
    async isochronousTransferIn(_endpoint: number, _packets: number[]) { return { data, packets: [{ status: "ok", data }] }; },
    async forget() {},
  });
  const { scope, list, pick, ask } = setup("usb", usb);
  ask.mockResolvedValue({ allow: true, remember: false });
  const drawing = scope("drawing");
  const chat = scope("chat");
  expect(await chat.getDevices()).toEqual([]);
  expect(list).not.toHaveBeenCalled();
  const selected = await drawing.requestDevice({ filters: [{ vendorId: 42 }] });
  expect(pick).toHaveBeenCalledWith({ filters: [{ vendorId: 42 }] });
  expect(await drawing.getDevices()).toEqual([selected]);
  await selected.open();
  expect((await selected.transferIn(1, 1)).data.getUint8(0)).toBe(0x24);
  expect((await selected.isochronousTransferIn(1, [1])).packets[0].data.getUint8(0)).toBe(0x24);
  expect(await chat.getDevices()).toEqual([]);
  expect(ask).toHaveBeenCalledTimes(1);
  const other = await chat.requestDevice({ filters: [] });
  expect(selected.configuration.interfaces[0].claimed).toBe(true);
  expect(other.configuration.interfaces[0].claimed).toBe(false);
  expect(other.configurations[0].interfaces[0].claimed).toBe(false);
  await selected.forget();
  expect(usb.opened).toBe(false);
  expect(await drawing.getDevices()).toEqual([]);
  await expect(selected.open()).rejects.toMatchObject({ name: "InvalidStateError" });
});

it("serializes hardware ownership, delivers HID reports and releases the device on revocation", async () => {
  const hid = Object.assign(new EventTarget(), {
    vendorId: 8, productId: 4, productName: "Test HID", collections: [], opened: false,
    async open() { this.opened = true; },
    async close() { this.opened = false; },
    sendReport: vi.fn(async (_id: number, _data: Uint8Array) => {}),
  });
  const { scope, permissions } = setup("hid", hid);
  const [drawing] = await scope("drawing").requestDevice({ filters: [] });
  expect("sendFeatureReport" in drawing).toBe(false);
  expect("forget" in drawing).toBe(true);
  const [chat] = await scope("chat").requestDevice({ filters: [] });
  await drawing.open();
  await expect(chat.open()).rejects.toMatchObject({ name: "InvalidStateError" });
  await drawing.sendReport(7, Uint8Array.of(9));
  expect(hid.sendReport).toHaveBeenCalledWith(7, Uint8Array.of(9));
  const reports = vi.fn();
  const other = vi.fn();
  drawing.addEventListener("inputreport", reports);
  chat.addEventListener("inputreport", other);
  const data = new DataView(Uint8Array.of(19).buffer);
  hid.dispatchEvent(Object.assign(new Event("inputreport"), { reportId: 5, data }));
  expect(reports.mock.calls[0][0]).toMatchObject({ device: drawing, reportId: 5, data });
  expect(other).not.toHaveBeenCalled();
  permissions.revoke({ source: [{ id: "drawing", name: "drawing" }], capability: "hid" });
  await vi.waitFor(() => expect(hid.opened).toBe(false));
  await chat.open();
  await expect(drawing.sendReport(1, Uint8Array.of(1))).rejects.toMatchObject({ name: "InvalidStateError" });
  await chat.close();
});

it("forgets a device across the same scope without closing a different scope's lease", async () => {
  const hid = Object.assign(new EventTarget(), {
    opened: false, async open() { this.opened = true; }, async close() { this.opened = false; },
    async sendReport() {}, async forget() {},
  });
  const { scope } = setup("hid", hid);
  const tab = scope("music"), sibling = scope("music"), other = scope("game");
  const [first] = await tab.requestDevice({ filters: [] });
  await first.open();
  const [second] = await sibling.getDevices();
  const [unrelated] = await other.requestDevice({ filters: [] });
  expect(unrelated.opened).toBe(false);
  await unrelated.forget();
  expect(hid.opened).toBe(true);
  const report = vi.fn();
  first.addEventListener("inputreport", report);
  await second.forget();
  hid.dispatchEvent(new Event("inputreport"));
  expect(report).not.toHaveBeenCalled();
  expect(hid.opened).toBe(false);
  expect(first.opened).toBe(false);
  await expect(first.sendReport()).rejects.toMatchObject({ name: "InvalidStateError" });
  expect(await tab.getDevices()).toEqual([]);
});

it("releases a disconnected device and drops a late transfer from its earlier connection", async () => {
  const transfer = Promise.withResolvers<DataView>();
  const hid = Object.assign(new EventTarget(), {
    opened: false, async open() { this.opened = true; }, async close() { this.opened = false; },
    receiveFeatureReport: vi.fn(() => transfer.promise),
  });
  const { scope, native } = setup("hid", hid);
  const [first] = await scope("drawing").requestDevice({ filters: [] });
  const [next] = await scope("other").requestDevice({ filters: [] });
  await first.open();
  const pending = first.receiveFeatureReport();
  await vi.waitFor(() => expect(hid.receiveFeatureReport).toHaveBeenCalledOnce());
  native.dispatchEvent(Object.assign(new Event("disconnect"), { device: hid }));
  await vi.waitFor(() => expect(hid.opened).toBe(false));
  native.dispatchEvent(Object.assign(new Event("connect"), { device: hid }));
  await next.open();
  transfer.resolve(new DataView(new ArrayBuffer(1)));
  await expect(pending).rejects.toMatchObject({ name: "AbortError" });
  expect(first.opened).toBe(false);
  expect(next.opened).toBe(true);
});

function serialPort() {
  const write = vi.fn();
  const serial = Object.assign(new EventTarget(), {
    getInfo: () => ({ usbVendorId: 11 }), connected: true,
    readable: new ReadableStream<Uint8Array>({ start(c) { c.enqueue(Uint8Array.of(1, 2)); } }),
    writable: new WritableStream<Uint8Array>({ write }),
    open: vi.fn(async (_options: object) => {}), close: vi.fn(async () => {}),
  });
  return { serial, write, ...setup("serial", serial) };
}

it("moves bytes through both serial streams and releases their native locks on teardown", async () => {
  const { serial, write, scope } = serialPort();
  const port = await scope("drawing").requestPort();
  expect(port.getInfo()).toEqual({ usbVendorId: 11 });
  await port.open({ baudRate: 9600 });
  expect(serial.open).toHaveBeenCalledWith({ baudRate: 9600 });
  const reader = port.readable.getReader();
  expect((await reader.read()).value).toEqual(Uint8Array.of(1, 2));
  reader.releaseLock();
  const writer = port.writable.getWriter();
  await writer.write(Uint8Array.of(9));
  writer.releaseLock();
  await vi.waitFor(() => expect(write.mock.calls[0][0]).toEqual(Uint8Array.of(9)));
  window.dispatchEvent(new Event("pagehide"));
  await vi.waitFor(() => expect(serial.close).toHaveBeenCalledTimes(1));
  expect(serial.writable.locked || serial.readable.locked).toBe(false);
});

it("disconnects a serial port even if the page never reads its input", async () => {
  const { serial, scope, native } = serialPort();
  const port = await scope("drawing").requestPort();
  await port.open({ baudRate: 9600 });
  serial.connected = false;
  native.dispatchEvent(Object.assign(new Event("disconnect"), { port: serial }));
  expect(port.readable).toBeNull();
  expect(port.writable).toBeNull();
  await vi.waitFor(() => expect(serial.close).toHaveBeenCalledOnce());
  expect(serial.readable.locked || serial.writable.locked).toBe(false);
});

it("leaves a denied hardware chooser unopened", async () => {
  const { scope, ask, pick } = setup("usb", new EventTarget());
  ask.mockResolvedValueOnce({ allow: false, remember: true });
  await expect(scope("drawing").requestDevice({ filters: [] })).rejects.toMatchObject({ name: "NotAllowedError" });
  expect(pick).not.toHaveBeenCalled();
});
