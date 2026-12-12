import type { PeripheralsService } from "../../shared";
import { installContextOutput } from "./output-context";
import { createSpeakerRoute } from "./output-route";
import { restoreError } from "../errors";
import { routeStreams } from "./output-stream";

export function installAudioOutput(service: Pick<PeripheralsService, "features" | "start">, devices: EventTarget) {
  if (!service.features.audioOutput) return () => [];
  const selected = new Map<string, { device: MediaDeviceInfo; stop(): void }>();
  const cleanups = new Set<() => void>();
  window.addEventListener("pagehide", () => {
    selected.clear();
    for (const stop of cleanups) stop();
  }, { once: true });
  Object.defineProperty(devices, "selectAudioOutput", { value: (options: {deviceId?: string} = {}) =>
    new Promise((resolve, reject) => {
      if (navigator.userActivation?.isActive === false) throw new DOMException("Choose a speaker from a click.", "InvalidStateError");
      let chosen: string | undefined;
      const stop = (error: Error = new DOMException("Speaker selection ended.", "AbortError")) => {
        session.stop(); cleanups.delete(stop);
        if (chosen && selected.get(chosen)?.stop === stop) {
          selected.delete(chosen);
          devices.dispatchEvent(new Event("devicechange"));
        }
        reject(error);
      };
      const session = service.start({ source: [], capability: "audio-output", method: "select", args: [options.deviceId ?? ""] }, event => {
        if (event.type !== "data") {
          stop(event.type === "error" ? restoreError(event) : undefined);
          return;
        }
        const info = event.value as MediaDeviceInfo;
        const device = Object.freeze({ ...info, toJSON: () => ({ ...info }) });
        chosen = info.deviceId;
        const previous = selected.get(chosen);
        selected.set(chosen, { device, stop });
        previous?.stop();
        resolve(device);
        if (!previous) devices.dispatchEvent(new Event("devicechange"));
      });
      cleanups.add(stop);
    }) });
  function checkSpeaker(id: string) {
    if (id && !selected.has(id)) throw new DOMException("Choose this speaker first.", "NotFoundError");
  }
  installContextOutput(service, cleanups, checkSpeaker);
  const routes = new WeakMap<HTMLMediaElement, ReturnType<typeof elementRoute>>();
  function elementRoute(element: HTMLMediaElement) {
    let source: MediaElementAudioSourceNode | undefined;
    let streams: ReturnType<typeof routeStreams> | undefined;
    const route = createSpeakerRoute(service, cleanups, {
      connect(sender, context) {
        source ??= context.createMediaElementSource(element);
        try {
          streams ??= routeStreams(element, context);
        } catch (error) {
          // Creating a media element source takes over its default playback.
          source.connect(context.destination);
          throw error;
        }
        for (const input of [source, streams.gain]) {
          input.disconnect();
          input.connect(sender);
        }
        sender.connect(context.destination);
        return streams.ready;
      },
      lost: () => restore(false),
    });

    function restore(useDefault: boolean) {
      // Losing a grant must never move a playing call to another speaker.
      streams?.restore(useDefault);
      streams = undefined;
      source?.disconnect();
      source?.connect(route.context.destination);
    }

    return {
      get current() { return route.current; },
      async set(id: string) {
        if (id === route.current) { route.cancelPending(); return; }
        if (!id) { route.stop(); restore(true); return; }
        try {
          await route.play(id);
        } finally {
          // A failed first route has no element source to keep alive.
          if (!source && route.idle) { route.dispose(); routes.delete(element); }
        }
      },
    };
  }

  const native = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, "sinkId");
  Object.defineProperty(HTMLMediaElement.prototype, "sinkId", { configurable: true, get(this: HTMLMediaElement) {
    return routes.get(this)?.current ?? native?.get?.call(this) ?? "";
  } });
  Object.defineProperty(HTMLMediaElement.prototype, "setSinkId", { configurable: true, writable: true,
    value: async function(this: HTMLMediaElement, id: string) {
      checkSpeaker(id);
      let route = routes.get(this);
      if (!route) {
        if (!id) return;
        route = elementRoute(this);
        routes.set(this, route);
      }
      await route.set(id);
    } });
  return () => Array.from(selected.values(), choice => choice.device);
}
