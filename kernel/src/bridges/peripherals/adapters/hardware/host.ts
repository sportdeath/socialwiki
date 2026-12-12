import { permissionKey } from "../../permissions";
import type { HostAdapter } from "../../shared";
import { serializeError } from "../errors";
import { describeDevice, transferResult } from "./describe";
import { createBluetoothHost } from "./bluetooth-host";
import { prepareScan } from "./advertisements-host";
import { deviceMethods, listMethod, pickMethod, type DeviceCommand, type DeviceUpdate, type HardwareKind } from "./shared";

type Device = EventTarget;
type NativeManager = EventTarget & Record<string, (options?: unknown) => Promise<Device | Device[]>>;
type Selection = { id: string; forgotten: AbortController };
type Lease = {
  id: string;
  owner: object;
  opening: Promise<unknown>;
  controller: AbortController;
  pipes: Promise<void>[];
  closing?: Promise<void>;
};
const labels = { serial: "serial ports", usb: "USB devices", hid: "HID devices", bluetooth: "Bluetooth devices" };

// Transfer only the peers. The host needs to cancel both native streams on revocation.
function serialStreams(device: Device, lease: Lease) {
  const { signal } = lease.controller;
  const source = Reflect.get(device, "readable") as ReadableStream<Uint8Array>;
  const sink = Reflect.get(device, "writable") as WritableStream<Uint8Array>;
  const input = new TransformStream<Uint8Array, Uint8Array>({
    // pipeTo waits for an in-flight write before aborting. Unblock it
    // even when the page never reads from the transferred stream.
    start(controller) {
      signal.addEventListener("abort", () => controller.error(signal.reason), { once: true });
    },
  });
  const output = new TransformStream<Uint8Array, Uint8Array>();
  lease.pipes = [
    source.pipeTo(input.writable, { signal }).catch(() => {}),
    output.readable.pipeTo(sink, { signal }).catch(() => {}),
  ];
  return { readable: input.readable, writable: output.writable };
}

