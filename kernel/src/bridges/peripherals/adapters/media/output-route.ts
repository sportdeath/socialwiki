import type { PeripheralsService } from "../../shared";
import { restoreError } from "../errors";
import { createAudioEndpoint } from "./audio";

type Output = {
  context?: AudioContext;
  connect(sender: AudioWorkletNode, context: AudioContext): void | Promise<void>;
  lost(): void;
};

/** Keep the current speaker playing until its replacement is ready. */
export function createSpeakerRoute(service: Pick<PeripheralsService, "start">,
  cleanups: Set<() => void>, output: Output) {
  let active: { id: string; cancel(error?: unknown): void } | undefined;
  let pending: ((error?: unknown) => void) | undefined;
  const endpoint = createAudioEndpoint(stop, { context: output.context });
  output.context?.addEventListener("statechange", () => {
    if (endpoint.context.state === "closed") dispose();
  });

  function stop(error?: unknown) {
    pending?.(error);
    active?.cancel(error);
  }

  function dispose() {
    stop(new DOMException("Speaker route ended.", "AbortError"));
    cleanups.delete(dispose);
    endpoint.stop();
  }

  function play(id: string) {
    pending?.();
    cleanups.add(dispose);
    return new Promise<void>((resolve, reject) => {
      let sender: AudioWorkletNode | undefined;
      let port: MessagePort | undefined;
      const cancel = (error?: unknown) => {
        const playing = active?.cancel === cancel;
        if (!playing && pending !== cancel) return;
        if (playing) active = undefined;
        else pending = undefined;
        // Only media elements need their private context after a route ends.
        if (output.context && !active && !pending) cleanups.delete(dispose);
        session.stop();
        if (sender) {
          sender.onprocessorerror = null;
          sender.port.postMessage(null);
          sender.disconnect();
        }
        port?.close();
        if (playing && error && endpoint.context.state !== "closed") output.lost();
        reject(error ?? new DOMException("Speaker route ended.", "AbortError"));
      };
      const session = service.start({
        source: [], capability: "audio-output", method: "play", args: [id, endpoint.context.sampleRate],
      }, event => {
        if (event.type !== "data") {
          cancel(event.type === "error" ? restoreError(event) : new DOMException("Speaker closed.", "AbortError"));
          return;
        }
        port = event.value as MessagePort;
        void endpoint.ready.then(async () => {
          if (pending !== cancel) return;
          sender = endpoint.node("send", 2);
          sender.port.postMessage(port, [port!]);
          const connected = output.connect(sender, endpoint.context);
          active?.cancel();
          pending = undefined;
          active = { id, cancel };
          await connected;
          resolve();
        }).catch(cancel);
      });
      pending = cancel;
    });
  }

  return {
    context: endpoint.context, play, stop, dispose,
    cancelPending: () => pending?.(),
    get current() { return active?.id ?? ""; },
    get idle() { return !pending && !active; },
  };
}
