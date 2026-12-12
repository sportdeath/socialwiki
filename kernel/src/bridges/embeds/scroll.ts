import type { Layer } from "./frames";
import type { Rect } from "./layout";

export const SCROLL = "sw-embed-scroll";
export type Scroll = { path: number[]; x: number; y: number };

function* scrollers(frame: HTMLIFrameElement) {
  const root = frame.getRootNode();
  const anchor = root instanceof ShadowRoot ? root.host : frame;
  for (let el = anchor.parentElement; el; el = el.parentElement) {
    const css = getComputedStyle(el);
    const scrolls = (overflow: string) => overflow === "auto" || overflow === "scroll" ||
      (el === document.scrollingElement && overflow === "visible");
    const x = scrolls(css.overflowX), y = scrolls(css.overflowY);
    if (x || y) yield { el, x, y };
  }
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
  box.style.cssText += "; overflow: auto; scrollbar-width: none; overscroll-behavior: contain; overflow-anchor: none";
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
