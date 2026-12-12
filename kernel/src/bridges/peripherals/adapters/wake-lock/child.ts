import type { PeripheralsService } from "../../shared";

class ScreenLock extends EventTarget {
  #released = false;
  #releaseRequest?: Promise<void>;
  #onrelease: WakeLockSentinel["onrelease"] = null;
  get type() { return "screen" as const; }
  get released() { return this.#released; }
  get onrelease() { return this.#onrelease; }
  set onrelease(handler: WakeLockSentinel["onrelease"]) {
    if (this.#onrelease) this.removeEventListener("release", this.#onrelease);
    this.#onrelease = handler;
    if (handler) this.addEventListener("release", handler);
  }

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
        const finish = (error: DOMException) => {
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
            finish(event.type === "error" ? new DOMException(event.message, event.name)
              : new DOMException("The wake lock ended.", "NotAllowedError"));
          }
        });
        window.addEventListener("pagehide", onHide);
        document.addEventListener("visibilitychange", onVisibility);
      });
    },
  };
  const descriptor = Object.getOwnPropertyDescriptor(navigator, "wakeLock");
  if (!descriptor || descriptor.configurable) {
    Object.defineProperty(navigator, "wakeLock", { configurable: true, value: wakeLock });
  }
}
