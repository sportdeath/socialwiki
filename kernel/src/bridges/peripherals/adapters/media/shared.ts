export type MediaKind = "audio" | "video";
export const mediaKinds: MediaKind[] = ["audio", "video"];
export type TrackInfo = {
  kind: MediaKind;
  muted?: boolean;
  label: string;
  settings: MediaTrackSettings;
  constraints: MediaTrackConstraints;
  capabilities: MediaTrackCapabilities;
};
export type MediaCommand = { type: "stopTrack"; kind: MediaKind }
  | { type: "applyConstraints"; kind: MediaKind; constraints: MediaTrackConstraints };
export type MediaEvent = { type: "trackEnded"; kind: MediaKind }
  | { type: "captureTracks"; kinds: MediaKind[] }
  | { type: "trackState"; track: TrackInfo }
  | { type: "audio"; port: MessagePort; channels: number; track: TrackInfo }
  | { type: "video"; port: MessagePort; track: TrackInfo };

/** Only audio/video select devices. Native capture validates constraint dictionaries. */
export function normalizeConstraints(value: MediaStreamConstraints = {}): MediaStreamConstraints {
  if (!value || typeof value !== "object") throw new TypeError("Media constraints must be an object.");
  const result: MediaStreamConstraints = {};
  for (const kind of mediaKinds) {
    const option = value[kind];
    result[kind] = option && typeof option === "object" ? structuredClone(option) : Boolean(option);
  }
  if (!result.audio && !result.video) throw new TypeError("Request audio, video, or both.");
  return result;
}
export function displayConstraints(input: DisplayMediaStreamOptions = {}): DisplayMediaStreamOptions {
  if (!input || typeof input !== "object" || input.video === false) throw new TypeError("Screen capture requires video.");
  return { ...structuredClone(input), video: input.video ?? true };
}
export function trackInfo(track: MediaStreamTrack): TrackInfo {
  // Capture handles can be restricted to the host origin. The browser does
  // not expose their audience, so keep them and their change events local.
  return { kind: track.kind as MediaKind, muted: track.muted, label: track.label, settings: track.getSettings(),
    constraints: track.getConstraints(), capabilities: track.getCapabilities?.() ?? {} };
}
