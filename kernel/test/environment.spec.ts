import { it, expect, vi } from "vitest";
import { connectDocuments } from "./tool-documents";
import { callParent, installQueryReceiver } from "../src/bridges/tools/environment";
import type { Tool } from "../src/bridges/tools/shared";
import { publishValue, receiveValue } from "../src/bridges/tools/value";

it("binds navigation to the actual transclusion and keeps side routes local", async () => {
  const { client, child, ask } = connectDocuments();
  await callParent(client, "navigate", { to: "?/first" });
  expect(child.getAttribute("query")).toBe("?/first");
  await client.call("navigate", { to: "?/second" });
  expect(child.getAttribute("query")).toBe("?/second");
  await client.call("navigate", { to: "#/elsewhere" });
  expect(child.getAttribute("query")).toBe("?/second");
  await expect(client.call("navigate", { to: 42 })).rejects.toThrow(TypeError);
  expect(ask).not.toHaveBeenCalled();
});

it("delivers the latest query on registration and updates the same receiver", async () => {
  const { client, navigation } = connectDocuments();
  const receive = vi.fn();
  navigation.setQuery("?/old");
  navigation.setQuery("?/current");
  installQueryReceiver(client, receive);
  window.dispatchEvent(new Event("load"));
  await vi.waitFor(() => expect(receive).toHaveBeenCalledExactlyOnceWith({ query: "?/current" }));
  navigation.setQuery("?tab=2/current");
  await vi.waitFor(() => expect(receive).toHaveBeenLastCalledWith({ query: "?tab=2/current" }));
});

it("keeps the query receiver connected when another setQuery comes and goes", async () => {
  const { client, navigation } = connectDocuments();
  const builtin = vi.fn();
  installQueryReceiver(client, builtin);
  window.dispatchEvent(new Event("load"));
  navigation.setQuery("?/Garden");
  await vi.waitFor(() => expect(builtin).toHaveBeenCalledOnce());
  const observe = vi.fn(() => null);
  const extra = await client.register({
    name: "setQuery",
    description: "Observe route changes.",
    inputSchema: { type: "object" },
    outputSchema: { type: "null" },
    execute: observe,
  });
  await vi.waitFor(() => expect(observe).toHaveBeenCalledOnce());
  navigation.setQuery("?tab=1/Garden");
  await vi.waitFor(() => expect(observe).toHaveBeenCalledTimes(2));
  extra.unregister();
  navigation.setQuery("?tab=2/Garden");
  await vi.waitFor(() =>
    expect(builtin.mock.calls).toEqual([
      [{ query: "?/Garden" }],
      [{ query: "?tab=1/Garden" }],
      [{ query: "?tab=2/Garden" }],
    ]),
  );
});

it("supplies an initial value, stops notifications on withdrawal and keeps the getter live", async () => {
  const { container, client, child, ask } = connectDocuments();
  const contract = {
    get: "getSource",
    receive: "receiveOutput",
    description: "draft",
    schema: { type: "object" },
  };
  let source = "first";
  const value = publishValue(client, contract, () => ({ source }));
  const receive = vi.fn();
  const stop = receiveValue(container, child, contract, receive);
  await vi.waitFor(() => expect(receive).toHaveBeenCalledWith({ source: "first" }));
  let getter: Tool | undefined;
  container.watch({ properties: { name: { const: "getSource" } } }, (tool, { via, direct }) => {
    if (via === child && direct) getter = tool;
  })();
  source = "second";
  value.changed();
  await vi.waitFor(() => expect(receive).toHaveBeenCalledWith({ source: "second" }));
  stop();
  source = "third";
  value.changed();
  await expect(container.call(getter!)).resolves.toEqual({ source: "third" });
  expect(receive).toHaveBeenCalledTimes(2);
  expect(ask).not.toHaveBeenCalled();
  value.destroy();
});

it("a provided navigation tool supersedes the default until revoked, including cached handles", async () => {
  const { child, container, client, ask } = connectDocuments();
  let current: Tool | undefined;
  const stop = client.watch({}, (tool, { via }) => {
    if (via !== parent || tool.name !== "navigate") return;
    current = tool;
    return () => {
      current = undefined;
    };
  });
  await vi.waitFor(() => expect(current).toBeDefined());
  const original = current!;
  const record = vi.fn();
  const own = await container.register({
    name: "navigate",
    description: "Use this pane for links.",
    inputSchema: { type: "object" },
    outputSchema: { type: "null" },
    execute({ to }, { via }) {
      record(to, via);
      return null;
    },
  });
  const revoke = child.provideTool(own, { requirePermission: false });
  await vi.waitFor(() => expect(current?.description).toBe(own.description));
  await expect(client.call(original, { to: "?old" })).rejects.toMatchObject({
    name: "InvalidStateError",
  });
  await client.call("navigate", { to: "?local" });
  expect(record).toHaveBeenCalledExactlyOnceWith("?local", child);
  const replacement = current!;
  revoke();
  await vi.waitFor(() => expect(current?.description).toBe(original.description));
  await expect(client.call(replacement, { to: "?stale" })).rejects.toMatchObject({
    name: "InvalidStateError",
  });
  await client.call("navigate", { to: "?restored" });
  expect(child.getAttribute("query")).toBe("?restored");
  expect(ask).not.toHaveBeenCalled();
  stop();
});

it("a guarded override never falls through to the unguarded resolver when denied", async () => {
  const fallback = vi.fn(() => ({ srcdoc: "default", query: "" }));
  const { child, container, client, ask } = connectDocuments(fallback);
  const execute = vi.fn(() => null);
  const own = await container.register({
    name: "resolveDocument",
    description: "Ask first",
    inputSchema: { type: "object" },
    outputSchema: { type: "null" },
    execute,
  });
  const revoke = child.provideTool(own);
  let actual: Tool | undefined;
  const stop = client.watch({}, (tool, { via }) => {
    if (via !== parent || tool.name !== "resolveDocument") return;
    actual = tool;
  });
  await vi.waitFor(() => expect(actual?.description).toBe("Ask first"));
  await expect(client.call("resolveDocument", { src: "Ferns" })).rejects.toMatchObject({
    name: "NotAllowedError",
  });
  expect(ask).toHaveBeenCalledOnce();
  expect(execute).not.toHaveBeenCalled();
  expect(fallback).not.toHaveBeenCalled();
  revoke();
  stop();
});

it("advertises traversal only when the transclusion has a public route", async () => {
  const { client, navigation, child } = connectDocuments();
  const receive = vi.fn();
  installQueryReceiver(client, receive);
  window.dispatchEvent(new Event("load"));
  let traverse: Tool | undefined;
  const stop = client.watch({}, (tool, { via }) => {
    if (via !== parent || tool.name !== "traverseHistory") return;
    traverse = tool;
    return () => {
      traverse = undefined;
    };
  });
  navigation.setQuery("?tab=first");
  await vi.waitFor(() => expect(receive).toHaveBeenCalled());
  expect(traverse).toBeUndefined();
  child.setAttribute("route", "");
  navigation.setRoute("");
  await vi.waitFor(() => expect(traverse).toBeDefined());
  const original = traverse!;
  child.removeAttribute("route");
  navigation.setRoute(undefined);
  await vi.waitFor(() => expect(traverse).toBeUndefined());
  await expect(client.call(original, { delta: -1 })).rejects.toMatchObject({
    name: "InvalidStateError",
  });
  stop();
});
