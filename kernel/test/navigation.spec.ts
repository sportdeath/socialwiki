import { expect, it, vi } from "vitest";
import { installNavigationChild } from "../src/bridges/navigation/child";
import { createDocumentRouteState } from "../src/bridges/navigation/document-route";
import { installNavigationParent } from "../src/bridges/navigation/parent";
it("exposes coherent query state and navigates only on local changes", () => {
  const requests: string[] = [];
  const { setQuery } = installNavigationChild((to) => requests.push(to));

  const snapshots: Array<{
    event: string;
    query: string;
    params: string;
    address: string | undefined;
  }> = [];
  const changeEvents = ["paramschange", "addresschange", "querychange"];
  const record = (event: Event) => {
    snapshots.push({
      event: event.type,
      query: window.query,
      params: window.params.toString(),
      address: window.address,
    });
  };
  for (const event of changeEvents) window.addEventListener(event, record);

  setQuery({
    query: "?mode=compact/alice",
    documentRoute: { rootUrl: "https://social.wiki/", queryPrefix: "?/v" },
  });

  expect(snapshots.map(({ event }) => event).sort()).toEqual([...changeEvents].sort());
  expect(
    snapshots.every(
      ({ query, params, address }) =>
        query === "?mode=compact/alice" && params === "mode=compact" && address === "alice",
    ),
  ).toBe(true);
  expect(requests).toEqual([]);

  window.params.set("sort", "new");
  expect(requests).toEqual(["?mode=compact&sort=new/alice"]);

  const link = document.createElement("a");
  link.setAttribute("href", "#/v?/日本語");
  document.body.append(link);
  const modifierClick = new MouseEvent("click", {
    bubbles: true,
    cancelable: true,
    metaKey: true,
  });
  link.dispatchEvent(modifierClick);

  expect(modifierClick.defaultPrevented).toBe(false);
  expect(link.href).toContain("#/v?/%E6%97%A5%E6%9C%AC%E8%AA%9E");
  expect(requests).toHaveLength(1);
  link.remove();

  const percentLink = document.createElement("a");
  percentLink.setAttribute("href", "#/v?/100%20real");
  document.body.append(percentLink);
  percentLink.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true, cancelable: true }));
  const percentClick = new MouseEvent("click", {
    bubbles: true,
    cancelable: true,
  });
  percentLink.dispatchEvent(percentClick);

  expect(percentLink.href).toContain("#/v?/100%2520real");
  expect(percentClick.defaultPrevented).toBe(true);
  expect(requests.at(-1)).toEqual("#/v?/100%20real");
  percentLink.remove();

  // Mirror the containing query update before preparing a native relative link.
  setQuery({
    query: "?mode=compact&sort=new/alice",
    documentRoute: { rootUrl: "https://social.wiki/", queryPrefix: "?/v" },
  });

  const relativeRouteLink = document.createElement("a");
  relativeRouteLink.setAttribute("href", "?/100%20real/😄");
  document.body.append(relativeRouteLink);
  relativeRouteLink.dispatchEvent(new MouseEvent("mouseover", { bubbles: true, cancelable: true }));
  const relativeRouteClick = new MouseEvent("click", {
    bubbles: true,
    cancelable: true,
  });
  relativeRouteLink.dispatchEvent(relativeRouteClick);

  expect(relativeRouteLink.href).toContain("#/v?/100%2520real/%F0%9F%98%84");
  expect(requests.at(-1)).toEqual("?/100%20real/😄");

  // A prepared link must be recomposed if only its document route changes.
  setQuery({
    query: "?mode=compact&sort=new/alice",
    documentRoute: { rootUrl: "https://social.wiki/", queryPrefix: "?/e" },
  });
  relativeRouteLink.dispatchEvent(
    new MouseEvent("pointerdown", { bubbles: true, cancelable: true }),
  );
  expect(relativeRouteLink.href).toContain("#/e?/100%2520real/%F0%9F%98%84");

  // Relative routes use queryRootUrl, so a link must also be recomposed when
  // that is the only part of its document route which changes.
  setQuery({
    query: "?mode=compact&sort=new/alice",
    documentRoute: {
      rootUrl: "https://social.wiki/",
      queryRootUrl: "https://first.example/browser.html",
      queryPrefix: "?/e",
    },
  });
  relativeRouteLink.dispatchEvent(
    new MouseEvent("pointerdown", { bubbles: true, cancelable: true }),
  );
  expect(relativeRouteLink.href).toContain("first.example/browser.html");

  setQuery({
    query: "?mode=compact&sort=new/alice",
    documentRoute: {
      rootUrl: "https://social.wiki/",
      queryRootUrl: "https://second.example/browser.html",
      queryPrefix: "?/e",
    },
  });
  relativeRouteLink.dispatchEvent(
    new MouseEvent("pointerdown", { bubbles: true, cancelable: true }),
  );
  expect(relativeRouteLink.href).toContain("second.example/browser.html");

  // Removing route context must restore an href serialized under the old
  // route, or a subsequent native new-tab action would use stale context.
  setQuery({
    query: "?mode=compact&sort=new/alice",
  });
  relativeRouteLink.dispatchEvent(
    new MouseEvent("pointerdown", { bubbles: true, cancelable: true }),
  );
  expect(relativeRouteLink.getAttribute("href")).toBe("?/100%20real/😄");

  setQuery({
    query: "?mode=compact&sort=new/alice",
    documentRoute: {
      rootUrl: "https://social.wiki/",
      queryRootUrl: "https://second.example/browser.html",
      queryPrefix: "?/e",
    },
  });
  relativeRouteLink.remove();

  const fragmentLink = document.createElement("a");
  fragmentLink.setAttribute("href", "#section");
  const fragmentTarget = document.createElement("div");
  fragmentTarget.id = "section";
  fragmentTarget.scrollIntoView = vi.fn();
  document.body.append(fragmentLink, fragmentTarget);
  let fragmentPreventedByBridge: boolean | undefined;
  const stopNativeFragmentNavigation = (event: Event) => {
    fragmentPreventedByBridge = event.defaultPrevented;
    event.preventDefault();
  };
  document.addEventListener("click", stopNativeFragmentNavigation);
  fragmentLink.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
  document.removeEventListener("click", stopNativeFragmentNavigation);

  expect(fragmentPreventedByBridge).toBe(true);
  expect(fragmentTarget.scrollIntoView).toHaveBeenCalledOnce();
  expect(requests).toHaveLength(3);
  fragmentLink.remove();
  fragmentTarget.remove();

  const contextLink = document.createElement("a");
  contextLink.setAttribute("href", "#/v?/Crème brûlée");
  document.body.append(contextLink);
  const contextMenu = new MouseEvent("contextmenu", {
    bubbles: true,
    cancelable: true,
    button: 2,
  });
  contextLink.dispatchEvent(contextMenu);

  expect(contextMenu.defaultPrevented).toBe(false);
  expect(contextLink.href).toContain("#/v?/Cr%C3%A8me%20br%C3%BBl%C3%A9e");
  expect(requests).toHaveLength(3);
  contextLink.remove();

  const externalLink = document.createElement("a");
  externalLink.href = "https://example.com/something";
  document.body.append(externalLink);
  let externalPreventedByBridge: boolean | undefined;
  const stopExternalNavigation = (event: Event) => {
    externalPreventedByBridge = event.defaultPrevented;
    event.preventDefault();
  };
  document.addEventListener("click", stopExternalNavigation);
  externalLink.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
  document.removeEventListener("click", stopExternalNavigation);

  expect(externalPreventedByBridge).toBe(true);
  expect(requests).toHaveLength(4);
  externalLink.remove();

  const middleLink = document.createElement("a");
  middleLink.setAttribute("href", "#/v?/日本語");
  document.body.append(middleLink);
  const middlePointerDown = new MouseEvent("pointerdown", {
    bubbles: true,
    cancelable: true,
    button: 1,
  });
  middleLink.dispatchEvent(middlePointerDown);

  expect(middlePointerDown.defaultPrevented).toBe(false);
  expect(middleLink.href).toContain("#/v?/%E6%97%A5%E6%9C%AC%E8%AA%9E");
  middleLink.remove();

  const blankLink = document.createElement("a");
  blankLink.setAttribute("href", "#/v?/日本語");
  blankLink.target = "_blank";
  document.body.append(blankLink);
  let blankPreventedByBridge: boolean | undefined;
  const stopNativeBlankNavigation = (event: Event) => {
    blankPreventedByBridge = event.defaultPrevented;
    event.preventDefault();
  };
  // Registered after the bridge listener, this observes its decision and then
  // suppresses happy-dom's attempt to fetch the new browsing context.
  document.addEventListener("click", stopNativeBlankNavigation);
  const blankClick = new MouseEvent("click", {
    bubbles: true,
    cancelable: true,
  });
  blankLink.dispatchEvent(blankClick);
  document.removeEventListener("click", stopNativeBlankNavigation);

  expect(blankPreventedByBridge).toBe(false);
  expect(blankLink.href).toContain("#/v?/%E6%97%A5%E6%9C%AC%E8%AA%9E");
  blankLink.remove();

  const shadowHost = document.createElement("div");
  const shadow = shadowHost.attachShadow({ mode: "open" });
  const shadowLink = document.createElement("a");
  shadowLink.setAttribute("href", "#/v?/Crème brûlée");
  const shadowChild = document.createElement("span");
  shadowLink.append(shadowChild);
  shadow.append(shadowLink);
  document.body.append(shadowHost);
  const shadowClick = new MouseEvent("click", {
    bubbles: true,
    composed: true,
    cancelable: true,
    metaKey: true,
  });
  shadowChild.dispatchEvent(shadowClick);

  expect(shadowClick.defaultPrevented).toBe(false);
  expect(shadowLink.href).toContain("#/v?/Cr%C3%A8me%20br%C3%BBl%C3%A9e");
  shadowHost.remove();

  const rootParamsLink = document.createElement("a");
  rootParamsLink.setAttribute("href", "#?room=id");
  document.body.append(rootParamsLink);
  const rootParamsClick = new MouseEvent("click", {
    bubbles: true,
    cancelable: true,
  });
  rootParamsLink.dispatchEvent(rootParamsClick);
  expect(rootParamsClick.defaultPrevented).toBe(true);
  expect(rootParamsLink.href).toBe("https://social.wiki/#?room=id");
  expect(requests.at(-1)).toEqual("#?room=id");
  rootParamsLink.remove();

  // A copied absolute link is already encoded. Preparing or clicking it must
  // not turn the percent escapes in its route into literal percent signs.
  const copiedLink = document.createElement("a");
  const copiedHref = "https://social.wiki/#?room=id/Cr%C3%A8me";
  copiedLink.setAttribute("href", copiedHref);
  document.body.append(copiedLink);
  copiedLink.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true, cancelable: true }));
  expect(copiedLink.href).toBe(copiedHref);
  copiedLink.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
  expect(requests.at(-1)).toEqual(copiedHref);
  copiedLink.remove();

  for (const event of changeEvents) window.removeEventListener(event, record);
});

