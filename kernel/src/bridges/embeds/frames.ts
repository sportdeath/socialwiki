import type { Layout, Rect } from "./layout";

export type Embed = {
  src: string; title: string; allow: string; fullscreen: boolean;
  referrerPolicy: string; loading: string; scripts: boolean;
};
export type Layer = { id: number; layout: Layout | null; content: Layer[] | Embed };
export const EMBEDS = "sw-embed-layout";
const placeholder = "<!-- Social.Wiki external iframe -->";

export function externalUrl(src: string, hostOrigin: string, base?: string) {
  let url: URL;
  try { url = new URL(src, base); } catch { return; }
  if (url.protocol !== "https:" && url.protocol !== "http:") return;
  if (url.origin === hostOrigin || url.username || url.password) return;
  // A literal host only. Wildcards and delimiters would change frame-src.
  if (url.hostname.length > 253 || !/^[a-z0-9.-]+$/.test(url.hostname)) return;
  return url;
}

// srcdoc takes precedence over src. Set it before a live frame can navigate,
// keeping the author's URL and layout without loading a second player.
function prepareSource(frame: HTMLIFrameElement, origin: string, src: string) {
  if (!src) return;
  const current = frame.getAttribute("srcdoc");
  if (current !== null && current !== placeholder) return;
  // Preserve an author's deliberate choice of an opaque sandbox.
  if (frame.hasAttribute("sandbox") && !frame.sandbox.contains("allow-same-origin")) return;
  const url = externalUrl(src, origin, frame.baseURI);
  if (url && current === null) frame.srcdoc = placeholder;
  return url;
}

export function prepareEmbed(frame: HTMLIFrameElement, origin: string) {
  const url = prepareSource(frame, origin, frame.src);
  if (!url) {
    if (frame.getAttribute("srcdoc") === placeholder) frame.removeAttribute("srcdoc");
    return;
  }
  return { src: url.href, title: frame.title, allow: frame.getAttribute("allow") ?? "", fullscreen: frame.hasAttribute("allowfullscreen"),
    scripts: !frame.hasAttribute("sandbox") || frame.sandbox.contains("allow-scripts"),
    referrerPolicy: frame.getAttribute("referrerpolicy")?.toLowerCase() ?? "", loading: frame.getAttribute("loading")?.toLowerCase() ?? "" };
}

function scanFrames(node: ParentNode, visit: (frame: HTMLIFrameElement) => void) {
  if (node instanceof HTMLIFrameElement) visit(node);
  for (const frame of node.querySelectorAll<HTMLIFrameElement>("iframe[src]")) visit(frame);
}

// The browser can start a provider request before the child's observer runs.
export function prepareEmbeds(root: ParentNode, origin: string) {
  scanFrames(root, frame => prepareEmbed(frame, origin));
  // A clone can start loading as soon as it's inserted.
  for (const template of root.querySelectorAll("template")) {
    if (template.content) prepareEmbeds(template.content, origin);
  }
}

/** Only installed in the sandboxed app. Keep the observer for mounting and
 * for changes that don't go through these setters. */
export function interceptEmbeds(origin: string) {
  const frames = HTMLIFrameElement.prototype;
  const src = Object.getOwnPropertyDescriptor(frames, "src")!;
  Object.defineProperty(frames, "src", {
    ...src,
    set(this: HTMLIFrameElement, value: string) {
      prepareSource(this, origin, value);
      src.set!.call(this, value);
    },
  });
  const setAttribute = frames.setAttribute;
  frames.setAttribute = function (name, value) {
    if (name.toLowerCase() === "src") prepareSource(this, origin, value);
    setAttribute.call(this, name, value);
  };

  // The parser bypasses JS setters. Use native innerHTML once, so scripts
  // stay inert, and move the prepared nodes without re-parsing the markup.
  const html = Object.getOwnPropertyDescriptor(Element.prototype, "innerHTML")!;
  Object.defineProperty(Element.prototype, "innerHTML", {
    ...html,
    set(this: Element, value: string) {
      if (!(this instanceof HTMLElement) || !/<iframe[\s/>]/i.test(value)) {
        return html.set!.call(this, value);
      }
      // Preserve parsing contexts such as tables without constructing a
      // second instance of an author's custom element.
      const target = this.isConnected && !(this instanceof HTMLTemplateElement)
        ? document.createElement(this.localName.includes("-") ? "div" : this.localName)
        : this;
      html.set!.call(target, value);
      prepareEmbeds(target instanceof HTMLTemplateElement ? target.content : target, origin);
      if (target !== this) this.replaceChildren(...target.childNodes);
    },
  });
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
