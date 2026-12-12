import type { HostAdapter } from "../../shared";
import { serializeError } from "../errors";

export function createWakeLockAdapter(native: WakeLock | undefined = navigator.wakeLock): HostAdapter {
  return {
    features: { screenWakeLock: !!native?.request },
    prepare(method, args) {
      if (!native || method !== "request" || args.length !== 1 || args[0] !== "screen") {
        throw new TypeError("Expected a screen wake lock request.");
      }
      return {
        permissions: [{ capability: "screen-wake-lock", label: "screen wake lock" }],
        start(update) {
          let lock: WakeLockSentinel | undefined;
          let stopped = false;
          let releasing: Promise<void> | undefined;
          // Page teardown can race a release already requested by the document.
          function release() {
            if (!lock || lock.released) return;
            return releasing ??= lock.release().finally(() => { releasing = undefined; });
          }
          const ended = () => update({ type: "end" });
          void native.request("screen").then(async sentinel => {
            // The document can close while the browser is acquiring the lock.
            if (stopped) { await sentinel.release(); return; }
            lock = sentinel;
            if (lock.released) { ended(); return; }
            lock.addEventListener("release", ended, { once: true });
            update({ type: "data", value: "acquired" });
          }).catch(error => {
            if (!stopped) update({ type: "error", ...serializeError(error) });
          });
          return {
            async send(command) {
              if (command !== "release" || !lock) throw new TypeError("Unknown wake lock command.");
              await release();
              if (!stopped && lock.released) ended();
            },
            stop() {
              stopped = true;
              lock?.removeEventListener("release", ended);
              void release()?.catch(() => {});
            },
          };
        },
      };
    },
  };
}
