/** Preserve the ordering and replacement behavior of on<event> properties. */
export function eventAttribute(target: EventTarget, name: string) {
  const handlers = new WeakMap<EventTarget, EventListener>();
  function dispatch(this: EventTarget, event: Event) {
    handlers.get(this)?.call(this, event);
  }
  Object.defineProperty(target, "on" + name, {
    configurable: true, enumerable: true,
    get() { return handlers.get(this) ?? null; },
    set(value) {
      if (typeof value === "function") {
        const first = !handlers.has(this);
        handlers.set(this, value);
        if (first) this.addEventListener(name, dispatch);
      } else if (handlers.delete(this)) this.removeEventListener(name, dispatch);
    },
  });
}

export function expose(target: object, key: string, value: unknown) {
  if (Object.getOwnPropertyDescriptor(target, key)?.configurable !== false) {
    Object.defineProperty(target, key, { configurable: true, value });
  }
}
