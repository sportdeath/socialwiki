import type { PeripheralSession, PeripheralsService } from "../../shared";
import { createAudioEndpoint } from "./audio";
import { restoreError } from "../errors";

// A MediaStream can bypass MediaElementAudioSourceNode. Reading its tracks
// directly would keep sending audio even when the element is muted or paused.
function checkSource(source: HTMLMediaElement["srcObject"]) {
  if (source instanceof MediaStream) {
    throw new DOMException('Live streams require the default speaker. Call setSinkId("") first.', "NotSupportedError");
  }
}

// A page can assign a stream after setSinkId resolves. Guard only this element
// while its audio is routed, leaving the original source intact on failure.
function guardSource(element: HTMLMediaElement) {
  checkSource(element.srcObject);
  const own = Object.getOwnPropertyDescriptor(element, "srcObject");
  const descriptor = own ?? Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, "srcObject");
  const set = descriptor?.set;
  if (!set) return;
  const assign = function (this: HTMLMediaElement, value: HTMLMediaElement["srcObject"]) {
    checkSource(value);
    set.call(this, value);
  };
  Object.defineProperty(element, "srcObject", { ...descriptor, set: assign });
  return () => {
    if (Object.getOwnPropertyDescriptor(element, "srcObject")?.set !== assign) return;
    if (own) Object.defineProperty(element, "srcObject", own);
    else Reflect.deleteProperty(element, "srcObject");
  };
}

export function installAudioOutput(service: Pick<PeripheralsService, "features" | "start">, devices: EventTarget) {
  const selected = new Map<string, MediaDeviceInfo>();
  if (!service.features.audioOutput) return selected;
  const cleanups = new Set<() => void>();
  const selections = new Map<string, () => void>();
  window.addEventListener("pagehide", () => { for (const stop of cleanups) stop(); }, { once: true });
  Object.defineProperty(devices, "selectAudioOutput", { value: (options: {deviceId?: string} = {}) =>
    new Promise((resolve, reject) => {
      if (navigator.userActivation?.isActive === false) throw new DOMException("Choose a speaker from a click.", "InvalidStateError");
      let chosen: string | undefined;
      const stop = (error = new DOMException("Speaker selection ended.", "AbortError")) => {
        session.stop(); cleanups.delete(stop);
        if (chosen && selections.get(chosen) === stop) { selections.delete(chosen); selected.delete(chosen); }
        reject(error);
      };
      const session = service.start({ source: [], capability: "audio-output", method: "select", args: [options.deviceId ?? ""] }, event => {
        if (event.type !== "data") {
          if (event.type === "error") reject(restoreError(event));
          stop();
          return;
        }
        const info = event.value as MediaDeviceInfo;
        const device = { ...info, toJSON: () => ({ ...info }) };
        chosen = info.deviceId;
        selections.get(chosen)?.();
        selections.set(chosen, stop);
        selected.set(info.deviceId, device);
        resolve(device);
      });
      cleanups.add(stop);
    }) });
  type State = { endpoint: ReturnType<typeof createAudioEndpoint>; source?: MediaElementAudioSourceNode;
    current: string; stop?: () => void; generation: number };
  const routes = new WeakMap<HTMLMediaElement, State>();
  const native = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, "sinkId");
  Object.defineProperty(HTMLMediaElement.prototype, "sinkId", { configurable: true, get(this: HTMLMediaElement) {
    return routes.get(this)?.current ?? native?.get?.call(this) ?? "";
  } });
  Object.defineProperty(HTMLMediaElement.prototype, "setSinkId", { configurable: true, writable: true,
    value: async function(this: HTMLMediaElement, id: string) {
      const element = this;
      if (id && !selected.has(id)) throw new DOMException("Choose this speaker first.", "NotFoundError");
      if (id) checkSource(element.srcObject);
      let state = routes.get(element);
      if (!state && id === "") return;
      if (!state) {
        state = { endpoint: createAudioEndpoint(() => routes.get(element)?.stop?.()), current: "", generation: 0 };
        routes.set(element, state);
        cleanups.add(state.endpoint.stop);
      }
      const route = state;
      const generation = ++route.generation;
      if (id === route.current) return;
      if (!id) { route.stop?.(); return; }
      await new Promise<void>((resolve, reject) => {
        let sender: AudioWorkletNode | undefined;
        let port: MessagePort | undefined;
        let session: PeripheralSession;
        let restoreSource: (() => void) | undefined;
        let ended = false;
        const stop = () => {
          if (ended) return;
          ended = true; cleanups.delete(stop); session.stop();
          restoreSource?.();
          if (route.stop === stop) {
            route.source?.disconnect();
            route.source?.connect(route.endpoint.context.destination);
            route.current = ""; route.stop = undefined;
          }
          // A failed first route has no element source to keep alive for default playback.
          if (!route.source && generation === route.generation) {
            routes.delete(element);
            cleanups.delete(route.endpoint.stop);
            route.endpoint.stop();
          }
          sender?.disconnect(); port?.close();
          reject(new DOMException("Speaker route ended.", "AbortError"));
        };
        session = service.start({ source: [], capability: "audio-output", method: "play", args: [id] }, event => {
          if (event.type !== "data") {
            if (event.type === "error") reject(restoreError(event));
            stop(); return;
          }
          port = event.value as MessagePort;
          void route.endpoint.ready.then(() => {
            if (ended || generation !== route.generation) { stop(); return; }
            sender = route.endpoint.node("send", 2);
            sender.port.postMessage(port, [port!]);
            route.stop?.();
            restoreSource = guardSource(element);
            route.source ??= route.endpoint.context.createMediaElementSource(element);
            route.stop = stop;
            route.source.disconnect(); route.source.connect(sender);
            sender.connect(route.endpoint.context.destination);
            route.current = id; resolve();
          }).catch(error => { reject(error); stop(); });
        });
        cleanups.add(stop);
      });
    } });
  return selected;
}
