import type { HostAdapter } from "../../shared";
import { serializeError } from "../errors";
import type { NativeReader, NativeRecord, TagRecord, TagUpdate } from "./shared";

function describe(record: NativeRecord): TagRecord {
  const { id, recordType, mediaType, encoding, lang, data } = record;
  const result: TagRecord = { id, recordType, mediaType, encoding, lang, data };
  // Only certain record types can themselves contain NDEF messages.
  try { result.children = record.toRecords()?.map(describe) ?? null; } catch { /* Leaf record. */ }
  return result;
}

export function createNfcAdapter(Reader: (new () => NativeReader) | undefined = Reflect.get(window, "NDEFReader")): HostAdapter {
  const nfcLock = typeof Reader?.prototype.makeReadOnly === "function";
  return {
    features: { nfc: !!Reader, nfcLock },
    prepare(method, args) {
      if (!Reader || (method !== "scan" && method !== "write" && !(method === "makeReadOnly" && nfcLock))
          || args.length !== (method === "write" ? 2 : 0)) {
        throw new TypeError("Invalid NFC request.");
      }
      const permission = method === "scan" ? { capability: "nfc", label: "NFC tag reader" }
        : method === "write" ? { capability: "nfc-write", label: "NFC tag writing", action: "write to an NFC tag" }
        : { capability: "nfc-lock", label: "permanent NFC tag locking",
          action: "permanently make an NFC tag read-only", singleUse: true };
      return { permissions: [{ ...permission, needsActivation: true }], start(update) {
        const reader = new Reader();
        const controller = new AbortController();
        const { signal } = controller;
        const emit = (value: TagUpdate) => { if (!signal.aborted) update({ type: "data", value }); };
        void (async () => {
          if (method === "scan") {
            reader.addEventListener("reading", event => {
              const { serialNumber, message } = event as Event & { serialNumber: string; message: { records: NativeRecord[] } };
              emit({ type: "reading", serialNumber, records: message.records.map(describe) });
            }, { signal });
            reader.addEventListener("readingerror", () => emit({ type: "readingerror" }), { signal });
            await reader.scan({ signal });
          } else if (method === "write") {
            await reader.write(args[0], { signal, overwrite: args[1] !== false });
          } else {
            await reader.makeReadOnly!({ signal });
          }
          emit({ type: "ready" });
          if (method !== "scan") update({ type: "end" });
        })().catch(error => {
          if (!signal.aborted) update({ type: "error", ...serializeError(error) });
        });
        return { stop: () => controller.abort() };
      } };
    },
  };
}
