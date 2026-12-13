import type { EventsChild } from "../events/child";
import { EMBEDS, interceptEmbeds, observeFrames, prepareEmbed, type Layer } from "./frames";
import { layout } from "./layout";
import { EMBED_ACTION, installPlayerWindows, type EmbedAction, type Send } from "./messages";
import { scrollFrame, syncWheel } from "./scroll";

export type SetEmbeds = (frame: HTMLIFrameElement, layers: Layer[], send?: Send) => void;

/** A document reports only its own layout. Each parent supplies the position
 * and clipping of the transclusion it controls. */
export function installEmbedsChild(events: EventsChild, origin: string): SetEmbeds {
  const layers = new Map<HTMLIFrameElement, Layer>();
  const updateWheel = syncWheel(layers, syncScroll);
  const players = installPlayerWindows(origin);
  const forward = new WeakMap<HTMLIFrameElement, Send>();
  events.listen(EMBED_ACTION, event => {
    event.preventDefault();
    const action = event.detail as EmbedAction;
    if (!Array.isArray(action?.path)) return;
    const [id, ...path] = action.path;
    for (const [frame, layer] of layers) if (layer.id === id) {
      if (path.length) forward.get(frame)?.({ ...action, path });
      else if ("key" in action) {
        if (!Array.isArray(layer.content)) players.connect(frame, action);
      } else if (Number.isFinite(action.x) && Number.isFinite(action.y)) {
        scrollFrame(frame, action.x, action.y);
        // Publish the new position before the next wheel event can arrive.
        // The native scroll event may wait until the next paint.
        syncScroll();
      }
      return;
    }
  });
  let nextId = 0;
  let pending = 0;
  let dirty = false;
  let lastX = 0, lastY = 0;

  function publish() {
    dirty = false;
    updateWheel();
    events.emit(EMBEDS, [...layers.values()]);
  }
  function measure() {
    pending = 0;
    lastX = window.scrollX;
    lastY = window.scrollY;
    for (const [frame, layer] of layers) {
      const next = layout(frame);
      // Compare our own measurements only. Descendants send changes independently.
      dirty ||= JSON.stringify(next) !== JSON.stringify(layer.layout);
      layer.layout = next;
    }
    if (dirty) publish();
    if (layers.size && document.getAnimations().some(animation => animation.playState === "running")) invalidate();
  }
  function invalidate() {
    if (layers.size && !pending) pending = requestAnimationFrame(measure);
  }

  const resize = new ResizeObserver(invalidate);
  function set(frame: HTMLIFrameElement, content?: Layer["content"]) {
    const layer = layers.get(frame);
    if (content) {
      if (layer) layer.content = content;
      else {
        layers.set(frame, { id: ++nextId, layout: null, content });
        resize.observe(frame);
        invalidate();
      }
    } else {
      if (!layer) return;
      players.disconnect(frame);
      resize.unobserve(frame);
      layers.delete(frame);
    }
    // A moving descendant already has fresh coordinates. An unrelated DOM
    // mutation in this document must not delay its update by another frame.
    if (!pending || !layers.size || (layer && Array.isArray(content))) publish();
    else dirty = true;
  }

  const authored = new Set<HTMLIFrameElement>();
  interceptEmbeds(origin);
  observeFrames(frame => {
    const embed = prepareEmbed(frame, origin);
    const previous = layers.get(frame)?.content;
    if (previous && !Array.isArray(previous) && previous.src !== embed?.src) players.disconnect(frame);
    if (embed) authored.add(frame);
    else authored.delete(frame);
    set(frame, embed);
  }, () => {
    for (const frame of authored) if (!frame.isConnected) {
      authored.delete(frame);
      set(frame);
    }
    invalidate();
  });
  document.fonts?.addEventListener("loadingdone", invalidate);
  for (const event of ["load", "resize", "transitionrun", "animationstart", "toggle", "close"]) {
    window.addEventListener(event, invalidate, true);
  }
  // Scroll events already run just before paint. Waiting for another frame
  // here would leave the player behind its placeholder.
  function syncScroll() {
    if (!layers.size) return;
    if (pending) cancelAnimationFrame(pending);
    measure();
  }
  window.addEventListener("scroll", syncScroll, { capture: true, passive: true });
  // An app may scroll in response to a parent event. Measure that move in
  // the same task, before the browser paints the new scroll offset.
  window.addEventListener("message", event => {
    if (layers.size && event.source === window.parent &&
        (lastX !== window.scrollX || lastY !== window.scrollY)) syncScroll();
  });
  window.addEventListener("pagehide", () => events.emit(EMBEDS, []));
  window.addEventListener("pageshow", () => { dirty = true; invalidate(); });
  return (frame, children, send) => {
    if (send) forward.set(frame, send);
    else forward.delete(frame);
    set(frame, children.length ? children : undefined);
  };
}
