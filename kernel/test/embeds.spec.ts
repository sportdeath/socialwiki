// @vitest-environment-options {"url":"https://wiki.test/","settings":{"navigation":{"disableChildFrameNavigation":true}}}
import { afterEach, expect, it, vi } from "vitest";
import { externalUrl, isLayerList, prepareEmbed, type Layer } from "../src/bridges/embeds/frames";
import { createEmbedHost } from "../src/bridges/embeds/host";
import { intersect, subtract, type Layout } from "../src/bridges/embeds/layout";
import { relayScroll } from "../src/bridges/embeds/scroll";

const src = "https://player.example:8443/embed/123?start=30&title=a%22b";
const rect = { left: 0, top: 0, right: 640, bottom: 360 };
const layout: Layout = {
  x: 10, y: 20, width: 640, height: 360, scaleX: 1, scaleY: 1, radius: 8,
  opacity: 1, clip: rect, covers: [], scroll: rect, interactive: true, backdrop: "",
};

function frame() {
  const el = document.createElement("iframe");
  el.src = src;
  el.title = "Player";
  return el;
}

function setup() {
  const root = document.createElement("iframe");
  document.body.append(root);
  const host = createEmbedHost(root, vi.fn());
  const shadow = root.nextElementSibling!.shadowRoot!;
  return { host, player: () => shadow.querySelector("iframe") };
}

afterEach(() => document.body.replaceChildren());

it("only redirects external web frames that can have a real origin", () => {
  const el = frame();
  el.srcdoc = "<p>Local source</p>";
  expect(prepareEmbed(el, location.origin)).toBeUndefined();
  expect(el.srcdoc).toBe("<p>Local source</p>");
  el.removeAttribute("srcdoc");
  el.sandbox.add("allow-scripts");
  expect(prepareEmbed(el, location.origin)).toBeUndefined();
  el.sandbox.add("allow-same-origin");
  expect(prepareEmbed(el, location.origin)?.src).toBe(src);
  expect(el.src).toBe(src);
  expect(el.hasAttribute("srcdoc")).toBe(true);
  el.src = "https://wiki.test/elsewhere";
  expect(prepareEmbed(el, location.origin)).toBeUndefined();
  expect(el.hasAttribute("srcdoc")).toBe(false);

  for (const url of ["", "about:blank", "data:text/html,example", "javascript:void(0)",
      "https://wiki.test:443/", "https://user:password@player.example", "https://*.example",
      "https://player.example;test"]) expect(externalUrl(url, location.origin)).toBeUndefined();
});

it("keeps the player mounted through scrolling, clips and overlays without broadening permissions", () => {
  const { host, player } = setup();
  const el = frame();
  el.setAttribute("allow", "fullscreen 'none'; autoplay 'none'; camera *");
  el.setAttribute("allowfullscreen", "");
  el.setAttribute("referrerpolicy", "no-referrer");
  const content = prepareEmbed(el, location.origin)!;
  const layer = { id: 1, layout, content };
  host.render([layer]);
  const first = player()!;
  const wrapper = new DOMParser().parseFromString(first.srcdoc, "text/html");
  expect(wrapper.querySelector("meta[http-equiv]")?.getAttribute("content")).toContain("frame-src https://player.example:8443;");
  const provider = wrapper.querySelector("iframe")!;
  expect(provider.getAttribute("src")).toBe(src);
  expect(provider.sandbox.value).toContain("allow-same-origin");
  expect(provider.getAttribute("allow")).toBe("fullscreen 'none'; autoplay 'none'; gamepad 'none'");
  expect(provider.hasAttribute("allowfullscreen")).toBe(false);
  expect(provider.hasAttribute("credentialless")).toBe(true);
  expect(provider.getAttribute("referrerpolicy")).toBe("no-referrer");
  host.render([{ ...layer, layout: { ...layout, y: -45, covers: [{ ...rect, radius: 5 }] } }]);
  expect(player()).toBe(first);
  host.render([]);
  expect(first.isConnected).toBe(false);
});

it("defers a lazy iframe behind a hidden ancestor and removes the previous URL immediately", () => {
  const { host, player } = setup();
  const content = { ...prepareEmbed(frame(), location.origin)!, loading: "lazy" };
  const child = { id: 1, layout, content };
  const parent = { id: 2, layout, content: [child] };
  host.render([{ ...parent, layout: null }]);
  expect(player()).toBeNull();
  host.render([parent]);
  const first = player()!;
  expect(first.isConnected).toBe(true);
  content.src = "https://second.example/embed";
  host.render([{ ...parent, layout: null }]);
  expect(first.isConnected).toBe(false);
  host.render([{ ...parent, layout: { ...layout, interactive: false } }]);
  expect(player()?.srcdoc).toContain("https://second.example/embed");
  expect(player()?.parentElement?.inert).toBe(true);
  host.destroy();
  expect(player()?.isConnected).toBe(false);
});

it("subtracts overlapping covers without restoring already-covered pixels", () => {
  const cut = { left: 100, top: 50, right: 300, bottom: 150 };
  const parts = subtract(rect, cut);
  expect(parts).toHaveLength(4);
  for (const part of parts) expect(intersect(part, cut)).toBeUndefined();
  expect(parts.reduce((area, p) => area + (p.right - p.left) * (p.bottom - p.top), 0)).toBe(640 * 360 - 200 * 100);
  expect(subtract(rect, rect)).toEqual([]);
});

it("rejects malformed layout trees before forwarding", () => {
  const layer: Layer = { id: 5, layout, content: prepareEmbed(frame(), location.origin)! };
  expect(isLayerList([layer])).toBe(true);
  expect(isLayerList([{ ...layer, layout: { ...layout, x: Infinity } }])).toBe(false);
  expect(isLayerList([{ ...layer, content: { src } }])).toBe(false);
  const nested: Layer[] = [{ ...layer, content: [] }];
  nested[0].content = nested;
  expect(isLayerList(nested)).toBe(false);
});

it("scrolls the inner frame first and forwards the remaining distance to its parent", () => {
  const box = document.createElement("div");
  vi.spyOn(box, "offsetWidth", "get").mockReturnValue(640);
  const send = vi.fn();
  const relay = relayScroll(box, frame(), send);
  const child = { id: 2, layout: { ...layout, scroll: { ...rect, bottom: 40 } }, content: [] };
  const parent = { id: 1, layout: { ...layout, scroll: { ...rect } }, content: [child] };
  relay([parent, child]);
  // No fresh layout between these wheel events.
  box.scrollTop += 30;
  box.dispatchEvent(new Event("scroll"));
  box.scrollTop += 40;
  box.dispatchEvent(new Event("scroll"));
  expect(send.mock.calls).toEqual([
    [{ path: [1, 2], x: 0, y: 30 }],
    [{ path: [1, 2], x: 0, y: 10 }],
    [{ path: [1], x: 0, y: 30 }],
  ]);
});
