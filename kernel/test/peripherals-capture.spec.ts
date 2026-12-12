import { afterEach, expect, it, vi } from "vitest";
import { createMediaAdapter } from "../src/bridges/peripherals/adapters/media/host";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it("refreshes shared window dimensions on resize without sharing host-only capture handles", async () => {
  const video = document.createElement("video");
  video.requestVideoFrameCallback = vi.fn();
  vi.spyOn(document, "createElement").mockReturnValueOnce(video);
  vi.stubGlobal("createImageBitmap", vi.fn());
  let width = 640;
  const track = Object.assign(new EventTarget(), {
    kind: "video", label: "Shared window", stop: vi.fn(),
    getSettings: vi.fn(() => ({ width, height: 480 })),
    getConstraints: () => ({}),
    getCaptureHandle: vi.fn(() => ({ handle: "host only" })),
  });
  const stream = { getVideoTracks: () => [track], getAudioTracks: () => [], getTracks: () => [track] };
  const adapter = createMediaAdapter({ getDisplayMedia: async () => stream } as unknown as MediaDevices);
  const update = vi.fn();
  const session = adapter.prepare("getDisplayMedia", [{}]).start(update);
  try {
    await vi.waitFor(() => expect(video.isConnected).toBe(true));
    update.mockClear();
    track.dispatchEvent(new Event("capturehandlechange"));
    expect(update).not.toHaveBeenCalled();
    width = 960;
    video.dispatchEvent(new Event("resize"));
    expect(update).toHaveBeenCalledWith({ type: "data", value: {
      type: "trackState", track: expect.objectContaining({ settings: { width, height: 480 } }),
    } });
    expect(track.getCaptureHandle).not.toHaveBeenCalled();
  } finally { session.stop(); }
  track.getSettings.mockClear();
  video.dispatchEvent(new Event("resize"));
  expect(track.getSettings).not.toHaveBeenCalled();
});
