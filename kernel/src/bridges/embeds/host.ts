import { externalUrl, type Embed, type Layer } from "./frames";
import type { Layout, Rect } from "./layout";
import { linkPlayer, type Send } from "./messages";
import { relayScroll } from "./scroll";

// Restrict provider navigations (including redirects) to its own origin.
function player(embed: Embed, path: number[], send: Send) {
  const url = externalUrl(embed.src, location.origin);
  if (!url || (location.protocol === "https:" && url.protocol !== "https:")) return;
  const wrapper = document.implementation.createHTMLDocument("External content");
  const policy = wrapper.createElement("meta");
  policy.httpEquiv = "Content-Security-Policy";
  wrapper.head.append(policy);
  const content = wrapper.createElement("iframe");
  content.title = embed.title || url.host;
  content.sandbox.add("allow-same-origin");
  if (embed.scripts) content.sandbox.add("allow-scripts");
  const features = embed.allow.split(";").map(s => s.trim()).filter(s =>
    /^(autoplay|encrypted-media|picture-in-picture|fullscreen)(\s|$)/.test(s));
  content.allow = [...features, "gamepad 'none'"].join("; ");
  content.allowFullscreen = embed.fullscreen && !features.some(s => /^fullscreen(\s|$)/.test(s));
  content.setAttribute("credentialless", "");
  content.referrerPolicy = embed.referrerPolicy === "no-referrer" || embed.referrerPolicy === "same-origin"
    ? "no-referrer" : "strict-origin";
  content.style.cssText = "position: absolute; inset: 0; width: 100%; height: 100%; border: none";
  content.src = url.href;
  wrapper.body.append(content);

  const frame = document.createElement("iframe");
  frame.title = content.title;
  frame.style.cssText = "display: block; width: 100%; height: 100%; border: none";
  const nonce = linkPlayer(frame, wrapper, url, path, send);
  policy.content = `default-src 'none'; frame-src ${url.origin}; style-src 'unsafe-inline'; script-src 'nonce-${nonce}'`;
  frame.srcdoc = "<!doctype html>" + wrapper.documentElement.outerHTML;
  return frame;
}

function outline({ left, top, right, bottom }: Rect, radius = 0) {
  const r = Math.min(radius, (right - left) / 2, (bottom - top) / 2);
  if (!r) return `M${left} ${top}H${right}V${bottom}H${left}Z`;
  return `M${left + r} ${top}H${right - r}Q${right} ${top} ${right} ${top + r}
    V${bottom - r}Q${right} ${bottom} ${right - r} ${bottom}
    H${left + r}Q${left} ${bottom} ${left} ${bottom - r}
    V${top + r}Q${left} ${top} ${left + r} ${top}Z`;
}

function position(el: HTMLElement, box: Layout | null) {
  el.hidden = !box;
  if (!box) return;
  const { x, y, width, height, radius, scaleX, scaleY, opacity } = box;
  const paths = [outline(box.clip), ...box.covers.map(hole => outline(hole, hole.radius))];
  el.style.width = width + "px";
  el.style.height = height + "px";
  el.style.transform = `translate(${x}px,${y}px) scale(${scaleX},${scaleY})`;
  el.style.borderRadius = radius + "px";
  el.style.opacity = String(opacity);
  el.style.clipPath = `path(evenodd, '${paths.join(" ").replaceAll("\n", " ")}')`;
  el.classList.toggle("dimmed", !!box.backdrop);
  el.style.color = box.backdrop;
}

// Never move a live iframe in the DOM. Scrolling and layout changes only
// update its containing boxes, leaving playback and focus intact.
type Render = (layers: Layer[], parents?: Layer[]) => void;
type MountedLayer = {
  el: HTMLDivElement;
  source?: string;
  scroll?: ReturnType<typeof relayScroll>;
  nested?: Render;
};
function layerList(container: ParentNode, send: Send): Render {
  const nodes = new Map<number, MountedLayer>();
  return (layers, parents = []) => {
    const keep = new Set<number>();
    for (const layer of layers) {
      const { id, layout, content } = layer;
      keep.add(id);
      let node = nodes.get(id);
      if (!node || Boolean(node.nested) !== Array.isArray(content)) {
        node?.el.remove();
        const el = document.createElement("div");
        el.style.cssText = "position: absolute; left: 0; top: 0; transform-origin: 0 0; overflow: hidden; pointer-events: none";
        container.append(el);
        node = { el };
        nodes.set(id, node);
      }
      position(node.el, layout);
      const path = [...parents, layer];
      const interactive = path.every(item => item.layout?.interactive);
      node.el.inert = !interactive;
      if (Array.isArray(content)) {
        node.nested ??= layerList(node.el, send);
        node.nested(content, path);
      } else {
        const source = JSON.stringify([content.src, content.allow, content.fullscreen, content.referrerPolicy, content.scripts]);
        if (node.source !== source) {
          node.el.replaceChildren();
          node.el.onscroll = null;
          node.scroll = undefined;
          node.source = undefined;
          if (content.loading === "lazy" && path.some(item => !item.layout)) continue;
          const frame = player(content, path.map(item => item.id), send);
          if (frame) node.scroll = relayScroll(node.el, frame, send);
          node.source = source;
        }
        const frame = node.el.firstElementChild;
        if (frame instanceof HTMLIFrameElement && content.title && frame.title !== content.title) {
          frame.title = content.title;
        }
        node.el.style.pointerEvents = interactive ? "auto" : "none";
        node.scroll?.(path);
      }
    }
    for (const [id, { el }] of nodes) if (!keep.has(id)) {
      el.remove();
      nodes.delete(id);
    }
  };
}

export function createEmbedHost(iframe: HTMLIFrameElement, send: Send) {
  const surface = document.createElement("div");
  surface.style.cssText = "position: absolute; inset: 0; overflow: hidden; pointer-events: none";
  iframe.after(surface);
  const shadow = surface.attachShadow({ mode: "open" });
  const style = document.createElement("style");
  style.textContent = ".dimmed::after { content: ''; position: absolute; inset: 0; background-color: currentColor; }";
  shadow.append(style);
  const render = layerList(shadow, send);
  return { render, destroy() { surface.remove(); } };
}
