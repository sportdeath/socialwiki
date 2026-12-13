// @vitest-environment-options {"url":"https://wiki.test/","settings":{"navigation":{"disableChildFrameNavigation":true}}}
import { afterEach, beforeAll, expect, it } from "vitest";
import { interceptEmbeds, prepareEmbeds } from "../src/bridges/embeds/frames";

const url = "https://player.test/embed";

beforeAll(() => interceptEmbeds(location.origin));
afterEach(() => document.body.replaceChildren());

it("reserves a frame synchronously for both ways to set src", () => {
  const property = document.createElement("iframe");
  property.src = url;
  expect(property.hasAttribute("srcdoc")).toBe(true);
  expect(property.src).toBe(url);

  const attribute = document.createElement("iframe");
  document.body.append(attribute);
  attribute.setAttribute("SRC", url);
  expect(attribute.hasAttribute("srcdoc")).toBe(true);
  expect(attribute.getAttribute("src")).toBe(url);
});

it("leaves local URLs, author srcdoc and deliberately opaque frames alone", () => {
  const frame = document.createElement("iframe");
  frame.src = "/local";
  expect(frame.hasAttribute("srcdoc")).toBe(false);
  frame.sandbox.add("allow-scripts");
  frame.setAttribute("src", url);
  expect(frame.hasAttribute("srcdoc")).toBe(false);
  frame.removeAttribute("sandbox");
  frame.srcdoc = "<p>Local</p>";
  frame.src = url;
  expect(frame.srcdoc).toBe("<p>Local</p>");
});

it("prepares iframe markup without rewriting text or attributes", () => {
  const section = document.createElement("section");
  document.body.append(section);
  section.innerHTML = `<b title='<iframe src="${url}">'>&lt;iframe&gt;</b><IFRAME src="${url}"></IFRAME>`;
  expect(section.querySelector("b")!.textContent).toBe("<iframe>");
  expect(section.querySelector("b")!.title).toBe(`<iframe src="${url}">`);
  expect(section.querySelector("iframe")!.hasAttribute("srcdoc")).toBe(true);
});

it("keeps author-supplied iframe content when parsing mixed markup", () => {
  const section = document.createElement("div");
  document.body.append(section);
  section.innerHTML = `<iframe src="${url}" srcdoc="local"></iframe>
    <iframe src="${url}" sandbox="allow-scripts"></iframe><iframe src="/local"></iframe>`;
  expect([...section.querySelectorAll("iframe")].map(frame => frame.getAttribute("srcdoc")))
    .toEqual(["local", null, null]);
});

it("prepares static and dynamic template content before cloning", () => {
  const markup = `<template><iframe src="${url}"></iframe></template>`;
  const parsed = new DOMParser().parseFromString(markup, "text/html");
  prepareEmbeds(parsed, location.origin);
  const dynamic = document.createElement("div");
  dynamic.innerHTML = markup;
  for (const root of [parsed, dynamic]) {
    const copy = document.importNode(root.querySelector("template")!.content, true);
    expect(copy.querySelector("iframe")!.hasAttribute("srcdoc")).toBe(true);
  }
});