it("delivers a transclusion query without document-route context", () => {
  const requests: string[] = [];
  const { setQuery } = installNavigationChild((to) => requests.push(to));
  const parent = installNavigationParent(createDocumentRouteState());

  parent.setQuery("?/Social.Wiki");
  parent.connect(setQuery);

  expect(window.query).toBe("?/Social.Wiki");
  expect(window.address).toBe("Social.Wiki");
  expect(requests).toEqual([]);
  parent.destroy();
});

it("propagates document route changes when a child's query is unchanged", async () => {
  const received: unknown[] = [];

  Object.defineProperty(window, "query", {
    configurable: true,
    value: "?/alice",
    writable: true,
  });
  const documentRoute = createDocumentRouteState({
    rootUrl: "https://social.wiki/",
    queryPrefix: "?/v",
  });
  const parent = installNavigationParent(documentRoute);
  parent.setRoute("");
  parent.setQuery("?/alice");
  parent.connect((input) => received.push(input));

  await vi.waitFor(() => expect(received).toHaveLength(1));
  expect(received.at(-1)).toEqual({
    query: "?/alice",
    documentRoute: { rootUrl: "https://social.wiki/", queryPrefix: "?/v" },
  });

  documentRoute.setDocumentRoute({
    rootUrl: "https://social.wiki/",
    queryPrefix: "?/e",
  });
  expect(received.at(-1)).toEqual({
    query: "?/alice",
    documentRoute: { rootUrl: "https://social.wiki/", queryPrefix: "?/e" },
  });

  parent.destroy();
});

it("recomputes a child document route when its route changes", async () => {
  const received: unknown[] = [];

  const parent = installNavigationParent(
    createDocumentRouteState({
      rootUrl: "https://social.wiki/",
      queryPrefix: "?/v",
    }),
  );
  parent.setRoute("?/alice");
  parent.setQuery("?/alice");
  parent.connect((input) => received.push(input));

  await vi.waitFor(() => expect(received).toHaveLength(1));
  expect(received.at(-1)).toEqual({
    query: "?/alice",
    documentRoute: {
      rootUrl: "https://social.wiki/",
      queryPrefix: "?/v?/alice",
    },
  });

  parent.setRoute("?version=media-id/bob");
  expect(received.at(-1)).toEqual({
    query: "?/alice",
    documentRoute: {
      rootUrl: "https://social.wiki/",
      queryPrefix: "?/v?version=media-id/bob",
    },
  });

  parent.setRoute(undefined);
  expect(received.at(-1)).toEqual({
    query: "?/alice",
  });

  parent.destroy();
});
