import type { HostAdapter, PeripheralSession, PeripheralsService } from "../shared";
import { expose, watchEvent } from "./events";
import { serializeError } from "./errors";

type Snapshot = Omit<Gamepad, "vibrationActuator"> & { effects?: string[] };
type Rumble = { index: number; effect?: GamepadHapticEffectType; params?: GamepadEffectParameters };

function snapshot(pad: Gamepad): Snapshot {
  const { axes, buttons, connected, id, index, mapping, timestamp, vibrationActuator } = pad;
  const effects = (vibrationActuator as GamepadHapticActuator & { effects?: string[] })?.effects;
  return { id, index, mapping, connected, timestamp: timestamp ? performance.timeOrigin + timestamp : 0,
    axes: [...axes], buttons: buttons.map(({ pressed, touched, value }) => ({ pressed, touched, value })),
    effects: vibrationActuator ? [...(effects ?? ["dual-rumble"])] : undefined };
}

export function createGamepadAdapter(read = navigator.getGamepads?.bind(navigator)): HostAdapter {
  // A rejected request does not necessarily preempt the playing effect.
  const effects = new Set<{ motor: GamepadHapticActuator; owner: AbortSignal }>();
  const latest = (motor: GamepadHapticActuator) => [...effects].findLast(effect => effect.motor === motor);
  return {
    features: { gamepad: !!read },
    prepare(method, args) {
      if (!read || method !== "getGamepads" || args.length) throw new TypeError("Invalid gamepad request.");
      return { permissions: [{ capability: "gamepad", label: "gamepads and controller vibration" }], start(update) {
        const controller = new AbortController();
        const { signal } = controller;
        let previous: (Snapshot | null)[] = [];
        let frame = 0;
        function sample() {
          cancelAnimationFrame(frame);
          if (signal.aborted || document.hidden) return;
          try {
            const pads = read();
            // No polling loop until the browser exposes at least one controller.
            if (pads.some(Boolean)) frame = requestAnimationFrame(sample);
            if (pads.length === previous.length && pads.every((pad, i) => pad
                ? pad.id === previous[i]?.id && pad.timestamp > 0 && performance.timeOrigin + pad.timestamp === previous[i]?.timestamp
                : !previous[i])) return;
            previous = pads.map(pad => pad && snapshot(pad));
            update({ type: "data", value: previous });
          } catch (error) { update({ type: "error", ...serializeError(error) }); }
        }
        window.addEventListener("gamepadconnected", sample, { signal });
        window.addEventListener("gamepaddisconnected", sample, { signal });
        document.addEventListener("visibilitychange", sample, { signal });
        sample();
        return {
          async send(message) {
            const { index, effect, params } = message as Rumble;
            const pad = !signal.aborted && !document.hidden && Number.isInteger(index) && previous[index] && read()[index];
            const motor = pad && pad.connected && pad.id === previous[index]?.id && pad.vibrationActuator;
            if (!motor) throw new DOMException("Controller unavailable.", "InvalidStateError");
            if (effect === undefined) return latest(motor)?.owner === signal ? motor.reset() : "preempted";
            if (effect !== "dual-rumble" && effect !== "trigger-rumble") throw new TypeError("Unknown gamepad effect.");
            const run = { motor, owner: signal };
            effects.add(run);
            try { return await motor.playEffect(effect, params); }
            finally { effects.delete(run); }
          },
          stop() {
            controller.abort();
            cancelAnimationFrame(frame);
            for (const run of effects) {
              if (run.owner !== signal) continue;
              if (latest(run.motor) === run) void run.motor.reset().catch(() => {});
              effects.delete(run);
            }
          },
        };
      } };
    },
  };
}

export function gamepadReader(service: PeripheralsService, target = window) {
  let pads: (Snapshot | null)[] = [];
  let session: PeripheralSession | undefined;
  const notify = (type: string, gamepad: object) => target.dispatchEvent(Object.assign(new Event(type), { gamepad }));
  function receive(snapshots: (Snapshot | null)[]) {
    const before = pads;
    const added: object[] = [];
    pads = snapshots.map((info, index) => {
      if (!info) return null;
      const { effects, ...data } = info;
      if (data.timestamp) data.timestamp -= performance.timeOrigin;
      let pad = before[index];
      if (!pad || pad.id !== info.id) {
        const play = (effect?: GamepadHapticEffectType, params?: GamepadEffectParameters) => {
          if (pads[index] !== pad) return Promise.reject(new DOMException("Controller disconnected.", "InvalidStateError"));
          return session!.send!({ index, effect, params } satisfies Rumble);
        };
        const vibrationActuator = effects ? { type: "dual-rumble", effects, playEffect: play, reset: () => play() } : null;
        pad = Object.assign(data, { vibrationActuator });
        added.push(pad);
      } else Object.assign(pad, data);
      return pad;
    });
    before.forEach((pad, index) => {
      if (pad && pad !== pads[index]) notify("gamepaddisconnected", Object.assign(pad, { connected: false }));
    });
    for (const pad of added) notify("gamepadconnected", pad);
  }
  let polling = false;
  let observers = 0;
  let closed = false;
  function stop() {
    session?.stop();
    session = undefined;
    receive([]);
  }
  target.addEventListener("pagehide", () => {
    closed = true;
    stop();
  }, { once: true });
  function start() {
    if (closed || session) return;
    session = service.start({ source: [], capability: "gamepad", method: "getGamepads", args: [] }, event => {
      if (event.type === "data") receive(event.value as (Snapshot | null)[]);
      else {
        session = undefined;
        receive([]);
      }
    });
  }
  function observe() {
    ++observers;
    start();
    return () => {
      observers--;
      if (!observers && !polling) stop();
    };
  }
  function read() {
    // A polling loop gets one attempt. A fresh listener can retry after denial.
    if (!polling && !observers) start();
    polling = true;
    return pads.slice();
  }
  return { read, observe };
}

export function installGamepads(service: PeripheralsService) {
  if (!service.features.gamepad) return;
  const { read, observe } = gamepadReader(service);
  expose(navigator, "getGamepads", read);
  watchEvent(window, "gamepadconnected", observe);
  watchEvent(window, "gamepaddisconnected", observe);
}
