import type { HostAdapter, PeripheralSession, PeripheralsService } from "../shared";
import { expose } from "./events";

function pattern(input: unknown): number[] {
  const values = Array.isArray(input) ? input : [input];
  if (!values.every(Number.isFinite)) throw new TypeError("Invalid vibration pattern.");
  // Bound both the native pattern and the duration of the host subscription.
  const times = values.slice(0, 100).map(ms => Math.min(10000, Math.max(0, Math.trunc(ms))));
  if (times.length % 2 === 0) times.pop(); // A trailing pause has no effect.
  return times;
}

export function createVibrationAdapter(vibrate = navigator.vibrate?.bind(navigator)): HostAdapter {
  let playing: (() => void) | undefined;
  return {
    features: { vibration: !!vibrate },
    prepare(method, args) {
      if (!vibrate || method !== "vibrate" || args.length !== 1) throw new TypeError("Invalid vibration request.");
      const times = pattern(args[0]);
      if (!times.some(Boolean)) throw new TypeError("Expected a vibration duration.");
      return { permissions: [{ capability: "vibration", label: "device vibration" }], start(update) {
        const finish = () => {
          if (playing === finish) playing = undefined;
          update({ type: "end" });
        };
        if (document.hidden || !vibrate(times)) {
          finish();
          return { stop() {} };
        }
        const previous = playing;
        playing = finish;
        previous?.();
        const timer = window.setTimeout(finish, times.reduce((sum, value) => sum + value, 0));
        return { stop() {
          window.clearTimeout(timer);
          if (playing === finish) { playing = undefined; vibrate(0); }
        } };
      } };
    },
  };
}

export function vibrationControl(service: PeripheralsService) {
  let current: PeripheralSession | undefined;
  const cancel = () => {
    document.removeEventListener("visibilitychange", onVisibility);
    current?.stop();
    current = undefined;
  };
  const onVisibility = () => { if (document.hidden) cancel(); };
  window.addEventListener("pagehide", cancel, { once: true });
  return (input: number | Iterable<number>) => {
    const times = pattern(typeof input === "number" ? input : Array.from(input));
    cancel();
    if (!times.some(Boolean)) return true;
    if (document.hidden || navigator.userActivation?.hasBeenActive === false) return false;
    const session = service.start({ source: [], capability: "vibration", method: "vibrate", args: [times] }, () => {
      if (current === session) cancel();
    });
    current = session;
    document.addEventListener("visibilitychange", onVisibility);
    // The site permission and native result are asynchronous.
    return true;
  };
}

export function installVibration(service: PeripheralsService) {
  if (service.features.vibration) expose(navigator, "vibrate", vibrationControl(service));
}
