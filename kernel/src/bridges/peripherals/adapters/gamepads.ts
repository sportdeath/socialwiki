import type { HostAdapter, PeripheralSession, PeripheralsService } from "../shared";
import { expose, watchWindowEvent } from "./events";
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
  const motors = new WeakMap<GamepadHapticActuator, object>();
  return {
    features: { gamepad: !!read },
    prepare(method, args) {
      if (!read || method !== "getGamepads" || args.length) throw new TypeError("Invalid gamepad request.");
      return { permissions: [{ capability: "gamepad", label: "gamepads and controller vibration" }], start(update) {
        const active = new Map<GamepadHapticActuator, object>();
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
            const pad = Number.isInteger(index) && previous[index] && read()[index];
            const motor = pad && pad.id === previous[index]?.id && pad.vibrationActuator;
            if (!motor || signal.aborted || document.hidden) throw new DOMException("Controller unavailable.", "InvalidStateError");
            if (!effect) return active.has(motor) && motors.get(motor) === active.get(motor) ? motor.reset() : "preempted";
            if (effect !== "dual-rumble" && effect !== "trigger-rumble") throw new TypeError("Unknown gamepad effect.");
            // A newer effect can preempt an older one, even in this session.
            const run = {};
            motors.set(motor, run);
            active.set(motor, run);
            try { return await motor.playEffect(effect, params); }
            finally {
              if (motors.get(motor) === run) motors.delete(motor);
              if (active.get(motor) === run) active.delete(motor);
            }
          },
          stop() {
            controller.abort();
            cancelAnimationFrame(frame);
            for (const [motor, run] of active) {
              if (motors.get(motor) === run) void motor.reset().catch(() => {});
            }
            active.clear();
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
  function stop() {
    session?.stop();
    session = undefined;
    receive([]);
    target.removeEventListener("pagehide", stop);
  }
  function start() {
    if (!session) {
      session = service.start({ source: [], capability: "gamepad", method: "getGamepads", args: [] }, event => {
        receive(event.type === "data" ? event.value as (Snapshot | null)[] : []);
      });
      target.addEventListener("pagehide", stop, { once: true });
    }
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
    // getGamepads is synchronous. Poll the latest authorized snapshots.
    polling = true;
    start();
    return pads.slice();
  }
  return { read, observe };
}

export function installGamepads(service: PeripheralsService) {
  if (!service.features.gamepad) return;
  const { read, observe } = gamepadReader(service);
  expose(navigator, "getGamepads", read);
  watchWindowEvent("gamepadconnected", observe);
  watchWindowEvent("gamepaddisconnected", observe);
}
