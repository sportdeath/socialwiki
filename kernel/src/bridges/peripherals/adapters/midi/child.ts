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
    const pending = new Set<(error: Error) => void>();
    const access = Object.assign(new EventTarget(), { inputs, outputs, sysexEnabled: false });
    eventAttribute(access, "statechange");
    let stopped = false;

    function describe({ canClear, ...info }: PortInfo) {
      const { id, type } = info;
      const key = type + id;
      const existing = known.get(key);
      if (existing) return Object.assign(existing, info);
      const port = Object.assign(new EventTarget(), info);
      function call(method: MidiCommand["method"], data?: Uint8Array, time?: number) {
        return new Promise<Port>((resolve, reject) => {
          if (stopped) throw new DOMException("MIDI access ended.", "InvalidStateError");
          pending.add(reject);
          void session.send!({ id, type, method, data, time } satisfies MidiCommand).then(current => {
            if (!stopped) resolve(Object.assign(port, current));
          }).catch(reject).finally(() => pending.delete(reject));
        });
      }
      let opening: Promise<Port> | undefined;
      function open() {
        if (opening) return opening;
        const request: Promise<Port> = call("open").finally(() => {
          if (opening === request) opening = undefined;
        });
        opening = request;
        return request;
      }
      function close() {
        opening = undefined;
        return call("close");
      }
      Object.assign(port, { open, close });
      eventAttribute(port, "statechange");
      if (type === "input") {
        const listen = port.addEventListener.bind(port);
        port.addEventListener = (name, listener, options) => {
          listen(name, listener, options);
          // Adding a MIDI message handler implicitly opens the input.
          if (name === "midimessage" && listener && port.connection === "closed" &&
              !(typeof options === "object" && options?.signal?.aborted)) {
            void open().catch(() => {});
          }
        };
        eventAttribute(port, "midimessage");
      } else {
        expose(port, "send", (bytes: number[] | Uint8Array, timestamp = 0) => {
          if (stopped || port.state === "disconnected") throw new DOMException("MIDI output disconnected.", "InvalidStateError");
          if (!Number.isFinite(timestamp)) throw new TypeError("Invalid MIDI timestamp.");
          if (Array.isArray(bytes) && bytes.some(byte => byte < 0 || byte > 255)) throw new TypeError("Expected MIDI bytes.");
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
      for (const rejectCommand of pending) rejectCommand(error);
      pending.clear();
      window.removeEventListener("pagehide", hide);
      session.stop();
      inputs.clear();
      outputs.clear();
      for (const port of known.values()) {
        if (port.state !== "disconnected" || port.connection !== "closed") {
          change(Object.assign(port, { connection: "closed", state: "disconnected" }));
        }
      }
      reject(error);
    }
    const hide = () => end();
    const session = service.start({ source: [], capability: "midi", method: "requestMIDIAccess", args: [options] }, event => {
      if (stopped) return;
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
