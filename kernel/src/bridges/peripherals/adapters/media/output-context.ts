import type { PeripheralsService } from "../../shared";
import { eventAttribute } from "../events";
import { createSpeakerRoute } from "./output-route";

type Sink = string | { type: "none" };
const silent = Object.freeze({ type: "none" });

export function installContextOutput(service: Pick<PeripheralsService, "start">,
  cleanups: Set<() => void>, checkSpeaker: (id: string) => void) {
  if (typeof AudioContext !== "function" || typeof AudioNode !== "function" ||
      typeof AudioDestinationNode !== "function") return;
  const mixes = new WeakMap<BaseAudioContext, GainNode>();
  const connect = AudioNode.prototype.connect;

  // AudioDestinationNode has no outputs. Intercept just the last connection
  // so graphs wired before setSinkId() can move without rebuilding them.
  for (const name of ["connect", "disconnect"] as const) {
    const method = AudioNode.prototype[name];
    Object.defineProperty(AudioNode.prototype, name, { value: new Proxy(method, {
      apply(target, node, args) {
        const destination = args[0];
        const mix = destination instanceof AudioDestinationNode && mixes.get(destination.context);
        if (!mix) return Reflect.apply(target, node, args);
        args[0] = mix;
        Reflect.apply(target, node, args);
        return name === "connect" ? destination : undefined;
      },
    }) });
  }

  function normalize(id: Sink): Sink {
    if (typeof id === "string") return id;
    if (id?.type === "none") return silent;
    throw new TypeError("Expected a speaker ID or a silent sink.");
  }

  const NativeContext = AudioContext;
  globalThis.AudioContext = class AudioContext extends NativeContext {
    #mix = this.createGain();
    #localSink: "" | typeof silent = "";
    #route?: ReturnType<typeof createSpeakerRoute>;

    constructor(options?: AudioContextOptions & { sinkId?: Sink }) {
      const sinkId = normalize(options?.sinkId ?? "");
      const nativeOptions = sinkId ? { ...options, sinkId: "" } : options;
      super(nativeOptions);
      mixes.set(this, this.#mix);
      // Don't play locally while an initial speaker choice is being opened.
      this.#local(sinkId ? silent : "");
      if (typeof sinkId === "string" && sinkId) {
        void this.setSinkId(sinkId).catch(error => {
          if (error.name !== "AbortError") this.dispatchEvent(new Event("error"));
        });
      }
    }

    get sinkId() { return this.#route?.current || this.#localSink; }

    async setSinkId(sink: Sink) {
      if (this.state === "closed") throw new DOMException("Audio context closed.", "InvalidStateError");
      const id = normalize(sink);
      if (typeof id === "string") checkSpeaker(id);
      if (this.sinkId === id) { this.#route?.cancelPending(); return; }
      if (id === "" || typeof id !== "string") {
        this.#route?.stop();
        this.#local(id);
      } else {
        this.#route ??= createSpeakerRoute(service, cleanups, {
          context: this,
          connect: sender => {
            // The worklet sends the mix to the host and renders silence locally.
            Reflect.apply(connect, sender, [this.destination]);
            this.#mix.disconnect();
            this.#mix.gain.value = 1;
            this.#mix.connect(sender);
          },
          lost: () => {
            // Revocation must not send a private call to the default speakers.
            this.#local(silent);
            this.dispatchEvent(new Event("sinkchange"));
          },
        });
        await this.#route.play(id);
      }
      this.dispatchEvent(new Event("sinkchange"));
    }

    #local(id: "" | typeof silent) {
      this.#mix.disconnect();
      this.#mix.gain.value = id === "" ? 1 : 0;
      Reflect.apply(connect, this.#mix, [this.destination]);
      this.#localSink = id;
    }
  };
  if (!("onsinkchange" in AudioContext.prototype)) eventAttribute(AudioContext.prototype, "sinkchange");
}
