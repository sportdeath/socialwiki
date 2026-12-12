import type { PeripheralsService } from "../../shared";
import { eventAttribute, expose } from "../events";
import { restoreError } from "../errors";
import { checkMessage, type MidiCommand, type MidiUpdate, type PortInfo } from "./shared";

export function requestMidi(service: PeripheralsService, options: MIDIOptions = {}) {
  return new Promise<MIDIAccess>((resolve, reject) => {
    type Port = EventTarget & Omit<PortInfo, "canClear">;
    const inputs = new Map<string, Port>();
    const outputs = new Map<string, Port>();
    const known = new Map<string, Port>();
    const access = Object.assign(new EventTarget(), { inputs, outputs, sysexEnabled: false });
    eventAttribute(access, "statechange");
    let stopped = false;

    function describe({ canClear, ...info }: PortInfo) {
      const { id, type } = info;
      const key = type + id;
      const existing = known.get(key);
      if (existing) return Object.assign(existing, info);
      const port = Object.assign(new EventTarget(), info);
      const call = async (method: MidiCommand["method"], data?: Uint8Array, time?: number) => {
        if (stopped) throw new DOMException("MIDI access ended.", "InvalidStateError");
        const current = await session.send!({ id, type, method, data, time } satisfies MidiCommand);
        if (!stopped) Object.assign(port, current);
        return port;
      };
      Object.assign(port, { open: () => call("open"), close: () => call("close") });
      eventAttribute(port, "statechange");
      if (type === "input") {
        const listen = port.addEventListener.bind(port);
        port.addEventListener = (name, listener, options) => {
          listen(name, listener, options);
          // Adding a MIDI message handler implicitly opens the input.
          if (name === "midimessage" && listener && port.connection === "closed") {
            void call("open").catch(() => {});
          }
        };
        eventAttribute(port, "midimessage");
      } else {
        expose(port, "send", (bytes: number[] | Uint8Array, timestamp = 0) => {
          if (stopped || port.state === "disconnected") throw new DOMException("MIDI output disconnected.", "InvalidStateError");
          const data = Uint8Array.from(bytes);
          checkMessage(data, access.sysexEnabled);
          const time = timestamp ? performance.timeOrigin + timestamp : 0;
          void call("send", data, time).catch(() => {});
        });
        if (canClear) expose(port, "clear", () => { void call("clear").catch(() => {}); });
      }
      known.set(key, port);
      return port;
    }
    function change(port: EventTarget) {
      for (const target of [port, access]) target.dispatchEvent(Object.assign(new Event("statechange"), { port }));
    }
    function track(info: PortInfo) {
      const port = describe(info);
      const ports = info.type === "input" ? inputs : outputs;
      if (info.state === "disconnected") ports.delete(info.id);
      else ports.set(info.id, port);
      return port;
    }
    function end(error: Error = new DOMException("MIDI access ended.", "AbortError")) {
      if (stopped) return;
      stopped = true;
      window.removeEventListener("pagehide", hide);
      session.stop();
      inputs.clear();
      outputs.clear();
      for (const port of known.values()) {
        if (port.state !== "disconnected") change(Object.assign(port, { connection: "closed", state: "disconnected" }));
      }
      reject(error);
    }
    const hide = () => end();
    const session = service.start({ source: [], capability: "midi", method: "requestMIDIAccess", args: [options] }, event => {
      if (event.type !== "data") return end(event.type === "error" ? restoreError(event) : undefined);
      const value = event.value as MidiUpdate;
      if (value.type === "access") {
        access.sysexEnabled = value.sysex;
        value.ports.forEach(track);
        resolve(access as unknown as MIDIAccess);
      } else if (value.type === "statechange") {
        change(track(value.port));
      } else {
        const message = typeof MIDIMessageEvent === "function"
          ? new MIDIMessageEvent("midimessage", { data: value.data })
          : Object.assign(new Event("midimessage"), { data: value.data });
        Object.defineProperty(message, "timeStamp", { value: value.time - performance.timeOrigin });
        inputs.get(value.id)?.dispatchEvent(message);
      }
    });
    window.addEventListener("pagehide", hide);
  });
}

export function installMidi(service: PeripheralsService) {
  if (service.features.midi) expose(navigator, "requestMIDIAccess", (options?: MIDIOptions) => requestMidi(service, options));
}
