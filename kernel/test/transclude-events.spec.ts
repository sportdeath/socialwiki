import { afterAll, afterEach, expect, it, vi } from "vitest";
import { handleDefaultNavigation } from "../src/bridges/navigation/default";
import {
  defineTranscludeElement,
  type TranscludeElement,
} from "../src/transclude/element";

// Match a sandboxed lens's origin so frames use srcdoc instead of blob URLs.
vi.stubGlobal("origin", "null");
afterAll(() => vi.unstubAllGlobals());
const receivedQueries = new WeakMap<HTMLElement, ReturnType<typeof vi.fn>>();
const receivedRoutes = new WeakMap<HTMLElement, ReturnType<typeof vi.fn>>();
const bridgeInstalled = vi.fn();
const bridgeDestroyed = vi.fn();
const resolveDocument = vi.fn(async (src: string) => ({
  srcdoc: "<p>Lens</p>",
  query: src.startsWith("?") ? src : `?/${src}`,
}));
defineTranscludeElement(
  resolveDocument,
  (host, iframe) => {
    bridgeInstalled(iframe);
    const setQuery = vi.fn();
    const setRoute = vi.fn();
    receivedQueries.set(host, setQuery);
    receivedRoutes.set(host, setRoute);
    return { destroy: bridgeDestroyed, setQuery, setRoute };
  },
  Promise.resolve("window.kernel = true;"),
);

function transclude() {
  const element = document.createElement("sw-transclude");
  element.setAttribute("srcdoc", "<p>Example</p>");
  document.body.append(element);
  return element;
}

function navigateFrom(element: TranscludeElement, to: string) {
  handleDefaultNavigation(element, to);
}

afterEach(() => document.body.replaceChildren());

it("replaces a live frame and bridge when its permission identity changes", () => {
  const element = transclude();
  const frame = () => element.shadowRoot!.querySelectorAll("iframe")[1];
  const original = frame();
  const installs = bridgeInstalled.mock.calls.length;
  const destroys = bridgeDestroyed.mock.calls.length;

  element.setAttribute("query", "?one");
  expect(frame()).toBe(original);

  element.id = "new-site-id";
  const newSite = frame();
  expect(newSite).not.toBe(original);
  expect(original.isConnected).toBe(false);
  expect(bridgeInstalled).toHaveBeenCalledTimes(installs + 1);
  expect(bridgeDestroyed).toHaveBeenCalledTimes(destroys + 1);

  element.setAttribute("permission-scope", "inherit");
  expect(frame()).not.toBe(newSite);
  expect(bridgeInstalled).toHaveBeenCalledTimes(installs + 2);
  expect(bridgeDestroyed).toHaveBeenCalledTimes(destroys + 2);
});

it("distinguishes absent, empty, and explicit routes", () => {
  const element = transclude();
  const setRoute = receivedRoutes.get(element)!;

  expect(setRoute).toHaveBeenLastCalledWith(undefined);
  element.setAttribute("route", "");
  expect(setRoute).toHaveBeenLastCalledWith("");
  element.setAttribute("route", "?/home");
  expect(setRoute).toHaveBeenLastCalledWith("?/home");
  element.removeAttribute("route");
  expect(setRoute).toHaveBeenLastCalledWith(undefined);
});

it("keeps source as input and leaves cross-document messaging to tools", async () => {
  const direct = transclude();
  expect(direct.getAttribute("srcdoc")).toBe("<p>Example</p>");
  expect("send" in direct).toBe(false);
  expect("onUnhandledEvent" in direct).toBe(false);
  const resolved = document.createElement("sw-transclude");
  resolved.setAttribute("src", "example");
  document.body.append(resolved);
  await vi.waitFor(() => expect(receivedQueries.has(resolved)).toBe(true));
  expect(resolved.hasAttribute("status")).toBe(false);
  expect(resolved.hasAttribute("srcdoc")).toBe(false);
});

it("applies only unhandled relative navigation within the transclusion", async () => {
  const resolved = document.createElement("sw-transclude");
  resolved.setAttribute("src", "Social.Wiki");
  document.body.append(resolved);
  await vi.waitFor(() => expect(receivedQueries.has(resolved)).toBe(true));
  const resolutionsBeforeNavigation = resolveDocument.mock.calls.length;

  navigateFrom(resolved, "?/something");
  expect(resolved.getAttribute("src")).toBe("?/Social.Wiki?/something");
  await vi.waitFor(() =>
    expect(resolveDocument).toHaveBeenCalledTimes(
      resolutionsBeforeNavigation + 1,
    ),
  );
  expect(receivedQueries.get(resolved)).toHaveBeenLastCalledWith(
    "?/Social.Wiki?/something",
  );

  navigateFrom(resolved, "#/v?/pinkcord");
  navigateFrom(resolved, "https://example.com/");
  expect(resolved.getAttribute("src")).toBe("?/Social.Wiki?/something");
  expect(receivedQueries.get(resolved)).toHaveBeenCalledTimes(2);

  const direct = transclude();
  direct.navigate("?/something");
  expect(direct.getAttribute("query")).toBe("?/something");
  expect(() => direct.navigate("#/v?/elsewhere")).toThrow(
    'Local transclusion navigation must start with "?"',
  );

  resolved.setAttribute("src", "OtherPage");
  await vi.waitFor(() => {
    expect(resolveDocument).toHaveBeenCalledTimes(
      resolutionsBeforeNavigation + 2,
    );
  });

  const versioned = document.createElement("sw-transclude");
  versioned.setAttribute("src", "?version=media-id/internal-name?/old");
  document.body.append(versioned);
  await vi.waitFor(() => expect(receivedQueries.has(versioned)).toBe(true));
  navigateFrom(versioned, "?/new");
  expect(versioned.getAttribute("src")).toBe(
    "?version=media-id/internal-name?/new",
  );
});

it("uses route as the default for navigation out of a transclusion", () => {
  const originalNavigate = window.navigate;
  const navigate = vi.fn();
  window.navigate = navigate;
  try {
    const routed = transclude();
    routed.setAttribute("route", "?version=object-url/page");
    navigateFrom(routed, "?/test");
    navigateFrom(routed, "https://example.com/");

    expect(navigate.mock.calls).toEqual([
      ["?version=object-url/page?/test"],
      ["https://example.com/"],
    ]);
    expect(routed.getAttribute("query")).toBeNull();

    const transparent = transclude();
    transparent.setAttribute("route", "");
    navigateFrom(transparent, "?/other");
    expect(navigate).toHaveBeenLastCalledWith("?/other");

    const absolute = transclude();
    absolute.setAttribute("route", "#/v?version=object-url/page");
    navigateFrom(absolute, "?/absolute");
    expect(navigate).toHaveBeenLastCalledWith(
      "#/v?version=object-url/page?/absolute",
    );
  } finally {
    window.navigate = originalNavigate;
  }
});
