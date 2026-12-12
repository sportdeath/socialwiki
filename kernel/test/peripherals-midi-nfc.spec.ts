import { afterEach, expect, it, vi } from "vitest";
import { createMidiAdapter } from "../src/bridges/peripherals/adapters/midi/host";
import { requestMidi } from "../src/bridges/peripherals/adapters/midi/child";
import { createNfcAdapter } from "../src/bridges/peripherals/adapters/nfc/host";
import { readerClass } from "../src/bridges/peripherals/adapters/nfc/child";
import { createPeripheralsHost } from "../src/bridges/peripherals/host";
import { createPeripheralPermissions, type AskPermission } from "../src/bridges/peripherals/permissions";
import type { HostAdapter } from "../src/bridges/peripherals/shared";

function setup(name: string, adapter: HostAdapter) {
  const ask = vi.fn<AskPermission>(async () => ({ allow: true, remember: true }));
  const permissions = createPeripheralPermissions({ storage: null, ask });
  const service = createPeripheralsHost(new Map([[name, adapter]]), permissions);
  return { ask, service, revoke: (capability = name) => permissions.revoke({ source: [], capability }) };
}
afterEach(() => window.dispatchEvent(new Event("pagehide")));

function midi() {
  const port = (type: "input" | "output") => Object.assign(new EventTarget(), {
    id: type, name: "Keyboard", type, connection: "closed", state: "connected",
    open: vi.fn(async function (this: MIDIPort) { Object.assign(this, { connection: "open" }); return this; }),
    close: vi.fn(async function (this: MIDIPort) { Object.assign(this, { connection: "closed" }); return this; }),
  });
  const input = port("input");
  const output = Object.assign(port("output"), { send: vi.fn(), clear: vi.fn() });
  const access = Object.assign(new EventTarget(), { sysexEnabled: true,
    inputs: new Map([["input", input]]), outputs: new Map([["output", output]]) });
  const request = vi.fn(async () => access as unknown as MIDIAccess);
  return { ...setup("midi", createMidiAdapter(request)), request, access, input, output };
}

it("opens MIDI inputs on first use, forwards port changes and cancels scheduled output on revocation", async () => {
  const { service, revoke, access, input, output } = midi();
  const local = await requestMidi(service);
  expect(local.sysexEnabled).toBe(false);
  const keys = local.inputs.get("input")!;
  const synth = local.outputs.get("output")!;
  expect(input.open).not.toHaveBeenCalled();
  const receive = vi.fn();
  keys.onmidimessage = receive;
  expect(input.open).toHaveBeenCalledOnce();
  const message = (data: number[]) => input.dispatchEvent(Object.assign(new Event("midimessage"), { data: Uint8Array.from(data) }));
  message([144, 60, 90]);
  message([240, 1, 247]);
  expect(receive).toHaveBeenCalledOnce();
  expect([...receive.mock.calls[0][0].data]).toEqual([144, 60, 90]);
  expect("canClear" in synth).toBe(false);
  synth.send([144, 60, 90], 100);
  expect(output.send).toHaveBeenCalledWith([144, 60, 90], 100);
  expect(() => synth.send([240, 1, 247])).toThrow(/exclusive/);
  const changed = vi.fn();
  local.addEventListener("statechange", changed);
  input.state = "disconnected";
  access.dispatchEvent(Object.assign(new Event("statechange"), { port: input }));
  expect(local.inputs.size).toBe(0);
  expect(changed.mock.calls[0][0].port).toBe(keys);
  revoke();
  expect(output.clear).toHaveBeenCalledOnce();
  expect(output.close).toHaveBeenCalledOnce();
  expect(input.close).toHaveBeenCalledOnce();
  expect(() => synth.send([128, 60, 0])).toThrow(/disconnected/);
  message([144, 64, 127]);
  expect(receive).toHaveBeenCalledOnce();
});

it("authorizes MIDI System Exclusive separately before asking the host browser", async () => {
  const { service, ask, request, output } = midi();
  await requestMidi(service);
  ask.mockResolvedValueOnce({ allow: false, remember: false });
  await expect(requestMidi(service, { sysex: true })).rejects.toMatchObject({ name: "NotAllowedError" });
  expect(ask.mock.calls[1][1].map(p => p.capability)).toEqual(["midi-sysex"]);
  expect(request).toHaveBeenCalledOnce();
  const extended = await requestMidi(service, { sysex: true });
  extended.outputs.get("output")!.send([240, 1, 247]);
  expect(output.send).toHaveBeenCalledWith([240, 1, 247], 0);
});

it("validates complete MIDI sequences synchronously and permits interleaved real-time bytes", async () => {
  const { service, output } = midi();
  const synth = (await requestMidi(service)).outputs.get("output")!;
  for (const invalid of [[0x90, 60], [60, 1], [0x90, 60, 1, 61, 1], [0xf9], [0x90, 60, 256]]) {
    expect(() => synth.send(invalid)).toThrow(TypeError);
  }
  expect(() => synth.send([0xf0, 1, 0xf7])).toThrow(expect.objectContaining({ name: "NotAllowedError" }));
  expect(output.send).not.toHaveBeenCalled();
  const valid = [0xc0, 5, 0x90, 60, 0xf8, 90, 0xf6];
  synth.send(valid);
  expect(output.send).toHaveBeenCalledWith(valid, 0);
  const extended = (await requestMidi(service, { sysex: true })).outputs.get("output")!;
  expect(() => extended.send([0xf0, 1])).toThrow(TypeError);
  extended.send([0xf0, 1, 0xf8, 0xf7]);
});

