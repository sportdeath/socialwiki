// Chromium plays srcObject outside MediaElementAudioSourceNode. Give the
// element its original video and a silent track for local playback. Only
// the selected speaker receives the original audio, following the controls.
function present(input: MediaStream, element: HTMLMediaElement, context: AudioContext, gain: GainNode) {
  const controller = new AbortController();
  const { signal } = controller;
  const preview = new MediaStream();
  const silent = context.createMediaStreamDestination().stream.getAudioTracks()[0];
  silent.enabled = false;
  let source: MediaStreamAudioSourceNode | undefined;
  let track: MediaStreamTrack | undefined;

  function update(event?: Event) {
    // Explicit addTrack/removeTrack calls don't fire track events. Recheck
    // on timeupdate too, including when a call replaces its microphone.
    const video = input.getVideoTracks();
    const current = preview.getVideoTracks();
    for (const next of video) if (!current.includes(next)) preview.addTrack(next);
    for (const old of current) if (!video.includes(old)) preview.removeTrack(old);

    const audio = input.getAudioTracks().find(candidate => candidate.readyState !== "ended");
    if (audio !== track) {
      source?.disconnect();
      track = audio;
      if (track) {
        preview.addTrack(silent);
        source = context.createMediaStreamSource(new MediaStream([track]));
        source.connect(gain);
      } else preview.removeTrack(silent);
    }
    // The initial setup must not inherit the previous source's playing state.
    const audible = event && !element.paused && !element.muted && !element.ended &&
      element.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA;
    gain.gain.value = audible ? element.volume : 0;
  }

  update();
  for (const event of ["playing", "pause", "volumechange", "ended", "timeupdate"]) {
    element.addEventListener(event, update, { signal });
  }
  for (const event of ["addtrack", "removetrack", "active", "inactive"]) {
    input.addEventListener(event, update, { signal });
  }
  return { input, preview, stop() {
    controller.abort();
    gain.gain.value = 0;
    source?.disconnect();
    silent.stop();
  } };
}

export function routeStreams(element: HTMLMediaElement, context: AudioContext) {
  const own = Object.getOwnPropertyDescriptor(element, "srcObject");
  const descriptor = own ?? Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, "srcObject");
  if (!descriptor?.get || !descriptor.set) throw new DOMException("Missing stream playback.", "NotSupportedError");
  const { get, set } = descriptor;
  const gain = context.createGain();
  let playback: ReturnType<typeof present> | undefined;

  function assign(value: HTMLMediaElement["srcObject"]) {
    playback?.stop();
    playback = value instanceof MediaStream ? present(value, element, context, gain) : undefined;
    set.call(element, playback?.preview ?? value);
  }

  const original = element.srcObject;
  const playing = !element.paused;
  // Keep the original stream visible to the app. Only this element changes,
  // and only until the route ends.
  Object.defineProperty(element, "srcObject", {
    ...descriptor, get: () => playback?.input ?? get.call(element), set: assign,
  });
  function restore(allowPlayback = true) {
    const resume = allowPlayback && !element.paused;
    gain.disconnect();
    playback?.stop();
    if (Object.getOwnPropertyDescriptor(element, "srcObject")?.set !== assign) return;
    if (own) Object.defineProperty(element, "srcObject", own);
    else Reflect.deleteProperty(element, "srcObject");
    if (playback) set.call(element, playback.input);
    if (!resume) element.pause();
    else if (playback) void element.play().catch(() => {});
  }
  try {
    if (original instanceof MediaStream) assign(original);
    const ready = playback && playing ? element.play() : Promise.resolve();
    return { gain, ready, restore };
  } catch (error) {
    restore();
    throw error;
  }
}
