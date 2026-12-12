import { afterEach, expect, it, vi } from "vitest";
import { installContextOutput } from "../src/bridges/peripherals/adapters/media/output-context";
import type { PeripheralSink } from "../src/bridges/peripherals/shared";

afterEach(() => vi.unstubAllGlobals());

function setup() {
  class Node {
    constructor(readonly context: Context) {}
    output?: Node;
    connect(node: Node) { this.output = node; return node; }
    disconnect(node?: Node) {
      if (node && node !== this.output) throw new Error("Wrong connection");
      this.output = undefined;
    }
  }
  class Destination extends Node {}
  class Sender extends Node { port = { postMessage: vi.fn() }; }
  class Context extends EventTarget {
    destination = new Destination(this);
    sampleRate = 44100;
    state = "suspended";
    audioWorklet = { addModule: async () => {} };
    createGain() { return Object.assign(new Node(this), { gain: { value: 1 } }); }
    close() { this.state = "closed"; this.dispatchEvent(new Event("statechange")); }
  }
  vi.stubGlobal("AudioNode", Node);
  vi.stubGlobal("AudioDestinationNode", Destination);
  vi.stubGlobal("AudioWorkletNode", Sender);
  vi.stubGlobal("AudioContext", Context);
  const requests: { args: unknown[]; update: PeripheralSink; stop: () => void }[] = [];
  const cleanups = new Set<() => void>();
  installContextOutput({
    start({ args }, update) {
      const stop = vi.fn();
      requests.push({ args, update, stop });
      return { stop };
    },
  }, cleanups, id => {
    if (id === "unknown") throw new DOMException("Unknown speaker", "NotFoundError");
  });
  const ready = (index: number) => requests[index].update({ type: "data", value: { close() {} } });
  const fail = (index: number) => requests[index].update({ type: "error", name: "NotAllowedError", message: "Revoked" });
  return { requests, ready, fail, cleanups, Sender };
}

it("moves existing and new connections together and restores default output explicitly", async () => {
  const { requests, ready, fail, Sender } = setup();
  const context = new AudioContext();
  const changes: unknown[] = [];
  context.onsinkchange = () => changes.push(context.sinkId);
  const source = context.createGain();
  expect(source.connect(context.destination)).toBe(context.destination);
  const mix = source.output;
  expect(mix.output).toBe(context.destination);
  const first = context.setSinkId("desk");
  expect(requests[0].args).toEqual(["desk", 44100]);
  ready(0);
  await first;
  expect(context.state).toBe("suspended");
  expect(mix.output).toBeInstanceOf(Sender);
  const other = context.createGain();
  other.connect(context.destination);
  expect(other.output).toBe(mix);
  other.disconnect(context.destination);
  expect(other.output).toBeUndefined();

  await context.setSinkId("desk");
  await expect(context.setSinkId("unknown")).rejects.toMatchObject({ name: "NotFoundError" });
  const replacement = context.setSinkId("headphones");
  fail(1);
  await expect(replacement).rejects.toMatchObject({ name: "NotAllowedError" });
  expect(context.sinkId).toBe("desk");
  expect(requests[0].stop).not.toHaveBeenCalled();

  fail(0);
  expect(mix.gain.value).toBe(0);
  await context.setSinkId({ type: "none" });
  await context.setSinkId("");
  expect(mix.gain.value).toBe(1);
  expect(mix.output).toBe(context.destination);
  expect(changes).toEqual(["desk", { type: "none" }, ""]);
});

it("cancels a pending switch when the app reselects the active output", async () => {
  const { requests, ready } = setup();
  const context = new AudioContext();
  const first = context.setSinkId("desk");
  ready(0);
  await first;
  const pending = context.setSinkId("headphones");
  ready(1);
  await context.setSinkId("desk");
  await expect(pending).rejects.toMatchObject({ name: "AbortError" });
  expect(requests[1].stop).toHaveBeenCalledOnce();
  expect(requests[0].stop).not.toHaveBeenCalled();
  expect(context.sinkId).toBe("desk");
  await context.close();
});

it("starts silently and stops both the active and pending speaker on close", async () => {
  const { requests, ready, cleanups } = setup();
  const context = new AudioContext({ sinkId: "desk" });
  const source = context.createGain();
  source.connect(context.destination);
  expect(source.output.gain.value).toBe(0);
  const changed = new Promise(resolve => context.addEventListener("sinkchange", resolve));
  ready(0);
  await changed;
  expect(context.sinkId).toBe("desk");
  const pending = context.setSinkId("headphones");
  ready(1);
  await context.close();
  await expect(pending).rejects.toMatchObject({ name: "AbortError" });
  await expect(context.setSinkId("")).rejects.toMatchObject({ name: "InvalidStateError" });
  for (const request of requests) expect(request.stop).toHaveBeenCalledOnce();
  expect(cleanups.size).toBe(0);
});
