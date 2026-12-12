import { afterEach, expect, it, vi } from "vitest";
import { installPeripheralAdapters } from "../src/bridges/peripherals/adapters";

function install(browserPlayer: new () => object) {
  vi.stubGlobal("navigator", {});
  vi.stubGlobal("HTMLMediaElement", browserPlayer);
  const start = vi.fn();
  installPeripheralAdapters({
    features: { audioOutput: true }, start,
    showPermissions: vi.fn(), registerDocument: vi.fn(),
  });
  return start;
}

afterEach(() => {
  window.dispatchEvent(new Event("pagehide"));
  vi.unstubAllGlobals();
});

it("keeps a media element's own remote picker independent of speaker selection", async () => {
  const cancelled = new DOMException("Cancelled", "NotAllowedError");
  const remote = { prompt: vi.fn().mockRejectedValue(cancelled) };
  class Player { get remote() { return remote; } }
  const start = install(Player);

  const player = new Player();
  expect(player.remote).toBe(remote);
  await expect(player.remote.prompt()).rejects.toBe(cancelled);
  expect(start).not.toHaveBeenCalled();
});

it("does not advertise remote playback when the browser only has speakers", () => {
  install(class {});
  expect("remote" in HTMLMediaElement.prototype).toBe(false);
});
