import { afterEach, expect, it, vi } from "vitest";
import { installHistoryChild } from "../src/bridges/history/child";
import { traverseHistory } from "../src/bridges/history/parent";
import { createDocumentRouteState } from "../src/bridges/navigation/document-route";
import type { NavigableTransclude } from "../src/bridges/navigation/shared";

const methods = ["back", "forward", "go"] as const;
const originalDescriptors = Object.fromEntries(
  methods.map((method) => [method, Object.getOwnPropertyDescriptor(history, method)]),
);

afterEach(() => {
  for (const method of methods) {
    const descriptor = originalDescriptors[method];
    if (descriptor) Object.defineProperty(history, method, descriptor);
    else delete (history as unknown as Record<string, unknown>)[method];
  }
  vi.restoreAllMocks();
});

it("forwards routed back, forward, and go requests from a child", () => {
  const route = createDocumentRouteState();
  const deltas: number[] = [];
  const nativeGo = vi.spyOn(history, "go").mockImplementation(() => {});
  installHistoryChild((delta) => deltas.push(delta), route);

  history.back();
  history.forward();
  history.go(-2);
  expect(nativeGo).not.toHaveBeenCalled();
  expect(deltas).toEqual([]);

  route.setDocumentRoute({ rootUrl: "https://social.wiki/", queryPrefix: "?/v?/test" });
  history.back();
  history.forward();
  history.go(-2);
  history.go(-1.8);
  history.go(0);
  expect(deltas).toEqual([-1, 1, -2, -1]);
  expect(nativeGo).toHaveBeenCalledWith(0);
});

it("accepts traversal only from a publicly routed child", () => {
  const route = createDocumentRouteState({
    rootUrl: "https://social.wiki/",
    queryPrefix: "?/v",
  });
  const host = document.createElement("div") as NavigableTransclude;
  const go = vi.spyOn(history, "go").mockImplementation(() => {});

  traverseHistory(host, route, -1);
  expect(go).not.toHaveBeenCalled();

  host.setAttribute("route", "invalid");
  traverseHistory(host, route, -1);
  expect(go).not.toHaveBeenCalled();

  host.setAttribute("route", "");
  traverseHistory(host, route, -1);
  traverseHistory(host, route, 1);
  expect(go.mock.calls).toEqual([[-1], [1]]);

  for (const delta of [0, 1.5, "-1", Number.MAX_VALUE]) {
    traverseHistory(host, route, delta);
  }
  expect(go).toHaveBeenCalledTimes(2);
});
