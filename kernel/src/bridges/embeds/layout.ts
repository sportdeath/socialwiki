import { scrollRange } from "./scroll";

// Rectangles are in the containing document's viewport until the final clip
// is translated into the iframe's own coordinate system.
export type Rect = { left: number; top: number; right: number; bottom: number };
export type Layout = {
  x: number; y: number; width: number; height: number;
  scaleX: number; scaleY: number; radius: number; opacity: number;
  interactive: boolean; scroll: Rect; backdrop: string;
  clip: Rect; covers: (Rect & { radius: number })[];
};

export function intersect(a: Rect, b: Rect): Rect | undefined {
  const left = Math.max(a.left, b.left), top = Math.max(a.top, b.top);
  const right = Math.min(a.right, b.right), bottom = Math.min(a.bottom, b.bottom);
  if (left < right && top < bottom) return { left, top, right, bottom };
}

/** Keep the disjoint strips around a covering element. */
export function subtract(area: Rect, cover: Rect) {
  const cut = intersect(area, cover);
  if (!cut) return [area];
  const { left, top, right, bottom } = area;
  const parts: Rect[] = [];
  if (top < cut.top) parts.push({ left, top, right, bottom: cut.top });
  if (cut.bottom < bottom) parts.push({ left, top: cut.bottom, right, bottom });
  if (left < cut.left) parts.push({ left, top: cut.top, right: cut.left, bottom: cut.bottom });
  if (cut.right < right) parts.push({ left: cut.right, top: cut.top, right, bottom: cut.bottom });
  return parts;
}

// Use the browser's stacking order, including stacking contexts and sticky
// elements. Clip holes must be disjoint or their overlap becomes visible again.
function covers(anchor: Element, area: Rect, modal: Element | null) {
  const holes: Layout["covers"] = [];
  const elements = modal ? [modal] : document.body.getElementsByTagName("*");
  for (const el of elements) {
    if (el === anchor || el.contains(anchor) || anchor.contains(el)) continue;
    const bounds = el.getBoundingClientRect();
    const overlap = intersect(area, bounds);
    if (!overlap) continue;
    let parts = [overlap];
    for (const hole of holes) parts = parts.flatMap(part => subtract(part, hole));
    if (!parts.length) continue;
    if (!modal) {
      const stack = document.elementsFromPoint(
        (overlap.left + overlap.right) / 2, (overlap.top + overlap.bottom) / 2);
      const front = stack.indexOf(el);
      if (front < 0 || front >= stack.indexOf(anchor)) continue;
    }
    for (const part of parts) {
      const whole = part.right - part.left === bounds.width && part.bottom - part.top === bounds.height;
      const radius = whole ? parseFloat(getComputedStyle(el).borderTopLeftRadius) || 0 : 0;
      holes.push({ ...part, radius });
    }
  }
  return holes;
}

export function layout(frame: HTMLIFrameElement): Layout | null {
  const root = frame.getRootNode();
  const anchor = root instanceof ShadowRoot ? root.host : frame;
  const bounds = frame.getBoundingClientRect();
  const width = frame.clientWidth, height = frame.clientHeight;
  if (!width || !height || !bounds.width || !bounds.height || !frame.isConnected) return null;
  const modal = [...document.querySelectorAll("dialog:modal")].find(el => !el.contains(anchor)) ?? null;
  const scaleX = bounds.width / frame.offsetWidth, scaleY = bounds.height / frame.offsetHeight;
  const x = bounds.left + frame.clientLeft * scaleX, y = bounds.top + frame.clientTop * scaleY;
  let clip = intersect({ left: x, top: y, right: x + width * scaleX, bottom: y + height * scaleY },
    { left: 0, top: 0, right: window.innerWidth, bottom: window.innerHeight });
  if (!clip) return null;

  let opacity = 1;
  const style = getComputedStyle(anchor);
  if (style.visibility !== "visible" || getComputedStyle(frame).visibility !== "visible") return null;
  for (let el: Element | null = anchor; el; el = el.parentElement) {
    const css = getComputedStyle(el);
    opacity *= Number(css.opacity);
    if (!opacity || css.contentVisibility === "hidden") return null;
    if (css.overflowX === "visible" && css.overflowY === "visible") continue;
    const rect = el.getBoundingClientRect();
    const box = el as HTMLElement;
    const sx = rect.width / box.offsetWidth, sy = rect.height / box.offsetHeight;
    const left = rect.left + el.clientLeft * sx, top = rect.top + el.clientTop * sy;
    clip = intersect(clip, {
      left: css.overflowX === "visible" ? clip.left : left,
      right: css.overflowX === "visible" ? clip.right : left + el.clientWidth * sx,
      top: css.overflowY === "visible" ? clip.top : top,
      bottom: css.overflowY === "visible" ? clip.bottom : top + el.clientHeight * sy,
    });
    if (!clip) return null;
  }
  const local = ({ left, top, right, bottom }: Rect) => ({
    left: (left - x) / scaleX, top: (top - y) / scaleY,
    right: (right - x) / scaleX, bottom: (bottom - y) / scaleY,
  });
  const radius = parseFloat(style.borderTopLeftRadius) || 0;
  const backdrop = modal ? getComputedStyle(modal, "::backdrop").backgroundColor : "";
  const holes = covers(anchor, clip, modal).map(hole => ({ ...local(hole), radius: hole.radius / scaleX }));
  return { x, y, width, height, scaleX, scaleY, radius, opacity, clip: local(clip), covers: holes,
    scroll: scrollRange(frame), backdrop,
    interactive: !modal && style.pointerEvents !== "none" && !anchor.closest("[inert]") };
}
