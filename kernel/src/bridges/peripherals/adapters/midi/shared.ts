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
  // send() must reject malformed messages synchronously, before crossing the frame boundary.
  let remaining = 0;
  let exclusive = false;
  for (const byte of data) {
    if (byte === 0xf4 || byte === 0xf5 || byte === 0xf9 || byte === 0xfd) throw new TypeError("Reserved MIDI status.");
    if (byte >= 0xf8) continue; // Real-time messages may interrupt any other message.
    if (exclusive && byte === 0xf7) { exclusive = false; continue; }
    if (byte < 0x80) {
      if (exclusive) continue;
      if (!remaining) throw new TypeError("Missing MIDI status.");
      remaining--;
      continue;
    }
    if (remaining || exclusive || byte === 0xf7) throw new TypeError("Unexpected MIDI status.");
    if (byte === 0xf0) {
      if (!sysex) throw new DOMException("System exclusive access is required.", "NotAllowedError");
      exclusive = true;
    } else if (byte !== 0xf6) {
      // Program change, channel pressure, quarter frame and song select take one data byte.
      remaining = (byte >= 0xc0 && byte < 0xe0) || byte === 0xf1 || byte === 0xf3 ? 1 : 2;
    }
  }
  if (remaining || exclusive) throw new TypeError("Incomplete MIDI message.");
}
