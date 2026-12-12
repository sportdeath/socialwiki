import type { PeripheralsService } from "../../shared";
import { restoreError } from "../errors";
import { eventAttribute, expose } from "../events";

class ScreenLock extends EventTarget {
  #released = false;
  #releaseRequest?: Promise<void>;
  declare onrelease: WakeLockSentinel["onrelease"];
  get type() { return "screen" as const; }
  get released() { return this.#released; }
  static { eventAttribute(this.prototype, "release"); }

  constructor(private releaseNative: () => Promise<void>) { super(); }
  async release() {
    if (this.released) return;
    try {
      await (this.#releaseRequest ??= this.releaseNative());
      this.markReleased();
    } catch (error) {
      this.#releaseRequest = undefined;
      if (!this.released) throw error;
    }
  }
  markReleased() {
    if (this.#released) return;
    this.#released = true;
    this.dispatchEvent(new Event("release"));
  }
}

export function installWakeLockAdapter(service: PeripheralsService) {
  const wakeLock: WakeLock = {
    async request(type = "screen") {
      if (type !== "screen") throw new TypeError("Only screen wake locks are supported.");
      if (document.visibilityState !== "visible") {
        throw new DOMException("The document must be visible.", "NotAllowedError");
      }
      return new Promise<WakeLockSentinel>((resolve, reject) => {
        let lock: ScreenLock | undefined;
        const finish = (error: Error) => {
          window.removeEventListener("pagehide", onHide);
          document.removeEventListener("visibilitychange", onVisibility);
          if (lock) lock.markReleased();
          else reject(error);
        };
        const onHide = () => {
          session.stop();
          finish(new DOMException("The document is no longer visible.", "NotAllowedError"));
        };
        const onVisibility = () => { if (document.hidden) onHide(); };
        const session = service.start({ source: [], capability: "screen-wake-lock", method: "request", args: [type] }, event => {
          if (event.type === "data") {
            lock = new ScreenLock(async () => { await session.send!("release"); });
            resolve(lock);
          } else {
            finish(event.type === "error" ? restoreError(event)
              : new DOMException("The wake lock ended.", "NotAllowedError"));
          }
        });
        window.addEventListener("pagehide", onHide);
        document.addEventListener("visibilitychange", onVisibility);
      });
    },
  };
  expose(navigator, "wakeLock", wakeLock);
}
