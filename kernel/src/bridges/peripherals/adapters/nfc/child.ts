import type { PeripheralsService } from "../../shared";
import { eventAttribute, expose } from "../events";
import { mediaException } from "../media/shared";
import type { NativeRecord, TagRecord, TagUpdate } from "./shared";

function record({ children, ...fields }: TagRecord): NativeRecord {
  // Keep the method out of structured clones when an app copies a tag.
  return Object.defineProperty(fields, "toRecords", { value() {
    if (children === undefined) throw new DOMException("This record cannot contain records.", "NotSupportedError");
    return children?.map(record) ?? null;
  } }) as NativeRecord;
}

type Options = { signal?: AbortSignal; overwrite?: boolean };
export function readerClass(service: PeripheralsService): new () => EventTarget & {
  scan(options?: Options): Promise<void>;
  write(message: unknown, options?: Options): Promise<void>;
  makeReadOnly?(options?: Options): Promise<void>;
} {
  class NDEFReader extends EventTarget {
    #scanning = false;
    constructor() {
      super();
      eventAttribute(this, "reading");
      eventAttribute(this, "readingerror");
    }
    async scan(options: Options = {}) {
      if (this.#scanning) throw new DOMException("Already scanning.", "InvalidStateError");
      return this.#request("scan", [], options);
    }
    write(message: unknown, options: Options = {}) {
      return this.#request("write", [message, options.overwrite ?? true], options);
    }
    #request(method: string, args: unknown[], { signal }: Options) {
      return new Promise<void>((resolve, reject) => {
        signal?.throwIfAborted();
        if (method === "scan") this.#scanning = true;
        const finish = () => {
          if (method === "scan") this.#scanning = false;
          signal?.removeEventListener("abort", abort);
          window.removeEventListener("pagehide", abort);
        };
        const abort = () => {
          session.stop();
          finish();
          reject(signal?.reason ?? new DOMException("The NFC request ended.", "AbortError"));
        };
        const session = service.start({ source: [], capability: "nfc", method, args }, event => {
          if (event.type !== "data") {
            finish();
            if (event.type === "error") reject(mediaException(event));
            return;
          }
          const value = event.value as TagUpdate;
          if (value.type === "ready") resolve();
          if (value.type === "readingerror") this.dispatchEvent(new Event("readingerror"));
          if (value.type === "reading") {
            const message = { records: value.records.map(record) };
            this.dispatchEvent(Object.assign(new Event("reading"), { serialNumber: value.serialNumber, message }));
          }
        });
        signal?.addEventListener("abort", abort, { once: true });
        window.addEventListener("pagehide", abort, { once: true });
      });
    }
    static {
      if (service.features.nfcLock) {
        expose(this.prototype, "makeReadOnly", function (this: NDEFReader, options: Options = {}) {
          return this.#request("makeReadOnly", [], options);
        });
      }
    }
  }
  return NDEFReader;
}

export function installNfc(service: PeripheralsService) {
  if (service.features.nfc) expose(window, "NDEFReader", readerClass(service));
}
