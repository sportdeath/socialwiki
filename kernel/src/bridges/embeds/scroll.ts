import type { Layer } from "./frames";
import type { Rect } from "./layout";

export type Scroll = { path: number[]; x: number; y: number };

export function frameAnchor(frame: HTMLIFrameElement) {
  const root = frame.getRootNode();
  return root instanceof ShadowRoot ? root.host : frame;
}

function scrolls(el: Element, overflow: string) {
  return overflow === "auto" || overflow === "scroll" ||
    (el === document.scrollingElement && overflow === "visible");
}

function* scrollers(frame: HTMLIFrameElement) {
  for (let el = frameAnchor(frame).parentElement; el; el = el.parentElement) {
    const css = getComputedStyle(el);
    const x = scrolls(el, css.overflowX), y = scrolls(el, css.overflowY);
    if (x || y) yield { el, x, y };
  }
}

function hasVisibleEmbed({ layout, content }: Layer): boolean {
  return !!layout && (!Array.isArray(content) || content.some(hasVisibleEmbed));
}

// Native scrolling can paint the app before its new coordinates reach the
// host. Move in the next task instead, so both frames paint the same offset.
export function syncWheel(layers: Map<HTMLIFrameElement, Layer>, measure: () => void) {
  let anchors: Element[] = [];
  const wheel = (event: WheelEvent) => {
    if (!event.cancelable || event.defaultPrevented || event.ctrlKey || event.metaKey ||
        event.shiftKey || event.altKey || event.deltaMode !== WheelEvent.DOM_DELTA_PIXEL ||
        !event.deltaY || Math.abs(event.deltaX) > Math.abs(event.deltaY)) return;
    for (const el of event.composedPath()) {
      if (!(el instanceof HTMLElement)) continue;
      if (el.matches("select, input:focus, [contenteditable]")) return;
      if (el.scrollHeight <= el.clientHeight) continue;
      const css = getComputedStyle(el);
      if (!scrolls(el, css.overflowY)) continue;
      if (css.scrollSnapType !== "none") return;
      if (!anchors.some(anchor => el.contains(anchor))) return;
      const atEdge = event.deltaY > 0
        ? el.scrollTop + el.clientHeight >= el.scrollHeight
        : el.scrollTop <= 0;
      if (atEdge) {
        // Let nested panes chain to their parent. The outer page has nowhere
        // to chain, and its elastic bounce would leave the player behind.
        if (el === document.scrollingElement && window.parent === window.top) event.preventDefault();
        return;
      }
      event.preventDefault();
      setTimeout(() => {
        el.scrollBy({ left: event.deltaX, top: event.deltaY, behavior: "instant" });
        measure();
      }, 0);
      return;
    }
  };
  return () => {
    const active = anchors.length > 0;
    anchors = [];
    for (const [frame, layer] of layers) {
      const room = layer.layout?.scroll;
      if (room && (room.top || room.bottom) && hasVisibleEmbed(layer)) anchors.push(frameAnchor(frame));
    }
    if (!active && anchors.length) window.addEventListener("wheel", wheel, { passive: false });
    if (active && !anchors.length) window.removeEventListener("wheel", wheel);
  };
}

export function scrollRange(frame: HTMLIFrameElement): Rect {
  const room = { top: 0, bottom: 0, left: 0, right: 0 };
  for (const { el, x, y } of scrollers(frame)) {
    if (x) {
      const min = getComputedStyle(el).direction === "rtl" ? el.clientWidth - el.scrollWidth : 0;
      room.left += Math.max(0, el.scrollLeft - min);
      room.right += Math.max(0, el.scrollWidth - el.clientWidth - el.scrollLeft + min);
    }
    if (y) {
      room.top += Math.max(0, el.scrollTop);
      room.bottom += Math.max(0, el.scrollHeight - el.clientHeight - el.scrollTop);
    }
  }
  return room;
}

export function scrollFrame(frame: HTMLIFrameElement, dx: number, dy: number) {
  for (const { el, x, y } of scrollers(frame)) {
    const left = el.scrollLeft, top = el.scrollTop;
    el.scrollBy({ left: x ? dx : 0, top: y ? dy : 0, behavior: "instant" });
    dx -= el.scrollLeft - left;
    dy -= el.scrollTop - top;
    if (!dx && !dy) break;
  }
}

// Wheel and touch gestures inside a cross-origin iframe never reach the
// containing document as DOM events. The browser does chain unconsumed
// scrolling to its nearest scroll container. Keep the player stationary
// there, and relay that movement to the original scrollable ancestors.
export function relayScroll(box: HTMLElement, player: HTMLIFrameElement, send: (delta: Scroll) => void) {
  const center = 1024; // Room for a full wheel or touch delta in either direction.
  const spacer = document.createElement("div");
  spacer.style.width = `calc(100% + ${2 * center}px)`;
  spacer.style.height = 2 * center + "px";
  box.style.cssText += "; overflow: auto; scrollbar-width: none; overscroll-behavior: none; overflow-anchor: none";
  player.style.position = "sticky";
  player.style.top = player.style.left = "0";
  box.append(player, spacer);

  return (layers: Layer[]) => {
    if (layers.some(layer => !layer.layout)) return;
    if (!box.onscroll) box.scrollTo(center, center);
    box.onscroll = () => {
      if (!box.offsetWidth) return;
      let dx = Math.round(box.scrollLeft - center), dy = Math.round(box.scrollTop - center);
      if (!dx && !dy) return;
      box.scrollTo(center, center);
      const path = layers.map(layer => layer.id);
      for (let i = layers.length - 1; i >= 0 && (dx || dy); i--) {
        const room = layers[i].layout?.scroll;
        if (!room) continue;
        const x = Math.max(-room.left, Math.min(dx, room.right));
        const y = Math.max(-room.top, Math.min(dy, room.bottom));
        if (!x && !y) continue;
        // Account for this delta immediately so the next wheel event sees
        // the remaining distance even before the document reports back.
        room.left += x;
        room.right -= x;
        room.top += y;
        room.bottom -= y;
        send({ path: path.slice(0, i + 1), x, y });
        dx -= x;
        dy -= y;
      }
    };
  };
}
