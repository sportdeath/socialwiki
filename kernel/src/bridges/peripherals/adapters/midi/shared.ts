export type PortInfo = Pick<MIDIPort, "id" | "type" | "name" | "manufacturer" | "version" | "state" | "connection">
  & { canClear: boolean };

export type MidiUpdate =
  | { type: "access"; ports: PortInfo[]; sysex: boolean }
  | { type: "statechange"; port: PortInfo }
  | { type: "midimessage"; id: string; data: Uint8Array<ArrayBuffer>; time: number };

export type MidiCommand = { type: MIDIPortType; id: string; method: "open" | "close" | "send" | "clear";
  data?: Uint8Array; time?: number };

export function checkMessage(data: Uint8Array, sysex: boolean) {
  if (!(data instanceof Uint8Array) || !data.length) throw new TypeError("Expected MIDI bytes.");
  if (!sysex && data.includes(0xf0)) throw new DOMException("System exclusive access is required.", "InvalidAccessError");
}
