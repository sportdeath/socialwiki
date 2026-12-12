import type { EventsChild } from "../events/child";
import { EMBEDS, observeFrames, prepareEmbed, type Layer } from "./frames";
import { layout } from "./layout";
import { SCROLL, scrollFrame, type Scroll } from "./scroll";

export type SetEmbeds = (frame: HTMLIFrameElement, layers: Layer[], send?: (delta: Scroll) => void) => void;

/** A document reports only its own layout. Each parent supplies the position
 * and clipping of the transclusion it controls. */
export function installEmbedsChild(events: EventsChild, origin: string): SetEmbeds {
  const layers = new Map<HTMLIFrameElement, Layer>();
  const forwardScroll = new WeakMap<HTMLIFrameElement, (delta: Scroll) => void>();
  events.listen(SCROLL, event => {
    event.preventDefault();
    const delta = event.detail as Scroll;
    if (!Array.isArray(delta?.path) || !Number.isFinite(delta.x) || !Number.isFinite(delta.y)) return;
    const [id, ...path] = delta.path;
    for (const [frame, layer] of layers) if (layer.id === id) {
      if (path.length) forwardScroll.get(frame)?.({ ...delta, path });
      else {
        scrollFrame(frame, delta.x, delta.y);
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

  function publish() {
    dirty = false;
    events.emit(EMBEDS, [...layers.values()]);
  }
  function measure() {
    pending = 0;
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
      resize.unobserve(frame);
      layers.delete(frame);
    }
    // A moving descendant already has fresh coordinates. An unrelated DOM
    // mutation in this document must not delay its update by another frame.
    if (!pending || !layers.size || (layer && Array.isArray(content))) publish();
    else dirty = true;
  }

  const authored = new Set<HTMLIFrameElement>();
  observeFrames(frame => {
    const embed = prepareEmbed(frame, origin);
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
  window.addEventListener("pagehide", () => events.emit(EMBEDS, []));
  window.addEventListener("pageshow", () => { dirty = true; invalidate(); });
  return (frame, children, send) => {
    if (send) forwardScroll.set(frame, send);
    else forwardScroll.delete(frame);
    set(frame, children.length ? children : undefined);
  };
}
