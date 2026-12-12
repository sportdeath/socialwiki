import type { HostAdapter } from "../../shared";
import { permissionKey } from "../../permissions";
import { createAudioEndpoint } from "./audio";
import { serializeError } from "../errors";

type OutputDevices = MediaDevices & { selectAudioOutput?(options?: { deviceId?: string }): Promise<MediaDeviceInfo> };

async function chooseOutput(native: OutputDevices, signal: AbortSignal, previous?: string) {
  if (native.selectAudioOutput) return native.selectAudioOutput(previous ? { deviceId: previous } : {});
  const outputs = (await native.enumerateDevices()).filter(device => device.kind === "audiooutput");
  signal.throwIfAborted();
  if (!outputs.length) throw new DOMException("The browser has no available speakers.", "NotFoundError");
  const dialog = document.createElement("dialog");
  dialog.setAttribute("aria-label", "Choose an audio output");
  dialog.innerHTML = '<form method="dialog"><p><label>Audio output <select autofocus></select></label></p><button value="cancel">Cancel</button> <button value="use">Use speaker</button></form>';
  const select = dialog.querySelector("select")!;
  outputs.forEach((device, i) => select.add(new Option(device.label || "Speaker " + (i + 1), String(i), false, device.deviceId === previous)));
  document.body.append(dialog);
  try {
    await new Promise<void>((resolve, reject) => {
      dialog.onclose = () => resolve();
      signal.addEventListener("abort", () => { dialog.close(); reject(signal.reason); }, { once: true });
      dialog.showModal();
    });
    signal.throwIfAborted();
    if (dialog.returnValue !== "use") throw new DOMException("Speaker selection cancelled.", "NotAllowedError");
    return outputs[select.selectedIndex];
  } finally { dialog.remove(); }
}

export function createOutputAdapter(native: OutputDevices | undefined = navigator.mediaDevices): HostAdapter {
  const supported = !!native && (typeof native.selectAudioOutput === "function" || !!native.enumerateDevices)
    && typeof HTMLMediaElement.prototype.setSinkId === "function" && typeof AudioWorkletNode === "function";
  const choices = new Map<string, { scope: string; deviceId: string; uses: number }>();
  return {
    features: { audioOutput: supported },
    prepare(method, args, context) {
      const [id, sampleRate = 48000] = args;
      if (!supported || !native || !context || typeof id !== "string" ||
          !["select", "play"].includes(method) || args.length > (method === "play" ? 2 : 1)) {
        throw new TypeError("Unknown speaker operation.");
      }
      if (typeof sampleRate !== "number" || !Number.isFinite(sampleRate) || sampleRate <= 0) {
        throw new TypeError("Invalid speaker sample rate.");
      }
      const scope = permissionKey({ source: context.source, capability: "speaker-selection" });
      const previous = choices.get(id);
      const deviceId = previous?.scope === scope ? previous.deviceId : undefined;
      if (method === "play" && deviceId === undefined) throw new DOMException("Choose this speaker first.", "NotAllowedError");
      return { permissions: [{ capability: "speaker-selection", label: "audio output",
        needsActivation: method === "select", reuseActive: method === "play" }], start(update) {
        const controller = new AbortController();
        const { signal } = controller;
        let audio: ReturnType<typeof createAudioEndpoint> | undefined;
        let player: HTMLAudioElement | undefined;
        let wire: MessagePort | undefined;
        const fail = (error: unknown) => { if (!signal.aborted) update({ type: "error", ...serializeError(error) }); };
        void (async () => {
          if (method === "select") {
            const device = await chooseOutput(native, signal, deviceId);
            if (signal.aborted) return;
            // Repeated selections in one scope share an ID until the last selection ends.
            const [token, choice] = [...choices].find(([, value]) => value.scope === scope && value.deviceId === device.deviceId)
              ?? [crypto.randomUUID(), { scope, deviceId: device.deviceId, uses: 0 }];
            choice.uses++;
            choices.set(token, choice);
            signal.addEventListener("abort", () => {
              if (--choice.uses === 0) choices.delete(token);
            }, { once: true });
            update({ type: "data", value: { kind: "audiooutput", label: device.label, deviceId: token, groupId: "" } });
            return;
          }
          audio = createAudioEndpoint(fail, { sampleRate });
          player = new Audio();
          await player.setSinkId(deviceId!);
          await audio.ready;
          if (signal.aborted) return;
          const receiver = audio.node("receive", 2);
          const destination = audio.context.createMediaStreamDestination();
          receiver.connect(destination);
          player.srcObject = destination.stream;
          await player.play();
          if (signal.aborted) return;
          const { port1, port2 } = new MessageChannel();
          wire = port1;
          receiver.port.postMessage(port1, [port1]);
          update({ type: "data", value: port2, transferables: [port2] });
        })().catch(fail);
        return { stop() {
          controller.abort(); wire?.close(); audio?.stop();
          if (player) { player.pause(); player.srcObject = null; }
        } };
      } };
    },
  };
}
