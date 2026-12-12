import { permissionKey } from "../../permissions";
import type { HostAdapter } from "../../shared";
import { serializeError } from "../errors";
import { describeDevice, transferResult } from "./describe";
import { createBluetoothHost } from "./bluetooth-host";
import { prepareScan } from "./advertisements-host";
import { deviceMethods, listMethod, pickMethod, type DeviceCommand, type DeviceUpdate, type HardwareKind } from "./shared";

type Device = EventTarget;
type NativeManager = EventTarget & Record<string, (options?: unknown) => Promise<Device | Device[]>>;
type Lease = { owner: object; opening: Promise<unknown>; abort: AbortController; pipes: Promise<void>[]; closing?: Promise<void> };
const labels = { serial: "serial ports", usb: "USB devices", hid: "HID devices", bluetooth: "Bluetooth devices" };

export function createHardwareAdapter(kind: HardwareKind,
  native: NativeManager | undefined = Reflect.get(navigator, kind)): HostAdapter {
  const list = listMethod(kind), pick = pickMethod(kind);
  const selected = new Map<string, Map<Device, string>>();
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
        return prepareScan(native, args[0], device => selected.get(key)?.get(device));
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
      let choices = selected.get(key) ?? new Map<Device, string>();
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
          function close(device: Device, lease: Lease) {
            if (!lease.closing) lease.closing = (async () => {
              lease.abort.abort();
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
                for (const [device, id] of choices) bluetooth?.forget(device, id);
                choices.clear();
              });
            }
            choices = selected.get(key) ?? choices;
            let id = choices.get(device);
            if (!id) { id = crypto.randomUUID(); choices.set(device, id); }
            devices.set(id, device);
            if (bluetooth && method === pick) bluetooth.grant(id, args[0]);
            if (kind === "hid") {
              device.addEventListener("inputreport", event => {
                if (leases.get(device)?.owner !== owner) return;
                const report = event as Event & { reportId: number; data: DataView };
                emit({ type: "inputreport", id, reportId: report.reportId, data: report.data });
              }, { signal: listeners.signal });
            }
            // forget() belongs to the wiki scope. All other device methods need native support.
            const methods = deviceMethods[kind].filter(method =>
              method === "forget" || (kind !== "bluetooth" && typeof Reflect.get(device, method) === "function"));
            const canWatch = !!bluetooth && typeof Reflect.get(device, "watchAdvertisements") === "function";
            return { id, methods, state: describeDevice(kind, device), canWatch };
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
                const id = choices.get(device);
                if (id && devices.has(id)) emit({ type, device: { id, state: describeDevice(kind, device) } });
              }, { signal: listeners.signal });
            }
          })().catch(error => { if (!stopped) update({ type: "error", ...serializeError(error) }); });

          async function execute({ id, seq, method, args }: DeviceCommand) {
            const device = devices.get(id);
            if (!device || choices.get(device) !== id) throw new DOMException("Select this device first.", "NotAllowedError");
            const current = leases.get(device);
            const reply = (value?: unknown) => emit({ type: "result", seq, value, state: describeDevice(kind, device) });
            if (method === "forget") {
              bluetooth?.forget(device, id);
              if (current?.owner === owner) await close(device, current);
              choices.delete(device);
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
                await current.opening; reply(); return;
              }
              const opening = Promise.resolve(Reflect.get(device, "open").apply(device, args));
              const lease: Lease = { owner, opening, abort: new AbortController(), pipes: [] };
              leases.set(device, lease);
              try {
                await opening;
                if (stopped || lease.closing) throw new DOMException("Device access ended.", "AbortError");
                if (kind === "serial") {
                  const source = Reflect.get(device, "readable") as ReadableStream<Uint8Array>;
                  const sink = Reflect.get(device, "writable") as WritableStream<Uint8Array>;
                  const input = new TransformStream<Uint8Array, Uint8Array>();
                  const output = new TransformStream<Uint8Array, Uint8Array>();
                  // Native streams stay under host cancellation even after their peers transfer.
                  lease.pipes = [source.pipeTo(input.writable, { signal: lease.abort.signal }).catch(() => {}),
                    output.readable.pipeTo(sink, { signal: lease.abort.signal }).catch(() => {})];
                  emit({ type: "result", seq, state: describeDevice(kind, device), readable: input.readable,
                    writable: output.writable }, [input.readable, output.writable]);
                } else reply();
              } catch (error) {
                await close(device, lease).catch(() => {});
                throw error;
              }
              return;
            }
            if (!current || current.owner !== owner) throw new DOMException("Open the device first.", "InvalidStateError");
            await current.opening;
            if (stopped || current.closing) throw new DOMException("Device access ended.", "AbortError");
            if (method === "close") { await close(device, current); reply(); return; }
            const value = await Reflect.get(device, method).apply(device, args);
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
