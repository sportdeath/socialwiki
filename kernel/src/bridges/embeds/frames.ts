import type { Layout, Rect } from "./layout";

export type Embed = {
  src: string; title: string; allow: string; fullscreen: boolean;
  referrerPolicy: string; loading: string; scripts: boolean;
};
export type Layer = { id: number; layout: Layout | null; content: Layer[] | Embed };
export const EMBEDS = "sw-embed-layout";
const placeholder = "<!-- Social.Wiki external iframe -->";

export function externalUrl(src: string, hostOrigin: string) {
  let url: URL;
  try { url = new URL(src); } catch { return; }
  if (url.protocol !== "https:" && url.protocol !== "http:") return;
  if (url.origin === hostOrigin || url.username || url.password) return;
  // A literal host only. Wildcards and delimiters would change frame-src.
  if (url.hostname.length > 253 || !/^[a-z0-9.-]+$/.test(url.hostname)) return;
  return url;
}

export function prepareEmbed(frame: HTMLIFrameElement, origin: string) {
  const current = frame.getAttribute("srcdoc");
  if (current !== null && current !== placeholder) return;
  // Preserve an author's deliberate choice of an opaque sandbox.
  const sandboxed = frame.hasAttribute("sandbox");
  const url = (!sandboxed || frame.sandbox.contains("allow-same-origin")) &&
    externalUrl(frame.src, origin);
  if (!url) {
    if (current === placeholder) frame.removeAttribute("srcdoc");
    return;
  }
  // srcdoc takes precedence over src, keeping the original URL, styles and
  // layout in the app without running a second copy of the player.
  if (current === null) frame.srcdoc = placeholder;
  return { src: url.href, title: frame.title, allow: frame.getAttribute("allow") ?? "", fullscreen: frame.hasAttribute("allowfullscreen"),
    scripts: !sandboxed || frame.sandbox.contains("allow-scripts"),
    referrerPolicy: frame.getAttribute("referrerpolicy")?.toLowerCase() ?? "", loading: frame.getAttribute("loading")?.toLowerCase() ?? "" };
}

function scanFrames(node: ParentNode, visit: (frame: HTMLIFrameElement) => void) {
  if (node instanceof HTMLIFrameElement) visit(node);
  for (const frame of node.querySelectorAll<HTMLIFrameElement>("iframe[src]")) visit(frame);
}

// The browser can start a provider request before the child's observer runs.
export function prepareEmbeds(document: Document, origin: string) {
  scanFrames(document, frame => prepareEmbed(frame, origin));
}

/** Watch both parser-created frames and frames added or retargeted by scripts. */
export function observeFrames(visit: (frame: HTMLIFrameElement) => void, onChange: () => void) {
  // Apps should see one load, when the provider is ready to receive messages.
  document.addEventListener("load", event => {
    if (event.isTrusted && event.target instanceof HTMLIFrameElement && event.target.srcdoc === placeholder) {
      event.stopImmediatePropagation();
    }
  }, true);
  const observer = new MutationObserver(records => {
    for (const record of records) {
      if (record.type === "attributes" && record.target instanceof HTMLIFrameElement) visit(record.target);
      for (const node of record.addedNodes) if (node instanceof Element) scanFrames(node, visit);
    }
    onChange();
  });
  observer.observe(document, { subtree: true, childList: true, attributes: true });
  scanFrames(document, visit);
}

function finiteRect(rect: Rect) {
  return rect && [rect.left, rect.top, rect.right, rect.bottom].every(Number.isFinite);
}

// A document may send any structured-clone value. Validate it before using
// coordinates in styles or forwarding a subtree through another document.
export function isLayerList(value: unknown, seen = new Set<unknown>(), depth = 0): value is Layer[] {
  if (!Array.isArray(value) || seen.has(value) || depth > 64) return false;
  seen.add(value);
  for (const item of value) {
    if (!Number.isSafeInteger(item?.id)) return false;
    const { content, layout: box } = item as Layer;
    if (box !== null && (!box || !finiteRect(box.clip) || !finiteRect(box.scroll) ||
        ![box.x, box.y, box.width, box.height, box.radius, box.scaleX, box.scaleY, box.opacity].every(Number.isFinite) ||
        typeof box.interactive !== "boolean" || typeof box.backdrop !== "string" ||
        !Array.isArray(box.covers) || !box.covers.every(hole => finiteRect(hole) && Number.isFinite(hole.radius)))) return false;
    if (Array.isArray(content)) {
      if (!isLayerList(content, seen, depth + 1)) return false;
    } else if (!content || typeof content.src !== "string" || typeof content.title !== "string" ||
      typeof content.allow !== "string" || typeof content.referrerPolicy !== "string" ||
      typeof content.scripts !== "boolean" || typeof content.fullscreen !== "boolean" || typeof content.loading !== "string") return false;
  }
  return true;
}