export function createHardwareAdapter(kind: HardwareKind,
  native: NativeManager | undefined = Reflect.get(navigator, kind)): HostAdapter {
  const list = listMethod(kind), pick = pickMethod(kind);
  const selected = new Map<string, Map<Device, Selection>>();
  const leases = new WeakMap<Device, Lease>();
  const bluetooth = kind === "bluetooth" ? createBluetoothHost() : undefined;
  return {
    features: { [kind]: typeof native?.[pick] === "function", ...(bluetooth && {
      bluetoothScan: typeof native?.requestLEScan === "function",
      bluetoothList: typeof native?.getDevices === "function",
      bluetoothAvailability: typeof native?.getAvailability === "function",
    }) },
    prepare(method, args, context) {
      if (bluetooth && context && method === "requestLEScan" && typeof native?.requestLEScan === "function" && args.length === 1) {
        const key = permissionKey({ source: context.source, capability: kind });
        return prepareScan(native, args[0], device => selected.get(key)?.get(device)?.id);
      }
      if (bluetooth && method === "getAvailability" && typeof native?.getAvailability === "function" && !args.length) {
        return { permissions: [], start(update) {
          void native.getAvailability().then(available => {
            update({ type: "data", value: !!available });
            update({ type: "end" });
          }).catch(error => update({ type: "error", ...serializeError(error) }));
          return { stop() {} };
        } };
      }
      if (!native || !context || (method !== pick && method !== list) || args.length !== (method === pick ? 1 : 0)) {
        throw new TypeError("Unknown hardware request.");
      }
      const scope = { source: context.source, capability: kind };
      const { permissions } = context;
      const key = permissionKey(scope);
      let choices = selected.get(key) ?? new Map<Device, Selection>();
      // Browsers grant access to the host origin. Each wiki scope must choose its own devices.
      const visible = method === pick || (choices.size > 0 && permissions.state(scope) === "granted");
      return {
        permissions: visible ? [{ capability: kind, label: labels[kind], needsActivation: method === pick, reuseActive: method === list }] : [],
        start(update) {
          const owner = {};
          const devices = new Map<string, Device>();
          const listeners = new AbortController();
          let stopped = false;
          const emit = (value: DeviceUpdate, transferables?: Transferable[]) => {
            if (!stopped) update({ type: "data", value, transferables });
          };
          function describe(device: Device) {
            const lease = leases.get(device);
            return describeDevice(kind, device, lease?.owner === owner && !lease.closing);
          }
          function close(device: Device, lease: Lease) {
            if (!lease.closing) lease.closing = (async () => {
              lease.controller.abort();
              try {
                await lease.opening;
                await Promise.all(lease.pipes);
                await Reflect.get(device, "close").call(device);
              } finally {
                if (leases.get(device) === lease) leases.delete(device);
              }
            })();
            return lease.closing;
          }
          function observe(device: Device) {
            if (method === pick && !selected.has(key)) {
              selected.set(key, choices);
              // Drop selections (including service UUIDs) with the last grant.
              // A later chooser approval must not restore revoked devices.
              const unsubscribe = permissions.subscribe(() => {
                if (permissions.state(scope) === "granted") return;
                unsubscribe();
                selected.delete(key);
                for (const [device, { id }] of choices) bluetooth?.forget(device, id);
                choices.clear();
              });
            }
            choices = selected.get(key) ?? choices;
            let choice = choices.get(device);
            if (!choice) {
              choice = { id: crypto.randomUUID(), forgotten: new AbortController() };
              choices.set(device, choice);
            }
            const { id, forgotten } = choice;
            devices.set(id, device);
            // Several frames can hold the same scope's selection.
            forgotten.signal.addEventListener("abort", () => {
              if (devices.delete(id)) emit({ type: "forgotten", id });
            }, { signal: listeners.signal });
            if (bluetooth && method === pick) bluetooth.grant(id, args[0]);
            // forget() belongs to the wiki scope. All other device methods need native support.
            const methods = deviceMethods[kind].filter(method =>
              method === "forget" || (kind !== "bluetooth" && typeof Reflect.get(device, method) === "function"));
            const canWatch = !!bluetooth && typeof Reflect.get(device, "watchAdvertisements") === "function";
            return { id, methods, state: describe(device), canWatch };
          }
          void (async () => {
            const result = !visible ? [] : await native[method](...args);
            if (stopped) return;
            const found = Array.isArray(result) ? result : [result];
            // Intersect browser enumeration with this scope's explicit selections.
            const items = (method === pick ? found : found.filter(device => choices.has(device))).map(observe);
            emit({ type: "devices", devices: items });
            if (!items.length) { update({ type: "end" }); return; }
            if (bluetooth) return;
            for (const type of ["connect", "disconnect"] as const) {
              native.addEventListener(type, event => {
                const device: Device = Reflect.get(event, "device") ?? Reflect.get(event, "port") ?? event.target;
                const id = choices.get(device)?.id;
                if (!id || !devices.has(id)) return;
                const lease = leases.get(device);
                if (type === "disconnect" && lease?.owner === owner) void close(device, lease).catch(() => {});
                emit({ type, device: { id, state: describe(device) } });
              }, { signal: listeners.signal });
            }
          })().catch(error => { if (!stopped) update({ type: "error", ...serializeError(error) }); });

          async function execute({ id, seq, method, args }: DeviceCommand) {
            const device = devices.get(id);
            const choice = device && choices.get(device);
            if (!device || !choice || choice.id !== id) throw new DOMException("Select this device first.", "NotAllowedError");
            const current = leases.get(device);
            const reply = (value?: unknown) => emit({ type: "result", seq, value, state: describe(device) });
            if (method === "forget") {
              choices.delete(device);
              devices.delete(id);
              bluetooth?.forget(device, id);
              const closing = current?.id === id ? close(device, current) : undefined;
              choice.forgotten.abort();
              await closing?.catch(() => {});
              reply();
              return;
            }
            if (bluetooth) {
              reply(await bluetooth.execute(device, owner, emit, { id, seq, method, args }));
              return;
            }
            if (method === "open") {
              if (current) {
                if (current.owner !== owner || kind === "serial" || current.closing) throw new DOMException("Device is in use.", "InvalidStateError");
                await current.opening;
                current.controller.signal.throwIfAborted();
                reply();
                return;
              }
              const opening = Promise.resolve(Reflect.get(device, "open").apply(device, args));
              const lease: Lease = { id, owner, opening, controller: new AbortController(), pipes: [] };
              leases.set(device, lease);
              try {
                await opening;
                const { signal } = lease.controller;
                signal.throwIfAborted();
                if (kind === "hid") {
                  device.addEventListener("inputreport", event => {
                    const report = event as Event & { reportId: number; data: DataView };
                    emit({ type: "inputreport", id, reportId: report.reportId, data: report.data });
                  }, { signal });
                }
                if (kind === "serial") {
                  const { readable, writable } = serialStreams(device, lease);
                  emit({ type: "result", seq, state: describe(device), readable, writable }, [readable, writable]);
                } else reply();
              } catch (error) {
                await close(device, lease).catch(() => {});
                throw error;
              }
              return;
            }
            if (!current || current.owner !== owner) throw new DOMException("Open the device first.", "InvalidStateError");
            await current.opening;
            current.controller.signal.throwIfAborted();
            if (method === "close") { await close(device, current); reply(); return; }
            const value = await Reflect.get(device, method).apply(device, args);
            current.controller.signal.throwIfAborted();
            reply(kind === "usb" ? transferResult(value) : value);
          }
          return {
            async send(message) {
              const command = message as DeviceCommand;
              if (stopped || !command || !Number.isSafeInteger(command.seq) || !Array.isArray(command.args)
                  || !deviceMethods[kind].includes(command.method)) throw new TypeError("Invalid device operation.");
              void execute(command).catch(error => emit({ type: "result", seq: command.seq, error: serializeError(error) }));
            },
            stop() {
              stopped = true;
              listeners.abort();
              for (const device of devices.values()) {
                bluetooth?.release(device, owner);
                const lease = leases.get(device);
                if (lease?.owner === owner) void close(device, lease).catch(() => {});
              }
            },
          };
        },
      };
    },
  };
}
