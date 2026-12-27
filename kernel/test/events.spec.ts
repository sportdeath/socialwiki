import { expect, it, vi } from "vitest";
import { installEventsChild } from "../src/bridges/events/child";
import { installEventsParent } from "../src/bridges/events/parent";
import { EVENT_TO_CHILD, EVENT_TO_PARENT } from "../src/bridges/events/shared";

it("keeps internal messages off the public document API", () => {
  const events = installEventsChild();
  const internal = vi.fn();
  const publicListener = vi.fn();
  window.addEventListener("sw-private", publicListener);
  events.listen("sw-private", internal);
  window.dispatchEvent(
    new MessageEvent("message", {
      source: window.parent,
      data: { type: EVENT_TO_CHILD, eventName: "sw-private", payload: 42 },
    }),
  );
  expect(internal).toHaveBeenCalledOnce();
  expect(publicListener).not.toHaveBeenCalled();
  expect(window).not.toHaveProperty("emit");
  expect(window).not.toHaveProperty("onUnhandledEvent");
  expect(() => events.emit("click")).toThrow();
  window.removeEventListener("sw-private", publicListener);
});

it("validates the sender and lets listeners consume events before async work", async () => {
  const iframe = document.createElement("iframe");
  document.body.append(iframe);
  const events = installEventsParent(iframe);
  const finish = vi.fn();
  const stopHandling = events.listen(async (event) => {
    if (event.type !== "sw-handled") return;
    event.preventDefault();
    await Promise.resolve();
    finish(event.detail);
  });
  const observe = vi.fn();
  events.listen(observe);

  const emit = (eventName: string, payload: unknown) => {
    window.dispatchEvent(
      new MessageEvent("message", {
        source: iframe.contentWindow,
        data: { type: EVENT_TO_PARENT, eventName, payload },
      }),
    );
  };

  emit("sw-public", { value: 1 });
  emit("sw-handled", { value: 2 });
  emit("click", { value: 3 });
  window.dispatchEvent(
    new MessageEvent("message", {
      source: window,
      data: {
        type: EVENT_TO_PARENT,
        eventName: "sw-public",
        payload: "spoofed",
      },
    }),
  );

  expect(observe).toHaveBeenCalledTimes(2);
  expect(observe).toHaveBeenLastCalledWith(
    expect.objectContaining({
      type: "sw-handled",
      detail: { value: 2 },
      defaultPrevented: true,
    }),
  );
  expect(finish).not.toHaveBeenCalled();
  await Promise.resolve();
  expect(finish).toHaveBeenCalledWith({ value: 2 });

  stopHandling();
  emit("sw-handled", { value: 3 });
  expect(observe).toHaveBeenCalledTimes(3);
  expect(finish).toHaveBeenCalledOnce();

  expect(() => events.send("click")).toThrow('Bridged event names must start with "sw-"');

  events.destroy();
  iframe.remove();
});
