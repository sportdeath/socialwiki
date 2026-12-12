import type { HostAdapter, PermissionRequirement } from "../../shared";
import { serializeError } from "../errors";
import { checkMessage, type MidiCommand, type MidiUpdate, type PortInfo } from "./shared";

type Output = MIDIOutput & { clear?(): void };
function describe(port: MIDIPort): PortInfo {
  const { id, type, name, manufacturer, version, state, connection } = port;
  return { id, type, name, manufacturer, version, state, connection, canClear: typeof (port as Output).clear === "function" };
}

export function createMidiAdapter(request = navigator.requestMIDIAccess?.bind(navigator)): HostAdapter {
  return {
    features: { midi: !!request },
    prepare(method, args) {
      if (!request || method !== "requestMIDIAccess" || args.length !== 1) throw new TypeError("Invalid MIDI request.");
      const options = args[0] as MIDIOptions;
      const sysex = !!options.sysex;
      const permissions: PermissionRequirement[] = [{ capability: "midi", label: "MIDI devices", reuseActive: true }];
      if (sysex) permissions.push({ capability: "midi-sysex", label: "MIDI system exclusive messages" });
      return { permissions, start(update) {
        const controller = new AbortController();
        const { signal } = controller;
        const used = new Set<MIDIPort>();
        let access: MIDIAccess | undefined;
        const emit = (value: MidiUpdate) => { if (!signal.aborted) update({ type: "data", value }); };

        void request({ sysex, software: !!options.software }).then(result => {
          if (signal.aborted) return;
          access = result;
          access.addEventListener("statechange", event => {
            if (event.port) emit({ type: "statechange", port: describe(event.port) });
          }, { signal });
          const ports = [...access.inputs.values(), ...access.outputs.values()].map(describe);
          emit({ type: "access", ports, sysex: sysex && access.sysexEnabled });
        }).catch(error => update({ type: "error", ...serializeError(error) }));

        const message = (event: MIDIMessageEvent) => {
          if (!event.data || (!(sysex && access?.sysexEnabled) && event.data.includes(0xf0))) return;
          const port = event.currentTarget as MIDIInput;
          emit({ type: "midimessage", id: port.id, data: event.data, time: performance.timeOrigin + event.timeStamp });
        };
        return {
          async send(value) {
            const { type, id, method, time, data } = value as MidiCommand;
            const port = type === "input" ? access?.inputs.get(id) : type === "output" ? access?.outputs.get(id) : null;
            if (!port || signal.aborted) throw new DOMException("MIDI port unavailable.", "InvalidStateError");
            if (method === "open") {
              used.add(port);
              if (type === "input") (port as MIDIInput).addEventListener("midimessage", message, { signal });
              try { await port.open(); }
              catch (error) {
                if (type === "input") (port as MIDIInput).removeEventListener("midimessage", message);
                used.delete(port);
                throw error;
              }
              if (signal.aborted) { await port.close(); return; }
            } else if (method === "close") {
              if (type === "input") (port as MIDIInput).removeEventListener("midimessage", message);
              await port.close();
              used.delete(port);
            } else if (method === "send" && type === "output" && data) {
              checkMessage(data, sysex && !!access?.sysexEnabled);
              used.add(port);
              (port as MIDIOutput).send(Array.from(data), time ? time - performance.timeOrigin : 0);
            } else if (method === "clear" && type === "output") {
              (port as Output).clear?.();
            } else throw new TypeError("Invalid MIDI command.");
            return { state: port.state, connection: port.connection };
          },
          stop() {
            controller.abort();
            for (const port of used) {
              if (port.type === "output") {
                try { (port as Output).clear?.(); } catch { /* The device may already be unplugged. */ }
              }
              void port.close().catch(() => {});
            }
            used.clear();
          },
        };
      } };
    },
  };
}
