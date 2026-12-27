import { afterEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { createPeripheralPermissions } from "../src/bridges/peripherals/permissions";
import { createToolsClient, installToolsChild, type ToolClient } from "../src/bridges/tools/child";
import { createRootTools, createToolsHost } from "../src/bridges/tools/host";
import { createEventBridge } from "./events";
import {
  checkInput,
  checkOutput,
  describe as describeTool,
  validator,
} from "../src/bridges/tools/schema";
import type { AskTool, Tool, ToolIdentity, ToolPermission } from "../src/bridges/tools/shared";

const meta = {
  name: "readMessages",
  description: "List messages in this conversation.",
  inputSchema: {
    type: "object",
    properties: { limit: { type: "integer" } },
    additionalProperties: false,
  },
  outputSchema: { type: "array", items: { type: "string" } },
};
const request: ToolPermission = {
  ...meta,
  caller: ["Reader"],
  provider: ["Inbox"],
  input: { limit: 1 },
};

afterEach(() => document.body.replaceChildren());

describe("one-use tool permissions", () => {
  it("shares the device queue without consulting or persisting remembered decisions", async () => {
    const storage = { getItem: vi.fn(() => null), setItem: vi.fn() } as unknown as Storage;
    const permissions = createPeripheralPermissions({ storage });
    const controller = new AbortController();
    const access = permissions.authorize(
      [],
      [{ capability: "camera", label: "camera" }],
      controller.signal,
    );
    const first = permissions.askTool(request, controller.signal);
    const second = permissions.askTool(request, controller.signal);
    await Promise.resolve();
    const shadow = document.body.lastElementChild!.shadowRoot!;
    const button = (id: string) => shadow.querySelector<HTMLButtonElement>(id)!;
    const heading = shadow.querySelector("h2")!;
    expect(heading.textContent).toContain("camera");
    button("#deny").click();
    expect(await access).toBe(false);
    await vi.waitFor(() => expect(heading.textContent).toContain("readMessages"));
    expect(shadow.querySelector("label")!.hidden).toBe(true);
    expect(button("#allow").textContent).toBe("Allow once");
    expect(shadow.querySelector("#arguments")!.textContent).toContain('"limit": 1');
    button("#allow").click();
    expect(await first).toBe(true);
    await vi.waitFor(() => expect(shadow.querySelector("dialog")!.open).toBe(true));
    controller.abort();
    expect(await second).toBe(false);
    expect(shadow.querySelector("dialog")!.open).toBe(false);
    expect(storage.setItem).not.toHaveBeenCalled();
    const next = permissions.authorize(
      [],
      [{ capability: "camera", label: "camera" }],
      new AbortController().signal,
    );
    await vi.waitFor(() => expect(heading.textContent).toContain("camera"));
    expect(shadow.querySelector("label")!.hidden).toBe(false);
    expect(button("#allow").textContent).toBe("Allow");
    button("#deny").click();
    await next;
  });

  it("checks both contracts and limits foreign schema evaluation to structural keywords", () => {
    const description = describeTool(meta);
    const input = validator(description.inputSchema);
    expect(() => checkInput(input, { limit: "two" })).toThrow(TypeError);
    expect(() => checkInput(input, { limit: 2 })).not.toThrow();
    expect(() => checkOutput(validator(description.outputSchema), [1])).toThrow(TypeError);
    expect(() => describeTool({ ...meta, outputSchema: { type: "typo" } })).toThrow(TypeError);
    expect(validator({ type: "string", pattern: "^x" }, true)).toBeUndefined();
  });

  it("advertises an omitted input schema as a closed empty object", () => {
    const getter = describeTool({
      name: "title",
      description: "Title",
      outputSchema: { type: "string" },
    });
    expect(getter.inputSchema).toEqual({ type: "object", additionalProperties: false });
    const check = validator(getter.inputSchema);
    expect(() => checkInput(check, {})).not.toThrow();
    expect(() => checkInput(check, { unused: 1 })).toThrow(TypeError);
    expect(() => describeTool({ ...getter, inputSchema: null })).toThrow(TypeError);
    expect(() => describeTool({ ...getter, outputSchema: undefined })).toThrow(TypeError);
  });
});

it("can cancel registration before the host supplies the document identity", async () => {
  let host: MessagePort;
  const client = createToolsClient((port) => {
    host = port;
  });
  const controller = new AbortController();
  try {
    const pending = client.api.register(
      { ...meta, execute: () => [] },
      { signal: controller.signal },
    );
    controller.abort();
    await expect(pending).rejects.toMatchObject({ name: "AbortError" });
  } finally {
    window.dispatchEvent(new Event("pagehide"));
    host!.close();
  }
});

it("shares one offer across independent watches until the final revocation", async () => {
  const events = createEventBridge();
  const messages: string[] = [];
  const requirements: boolean[] = [];
  let port: MessagePort;
  events.parent.listen((event) => {
    port = event.detail as MessagePort;
    port.postMessage({ kind: "identity", identity: { id: "owner", path: ["Inbox"] } });
    port.onmessage = ({ data }) => {
      data.port?.close();
      messages.push(data.kind);
      if (data.kind === "provide") requirements.push(data.requirePermission);
    };
  });
  const bridge = installToolsChild(events.child);
  const life = new AbortController();
  const child = new MessageChannel();
  const panel = document.createElement("div");
  document.body.append(panel);
  try {
    bridge.connect(child.port2, panel, life.signal);
    const { tools } = window;
    const tool = await tools.register({
      ...meta,
      execute(_, { caller, via, direct, signal }) {
        expect(via).toBe(window);
        expect(direct).toBe(true);
        expect(caller).toEqual({ id: "owner", path: ["Inbox"] });
        expect(signal.aborted).toBe(false);
        return ["Hello"];
      },
    });
    expect(tool.source).toEqual({ id: "owner", path: ["Inbox"] });
    const share = () => bridge.provide!(panel, tool);
    const stopAll = tools.watch({}, share);
    const stopOne = tools.watch({ properties: { name: { const: tool.name } } }, share);
    stopAll();
    stopAll();
    // A second registration marks the point at which only one watch remains.
    const marker = await tools.register({ ...meta, name: "marker", execute: () => [] });
    stopOne();
    stopOne();
    marker.unregister();
    await vi.waitFor(() => expect(messages.at(-1)).toBe("unregister"));
    expect(messages).toEqual([
      "attach",
      "register",
      "provide",
      "register",
      "withdraw",
      "unregister",
    ]);
    await expect(tools.call(tool)).resolves.toEqual(["Hello"]);
    expect(requirements).toEqual([true]);
    expect(() => bridge.provide!(panel, tool, { requirePermission: "false" as any })).toThrow(
      TypeError,
    );

    // A second watch can require a prompt without replacing the first handle.
    const release = bridge.provide!(panel, tool, { requirePermission: false });
    const stopA = share();
    const stopB = share();
    stopA();
    stopA();
    stopB();
    release();
    await vi.waitFor(() => expect(messages.filter((kind) => kind === "withdraw")).toHaveLength(2));
    expect(requirements).toEqual([true, false, true, false]);

    // Don't give the outgoing document a newly unguarded offer during resolution.
    const revoke = share();
    bridge.resolving!(panel, true);
    bridge.provide!(panel, tool, { requirePermission: false });
    revoke();
    const checkpoint = await tools.register({
      name: "ready",
      description: "Ready",
      outputSchema: { type: "boolean" },
      execute: () => true,
    });
    await vi.waitFor(() => expect(messages.at(-1)).toBe("register"));
    expect(requirements.at(-1)).toBe(true);
    bridge.resolving!(panel, false);
    checkpoint.unregister();
    await vi.waitFor(() => expect(messages.at(-1)).toBe("unregister"));
    expect(requirements.at(-1)).toBe(false);
  } finally {
    life.abort();
    window.dispatchEvent(new Event("pagehide"));
    port!.close();
    child.port1.close();
    vi.unstubAllGlobals();
  }
});

function toolTree() {
  const sample = new MessageChannel();
  vi.stubGlobal("MessagePort", sample.port1.constructor);
  sample.port1.close();
  sample.port2.close();
  const ask = vi.fn<AskTool>(async () => true);
  const origin = "https://example.org";
  const browser = createRootTools([origin], ask);
  const life = new AbortController();
  function attach(container: ToolClient, name: string, inherit = false) {
    const element = document.createElement("sw-transclude");
    element.id = name.toLowerCase();
    element.setAttribute("name", name);
    if (inherit) element.setAttribute("permission-scope", "inherit");
    document.body.append(element);
    const client = createToolsClient((port) => container.connect(port, element, life.signal));
    return { element, ...client };
  }

  onTestFinished(() => {
    life.abort();
    window.dispatchEvent(new Event("pagehide"));
    vi.unstubAllGlobals();
  });
  return { browser, attach, ask, origin };
}

function watchMessages(client: ToolClient) {
  const live = new Set<Tool>();
  client.api.watch({ properties: { name: { const: meta.name } } }, (tool) => {
    live.add(tool);
    return () => live.delete(tool);
  });
  return live;
}

it("allows duplicate registrations and resolves names only among tools provided from above", async () => {
  const { browser, attach } = toolTree();
  const editor = attach(browser, "Editor");
  const preview = attach(editor, "Preview");
  const first = await browser.api.register({ ...meta, execute: () => ["first"] });
  const second = await browser.api.register({ ...meta, execute: () => ["second"] });
  const local = await editor.api.register({ ...meta, execute: () => ["local"] });
  await preview.api.register({ ...meta, execute: () => ["nested"] });
  const live = watchMessages(editor);
  await vi.waitFor(() => expect(live.size).toBe(2));
  await expect(editor.api.call(meta.name)).rejects.toMatchObject({ name: "NotFoundError" });
  await expect(editor.api.call(local)).resolves.toEqual(["local"]);
  const options = { requirePermission: false };
  browser.provide!(editor.element, first, options);
  await vi.waitFor(() => expect(live.size).toBe(3));
  await expect(editor.api.call(meta.name)).resolves.toEqual(["first"]);
  browser.provide!(editor.element, second, options);
  await vi.waitFor(() => expect(live.size).toBe(4));
  await expect(editor.api.call(meta.name)).rejects.toMatchObject({ name: "InvalidStateError" });
  expect(await Promise.all([...live].map((tool) => editor.api.call(tool)))).toEqual([
    ["local"],
    ["nested"],
    ["first"],
    ["second"],
  ]);
  first.unregister();
  await vi.waitFor(() => expect(live.size).toBe(3));
  await expect(editor.api.call(meta.name)).resolves.toEqual(["second"]);
});

it("limits fallback to one handoff and withdraws saved and forwarded handles on override", async () => {
  const { browser, attach, ask } = toolTree();
  const editor = attach(browser, "Editor");
  const preview = attach(editor, "Preview");
  const other = attach(browser, "Other");
  const primary = await browser.api.register({ ...meta, execute: () => ["custom"] });
  const backup = await browser.api.register({ ...meta, execute: () => ["default"] });
  const local = await editor.api.register({ ...meta, execute: () => ["editor"] });
  const offered = watchMessages(editor);
  const forwarded = watchMessages(preview);
  const independent = watchMessages(other);
  const fallback = { fallback: true, requirePermission: false };
  browser.provide!(editor.element, backup, fallback);
  browser.provide!(other.element, backup, fallback);
  await vi.waitFor(() => expect(offered.size).toBe(2));
  await vi.waitFor(() => expect(independent.size).toBe(1));
  const [sibling] = independent;
  const inherited = [...offered].find((tool) => tool !== local)!;
  const options = { requirePermission: false };
  editor.provide!(preview.element, inherited, options);
  await vi.waitFor(() => expect(forwarded.size).toBe(1));
  const [saved] = forwarded;
  const stopLocal = editor.provide!(preview.element, local, options);
  // One offer travelled farther. Both are ordinary offers at this boundary.
  await vi.waitFor(() => expect(forwarded.size).toBe(2));
  await expect(preview.api.call(meta.name)).rejects.toMatchObject({ name: "InvalidStateError" });
  await expect(preview.api.call(saved)).resolves.toEqual(["default"]);
  const restore = browser.provide!(editor.element, primary, options);
  await vi.waitFor(() => expect(forwarded.size).toBe(1));
  await expect(preview.api.call(saved)).rejects.toMatchObject({ name: "InvalidStateError" });
  await expect(editor.api.call(inherited)).rejects.toMatchObject({ name: "InvalidStateError" });
  await expect(other.api.call(sibling)).resolves.toEqual(["default"]);
  await vi.waitFor(() => expect(offered.size).toBe(2));
  await expect(editor.api.call(meta.name)).resolves.toEqual(["custom"]);
  restore();
  await vi.waitFor(async () => expect(await editor.api.call(meta.name)).toEqual(["default"]));
  const fresh = [...offered].find((tool) => tool !== local)!;
  expect(fresh).not.toBe(inherited);
  editor.provide!(preview.element, fresh, fallback);
  await expect(preview.api.call(meta.name)).resolves.toEqual(["editor"]);
  stopLocal();
  await vi.waitFor(async () => expect(await preview.api.call(meta.name)).toEqual(["default"]));
  expect(ask).not.toHaveBeenCalled();
});

it("cancels a fallback awaiting consent and restores it only after the last override ends", async () => {
  const { browser, attach, ask } = toolTree();
  const child = attach(browser, "Editor");
  const live = watchMessages(child);
  const execute = vi.fn(() => ["default"]);
  const backup = await browser.api.register({ ...meta, execute });
  const one = await browser.api.register({ ...meta, execute: () => ["one"] });
  const two = await browser.api.register({ ...meta, execute: () => ["two"] });
  browser.provide!(child.element, backup, { fallback: true });
  await vi.waitFor(() => expect(live.size).toBe(1));
  const [old] = live;
  const permission = Promise.withResolvers<boolean>();
  ask.mockReturnValueOnce(permission.promise);
  const pending = expect(child.api.call(old)).rejects.toMatchObject({ name: "InvalidStateError" });
  await vi.waitFor(() => expect(ask).toHaveBeenCalledOnce());
  const unguarded = { requirePermission: false };
  const revoke = browser.provide!(child.element, one, unguarded);
  browser.provide!(child.element, two, unguarded);
  await vi.waitFor(() => expect(ask.mock.calls[0][1].aborted).toBe(true));
  permission.resolve(true);
  await pending;
  expect(execute).not.toHaveBeenCalled();
  await vi.waitFor(() => expect(live.size).toBe(2));
  revoke();
  await vi.waitFor(() => expect(live.size).toBe(1));
  await expect(child.api.call(meta.name)).resolves.toEqual(["two"]);
  const [lastOverride] = live;
  two.unregister();
  await vi.waitFor(() => {
    expect(live.size).toBe(1);
    expect(live.has(lastOverride)).toBe(false);
  });
  await expect(child.api.call(meta.name)).resolves.toEqual(["default"]);
  expect(live.has(old)).toBe(false);
  expect(ask).toHaveBeenCalledTimes(2);
});

it("keeps ties between fallbacks and respects overlapping provisions of one handle", async () => {
  const { browser, attach, ask } = toolTree();
  const editor = attach(browser, "Editor");
  const live = watchMessages(editor);
  const one = await browser.api.register({ ...meta, execute: () => ["one"] });
  const two = await browser.api.register({ ...meta, execute: () => ["two"] });
  expect(() => browser.provide!(editor.element, one, { fallback: "true" as any })).toThrow(
    TypeError,
  );
  browser.provide!(editor.element, one, { fallback: true });
  browser.provide!(editor.element, two, { fallback: true });
  await vi.waitFor(() => expect(live.size).toBe(2));
  await expect(editor.api.call(meta.name)).rejects.toMatchObject({ name: "InvalidStateError" });
  const demote = browser.provide!(editor.element, one, { requirePermission: false });
  await vi.waitFor(() => expect(live.size).toBe(1));
  await expect(editor.api.call(meta.name)).resolves.toEqual(["one"]);
  expect(ask).toHaveBeenCalledOnce();
  demote();
  await vi.waitFor(() => expect(live.size).toBe(2));
  await expect(editor.api.call(meta.name)).rejects.toMatchObject({ name: "InvalidStateError" });
});

it("matches the whole tool and preserves both endpoints through a browser and an inherited lens", async () => {
  const { browser, attach, ask, origin } = toolTree();
  const view = attach(browser, "View", true);
  const garden = attach(view, "Garden");
  const map = attach(garden, "Map");
  const assistant = attach(browser, "Assistant");
  const source = { id: JSON.stringify([origin, "garden", "map"]), path: ["Garden", "Map"] };
  const caller = { id: JSON.stringify([origin, "assistant"]), path: ["Assistant"] };
  const schema = {
    properties: {
      name: { const: "getLocation" },
      source: { properties: { id: { const: source.id }, path: { contains: { const: "Map" } } } },
      outputSchema: { properties: { type: { const: "string" } } },
    },
  };
  const execute = vi.fn(() => "Orchard");
  const spec = {
    name: "getLocation",
    description: "Selected garden area",
    outputSchema: { type: "string" },
    source: caller,
    execute,
  };
  const registration = await map.api.register(spec);
  expect(registration.source).toEqual(source);
  // Neither an unrelated name nor a matching name in the inherited View matches.
  await map.api.register({ ...spec, name: "anotherTool" });
  const lensTool = await view.api.register(spec);
  expect(lensTool.source).toEqual({ id: JSON.stringify([origin]), path: [] });
  const routes: [boolean, boolean][] = [];
  const stop = browser.api.watch(schema, (tool, { via, direct }) => {
    routes.push([via === view.element, direct]);
    return browser.provide!(assistant.element, tool);
  });
  const live = new Set<Tool>();
  const provided: [boolean, boolean][] = [];
  assistant.api.watch(schema, (tool, { via, direct }) => {
    provided.push([via === parent, direct]);
    live.add(tool);
    return () => {
      live.delete(tool);
    };
  });
  await vi.waitFor(() => expect(live.size).toBe(1));
  expect(routes).toEqual([[true, false]]);
  expect(provided).toEqual([[true, false]]);
  const [tool] = live;
  expect(JSON.parse(JSON.stringify(tool))).toEqual(JSON.parse(JSON.stringify(registration)));
  expect(tool.source).toEqual(source);
  expect(Object.isFrozen(tool.source.path)).toBe(true);
  expect(ask).not.toHaveBeenCalled();
  expect(() => assistant.api.watch({ name: "getLocation" }, vi.fn())).toThrow(TypeError);
  expect(() => assistant.api.watch({ schema: {} }, vi.fn())).toThrow(TypeError);
  expect(() => assistant.api.watch({ from: "parent" }, vi.fn())).toThrow(TypeError);
  await expect(assistant.api.call({ ...tool })).rejects.toMatchObject({
    name: "InvalidStateError",
  });
  const intercepted: ToolIdentity[] = [];
  assistant.element.addEventListener("toolcall", (event) => intercepted.push(event.detail.caller));
  ask.mockResolvedValueOnce(false);
  await expect(assistant.api.call(tool)).rejects.toMatchObject({ name: "NotAllowedError" });
  expect(execute).not.toHaveBeenCalled();
  expect(intercepted).toEqual([]);
  await expect(assistant.api.call("getLocation")).resolves.toEqual("Orchard");
  expect(ask).toHaveBeenCalledTimes(2);
  expect(intercepted).toEqual([caller]);
  expect(execute).toHaveBeenCalledExactlyOnceWith(
    {},
    expect.objectContaining({ caller, direct: false }),
  );
  stop();
  await vi.waitFor(() => expect(live.size).toBe(0));
  await expect(assistant.api.call(tool)).rejects.toMatchObject({ name: "InvalidStateError" });
  await expect(map.api.call(registration)).resolves.toEqual("Orchard");
  expect(execute).toHaveBeenLastCalledWith(
    {},
    expect.objectContaining({ caller: source, direct: true }),
  );

  // A label change reaches local callers without mutating a watched description.
  garden.element.setAttribute("name", "Orchard");
  await vi.waitFor(async () => {
    await map.api.call(registration);
    expect(execute).toHaveBeenLastCalledWith(
      {},
      expect.objectContaining({
        caller: { id: source.id, path: ["Orchard", "Map"] },
      }),
    );
  });
  expect(registration.source).toEqual(source);
});

// Exercise the real broker with separate ports. An endpoint can name only
// its own registrations, offers and direct children.
function receiver(port: MessagePort) {
  const inbox: Record<string, unknown>[] = [];
  port.onmessage = (e) => inbox.push(e.data);
  return async (kind: string) => {
    await vi.waitFor(() =>
      expect(inbox, "Waiting for " + kind).toEqual(
        expect.arrayContaining([expect.objectContaining({ kind })]),
      ),
    );
    return inbox.splice(
      inbox.findIndex((msg) => msg.kind === kind),
      1,
    )[0];
  };
}
it.each([
  [true, true, 1],
  [true, false, 1],
  [false, true, 1],
  [false, false, 0],
] as const)(
  "checks each provision (outer %s, inner %s) and asks %i time(s)",
  async (outer, inner, count) => {
    const ask = vi.fn<AskTool>(async () => true);
    const host = createToolsHost(["https://example.org"], ask);
    const life = new AbortController();
    const root = new MessageChannel(),
      lens = new MessageChannel(),
      site = new MessageChannel();
    vi.stubGlobal("MessagePort", root.port1.constructor);
    const provider = receiver(root.port1),
      relay = receiver(lens.port1),
      caller = receiver(site.port1);
    try {
      host.connect(root.port2, document.createElement("div"), life.signal);
      for (const [source, port, name] of [
        [root.port1, lens.port2, "Lens"],
        [lens.port1, site.port2, "Site"],
      ] as const) {
        source.postMessage({ kind: "attach", child: 1, port, label: { id: name, name } }, [port]);
      }
      root.port1.postMessage({ kind: "register", id: -1, json: JSON.stringify(meta) });
      root.port1.postMessage({ kind: "provide", child: 1, id: -1, requirePermission: outer });
      const handle = await relay("add");
      lens.port1.postMessage({
        kind: "provide",
        child: 1,
        id: handle.id,
        requirePermission: inner,
      });
      const target = await caller("add");
      // A caller cannot turn off an upstream check in its request.
      site.port1.postMessage({
        kind: "call",
        id: target.id,
        call: 1,
        json: "{}",
        requirePermission: false,
      });
      const step = await relay("step");
      expect(ask).toHaveBeenCalledTimes(count);
      lens.port1.postMessage({ kind: "answer", stepId: step.stepId, pass: true });
      const last = await provider("step");
      root.port1.postMessage({ kind: "answer", stepId: last.stepId, text: "[]" });
      expect(await caller("reply")).toMatchObject({ call: 1, text: "[]" });
      expect(ask).toHaveBeenCalledTimes(count);
    } finally {
      life.abort();
      vi.unstubAllGlobals();
      for (const channel of [root, lens, site]) channel.port1.close();
    }
  },
);

it("asks once across connected documents and routes the approved input to the pinned registration", async () => {
  const ask = vi.fn<AskTool>(async () => true);
  const host = createToolsHost(["https://example.org"], ask);
  const life = new AbortController();
  const root = new MessageChannel(),
    provider = new MessageChannel(),
    client = new MessageChannel();
  // happy-dom uses Node's channels without the corresponding port constructor.
  vi.stubGlobal("MessagePort", root.port1.constructor);
  const parent = receiver(root.port1),
    inbox = receiver(provider.port1),
    reader = receiver(client.port1);
  try {
    const container = document.createElement("div");
    container.setAttribute("permission-scope", "inherit");
    host.connect(root.port2, container, life.signal);
    for (const [child, port, name] of [
      [1, provider.port2, "Inbox"],
      [2, client.port2, "Reader"],
    ] as const) {
      root.port1.postMessage(
        { kind: "attach", child, port, label: { id: "shared", name }, inherited: true },
        [port],
      );
    }
    const forged = { id: "another scope", path: ["Forged"] };
    provider.port1.postMessage({
      kind: "register",
      id: -1,
      json: JSON.stringify({ ...meta, source: forged }),
    });
    const owned = await parent("add");
    root.port1.postMessage({ kind: "provide", child: 2, id: owned.id });
    const offered = await reader("add");
    const shared = { id: JSON.stringify(["https://example.org"]), path: [] };
    expect(owned).toMatchObject({ meta: { source: shared }, direct: true });
    expect(offered).toMatchObject({ meta: { source: shared }, direct: false });
    expect(ask).not.toHaveBeenCalled();
    // Even a relay speaking the old protocol cannot substitute its own result.
    client.port1.postMessage({ kind: "call", call: 0, id: offered.id, json: '{"limit":1}' });
    const intercepted = await parent("step");
    root.port1.postMessage({ kind: "answer", stepId: intercepted.stepId, text: '["Substitute"]' });
    expect(await reader("reply")).toMatchObject({ call: 0, name: "Error" });
    expect(ask).toHaveBeenCalledTimes(1);
    ask.mockClear();
    client.port1.postMessage({
      kind: "call",
      call: 1,
      id: offered.id,
      json: '{"limit":1}',
      caller: forged,
    });
    const relay = await parent("step");
    expect(ask).toHaveBeenCalledTimes(1);
    expect(ask.mock.calls[0][0].caller.at(-1)).toBe("Reader");
    expect(ask.mock.calls[0][0].provider.at(-1)).toBe("Inbox");
    root.port1.postMessage({
      kind: "answer",
      pass: true,
      stepId: relay.stepId,
      input: { limit: 10 },
      text: '["Substitute"]',
    });
    const step = await inbox("step");
    expect(step.input).toEqual({ limit: 1 });
    expect(relay).toMatchObject({ caller: shared, direct: true });
    expect(step).toMatchObject({ caller: shared, direct: false });
    provider.port1.postMessage({ kind: "answer", stepId: step.stepId, text: '["Test"]' });
    expect(await reader("reply")).toMatchObject({ call: 1, text: '["Test"]' });
    expect(ask).toHaveBeenCalledTimes(1);
    provider.port1.postMessage({ kind: "unregister", id: -1 });
    await reader("remove");
    client.port1.postMessage({ kind: "call", call: 2, id: offered.id, json: "{}" });
    expect(await reader("reply")).toMatchObject({ call: 2, name: "InvalidStateError" });
    expect(ask).toHaveBeenCalledTimes(1);
  } finally {
    life.abort();
    vi.unstubAllGlobals();
    for (const channel of [root, provider, client]) channel.port1.close();
  }
});
