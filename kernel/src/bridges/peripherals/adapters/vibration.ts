import type { HostAdapter, PeripheralSession, PeripheralsService } from "../shared";
import { expose } from "./events";

function pattern(input: unknown): number[] {
  const values = Array.isArray(input) ? input : [input];
  if (!values.every(Number.isFinite)) throw new TypeError("Invalid vibration pattern.");
  // Bound both the native pattern and the duration of the host subscription.
  return values.slice(0, 100).map(ms => Math.min(10000, Math.max(0, Math.trunc(ms))));
}

export function createVibrationAdapter(vibrate = navigator.vibrate?.bind(navigator)): HostAdapter {
  let playing: object | undefined;
  return {
    features: { vibration: !!vibrate },
    prepare(method, args) {
      if (!vibrate || method !== "vibrate" || args.length !== 1) throw new TypeError("Invalid vibration request.");
      const times = pattern(args[0]);
      if (!times.some(Boolean)) throw new TypeError("Expected a vibration duration.");
      return { permissions: [{ capability: "vibration", label: "device vibration" }], start(update) {
        const owner = {};
        if (!document.hidden && vibrate(times)) playing = owner;
        const timer = window.setTimeout(() => {
          if (playing === owner) playing = undefined;
          update({ type: "end" });
        }, playing === owner ? times.reduce((sum, value) => sum + value, 0) : 0);
        return { stop() {
          window.clearTimeout(timer);
          if (playing === owner) { playing = undefined; vibrate(0); }
        } };
      } };
    },
  };
}

export function vibrationControl(service: PeripheralsService) {
  let current: PeripheralSession | undefined;
  window.addEventListener("pagehide", () => current?.stop(), { once: true });
  return (input: number | Iterable<number>) => {
    const times = pattern(typeof input === "number" ? input : Array.from(input));
    current?.stop();
    if (!times.some(Boolean)) return true;
    if (document.hidden || navigator.userActivation?.hasBeenActive === false) return false;
    current = service.start({ source: [], capability: "vibration", method: "vibrate", args: [times] }, () => {});
    // The site permission and native result are asynchronous.
    return true;
  };
}

export function installVibration(service: PeripheralsService) {
  if (service.features.vibration) expose(navigator, "vibrate", vibrationControl(service));
}