it("opens an input once for multiple listeners and rejects an unfinished open on revocation", async () => {
  const { service, input, revoke } = midi();
  const keys = (await requestMidi(service)).inputs.get("input")!;
  input.open.mockImplementationOnce(() => new Promise(() => {}));
  keys.addEventListener("midimessage", vi.fn(), { signal: AbortSignal.abort() });
  expect(input.open).not.toHaveBeenCalled();
  keys.onmidimessage = vi.fn();
  keys.addEventListener("midimessage", vi.fn());
  const pending = keys.open();
  expect(input.open).toHaveBeenCalledOnce();
  revoke();
  await expect(pending).rejects.toMatchObject({ name: "NotAllowedError" });
  expect(keys.state).toBe("disconnected");
});

it("keeps a reopened port in the set released on revocation", async () => {
  const { service, input, revoke } = midi();
  const keys = (await requestMidi(service)).inputs.get("input")!;
  await Promise.all([keys.open(), keys.close(), keys.open()]);
  expect(input.open).toHaveBeenCalledTimes(2);
  expect(keys.connection).toBe("open");
  revoke();
  expect(input.close).toHaveBeenCalledTimes(2);
});

it("cancels scheduled MIDI output if access ends while close is pending", async () => {
  const { service, output, revoke } = midi();
  const synth = (await requestMidi(service)).outputs.get("output")!;
  const closing = Promise.withResolvers<MIDIPort>();
  output.close.mockImplementationOnce(() => closing.promise);
  synth.send([0x90, 60, 80], performance.now() + 1000);
  const pending = synth.close();
  revoke();
  await expect(pending).rejects.toMatchObject({ name: "NotAllowedError" });
  expect(output.clear).toHaveBeenCalledOnce();
  closing.resolve(synth);
});

function nfc() {
  let reader: Native;
  class Native extends EventTarget {
    constructor() { super(); reader = this; }
    scan = vi.fn(async (_options: { signal: AbortSignal }) => {});
    write = vi.fn(async (_message: unknown, _options: { signal: AbortSignal; overwrite: boolean }) => {});
    async makeReadOnly() {}
  }
  const bridge = setup("nfc", createNfcAdapter(Native));
  const Reader = readerClass(bridge.service);
  return { ...bridge, local: new Reader(), native: () => reader };
}

it("delivers NDEF bytes and nested records, cancels scanning and permits a new scan", async () => {
  const { local, native, revoke } = nfc();
  const controller = new AbortController();
  const receive = vi.fn();
  local.addEventListener("reading", receive);
  await local.scan({ signal: controller.signal });
  await expect(local.scan()).rejects.toMatchObject({ name: "InvalidStateError" });
  const reader = native();
  const leaf = { recordType: "text", data: new DataView(Uint8Array.of(65).buffer), toRecords() { throw new TypeError(); } };
  const read = () => reader.dispatchEvent(Object.assign(new Event("reading"), {
    serialNumber: "tag", message: { records: [{ recordType: "smart-poster", toRecords: () => [leaf] }] },
  }));
  read();
  expect(receive.mock.calls[0][0].message.records[0].toRecords()[0].data.getUint8(0)).toBe(65);
  controller.abort();
  expect(reader.scan.mock.calls[0][0].signal.aborted).toBe(true);
  read();
  expect(receive).toHaveBeenCalledOnce();
  await local.scan();
  revoke();
  expect(native().scan.mock.calls[0][0].signal.aborted).toBe(true);
});

it("separates NFC reading, writing and irreversible tag locking and honors pre-abort", async () => {
  const { local, native, ask } = nfc();
  await expect(local.scan({ signal: AbortSignal.abort() })).rejects.toMatchObject({ name: "AbortError" });
  expect(ask).not.toHaveBeenCalled();
  await local.scan();
  await local.write("hello", { overwrite: false });
  expect(native().write).toHaveBeenCalledWith("hello", expect.objectContaining({ overwrite: false }));
  await local.makeReadOnly!();
  await local.makeReadOnly!();
  expect(ask.mock.calls.map(call => call[1][0].capability)).toEqual(["nfc", "nfc-write", "nfc-lock", "nfc-lock"]);
});

it("allows another scan after startup fails and ignores queued readings from an aborted scan", async () => {
  const { service } = nfc();
  const callbacks: Parameters<typeof service.start>[1][] = [];
  const Reader = readerClass({ ...service, start: vi.fn<typeof service.start>((_, update) => {
    callbacks.push(update);
    return { stop() {} };
  }).mockImplementationOnce(() => { throw new Error("Reader unavailable"); }) });
  const reader = new Reader();
  await expect(reader.scan()).rejects.toThrow("Reader unavailable");
  const controller = new AbortController();
  const first = reader.scan({ signal: controller.signal });
  controller.abort();
  await expect(first).rejects.toMatchObject({ name: "AbortError" });
  const receive = vi.fn();
  reader.addEventListener("reading", receive);
  const second = reader.scan();
  callbacks[0]({ type: "data", value: { type: "reading", records: [] } });
  callbacks[0]({ type: "end" });
  expect(receive).not.toHaveBeenCalled();
  callbacks[1]({ type: "data", value: { type: "ready" } });
  await second;
  await expect(reader.scan()).rejects.toMatchObject({ name: "InvalidStateError" });
});
