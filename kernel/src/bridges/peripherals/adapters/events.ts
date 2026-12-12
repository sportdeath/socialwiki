/** Preserve the ordering and replacement behavior of on<event> properties. */
export function eventAttribute(target: EventTarget, name: string) {
  let listener: EventListener | null = null;
  Object.defineProperty(target, "on" + name, { get: () => listener, set(value) {
    if (listener) target.removeEventListener(name, listener);
    listener = typeof value === "function" ? value : null;
    if (listener) target.addEventListener(name, listener);
  } });
}

export function expose(target: object, key: string, value: unknown) {
  if (Object.getOwnPropertyDescriptor(target, key)?.configurable !== false) {
    Object.defineProperty(target, key, { configurable: true, value });
  }
}
