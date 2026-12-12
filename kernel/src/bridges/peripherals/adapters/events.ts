function define(target: object, key: string, descriptor: PropertyDescriptor) {
  if (Object.getOwnPropertyDescriptor(target, key)?.configurable !== false) {
    Object.defineProperty(target, key, { configurable: true, ...descriptor });
  }
}

/** Preserve the ordering and replacement behavior of on<event> properties. */
export function eventAttribute(target: EventTarget, name: string) {
  const handlers = new WeakMap<EventTarget, EventListener>();
  function dispatch(this: EventTarget, event: Event) {
    handlers.get(this)?.call(this, event);
  }
  define(target, "on" + name, {
    enumerable: true,
    get(this: EventTarget) { return handlers.get(this) ?? null; },
    set(this: EventTarget, value) {
      if (typeof value === "function") {
        const first = !handlers.has(this);
        handlers.set(this, value);
        if (first) this.addEventListener(name, dispatch);
      } else if (handlers.delete(this)) this.removeEventListener(name, dispatch);
    },
  });
}

export function expose(target: object, key: string, value: unknown) {
  define(target, key, { value });
}

type Listener = EventListenerOrEventListenerObject;
type WatchedEvent = {
  start: () => () => void;
  stop?: () => void;
  listeners: Set<{ handler: Listener; capture: boolean; remove(): void }>;
};
const watchedTargets = new WeakMap<EventTarget, Map<string, WatchedEvent>>();

function listenerFor(event: WatchedEvent, handler: Listener, capture: boolean) {
  for (const listener of event.listeners) {
    if (listener.handler === handler && listener.capture === capture) return listener;
  }
}

// EventTarget has no listener-count hook. Intercept only names backed by the
// bridge and leave event dispatch and listener ordering to the browser.
function watchListeners(target: EventTarget, owner: Window) {
  const events = new Map<string, WatchedEvent>();
  const add = target.addEventListener.bind(target);
  const remove = target.removeEventListener.bind(target);
  const captures = (options?: boolean | EventListenerOptions) =>
    typeof options === "boolean" ? options : !!options?.capture;

  target.addEventListener = function (this: EventTarget | undefined, name: string, handler: Listener | null,
    options?: boolean | AddEventListenerOptions) {
    if (this && this !== target) return EventTarget.prototype.addEventListener.call(this, name, handler, options);
    if (!handler) return;
    const event = events.get(name);
    if (!event) return add(name, handler, options);
    const capture = captures(options);
    const { once, signal } = typeof options === "object" && options ? options : {};
    if (signal?.aborted || listenerFor(event, handler, capture)) return;

    const deliver = (message: Event) => {
      // Forget a once-listener before the callback can register itself again.
      if (once) event.listeners.delete(entry);
      try {
        if (typeof handler === "function") handler.call(target, message);
        else handler.handleEvent(message);
      } finally {
        // A once-listener can still read the device in its callback.
        if (once) entry.remove();
      }
    };
    const entry = { handler, capture, remove() {
      remove(name, deliver, capture);
      signal?.removeEventListener("abort", entry.remove);
      event.listeners.delete(entry);
      if (!event.listeners.size) {
        const stop = event.stop;
        event.stop = undefined;
        stop?.();
      }
    } };
    add(name, deliver, options);
    signal?.addEventListener("abort", entry.remove, { once: true });
    event.listeners.add(entry);
    event.stop ??= event.start();
  };
  target.removeEventListener = function (this: EventTarget | undefined, name: string, handler: Listener | null,
    options?: boolean | EventListenerOptions) {
    if (this && this !== target) return EventTarget.prototype.removeEventListener.call(this, name, handler, options);
    if (!handler) return;
    const event = events.get(name);
    if (event) {
      const entry = listenerFor(event, handler, captures(options));
      if (entry) return entry.remove();
    }
    remove(name, handler, options);
  };
  owner.addEventListener("pagehide", () => {
    for (const event of events.values()) for (const listener of event.listeners) listener.remove();
  }, { once: true });
  watchedTargets.set(target, events);
  return events;
}

/** Share one subscription while the target has at least one listener for this event. */
export function watchEvent(target: EventTarget, name: string, start: () => () => void, owner: Window = window) {
  const events = watchedTargets.get(target) ?? watchListeners(target, owner);
  events.set(name, { start, listeners: new Set() });
  eventAttribute(target, name);
}
