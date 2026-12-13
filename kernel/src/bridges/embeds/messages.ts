import type { Scroll } from "./scroll";

export const EMBED_ACTION = "sw-embed-action";
type Connect = { path: number[]; src: string; key: string };
export type EmbedAction = Connect | Scroll;
export type Send = (action: EmbedAction) => void;

function randomKey() {
  return crypto.getRandomValues(new Uint32Array(4)).join("-");
}

// A WindowProxy can't be cloned. Have the wrapper introduce itself with a
// native postMessage, so the author can address its first child directly.
// Only this fixed script may run in the host-origin wrapper.
export function linkPlayer(frame: HTMLIFrameElement, wrapper: Document, url: URL,
  path: number[], send: Send) {
  const script = wrapper.createElement("script");
  const nonce = randomKey();
  script.setAttribute("nonce", nonce);
  script.textContent = 'frameElement.connect((owner, key) => owner.postMessage({type:"sw-embed-window", key}, "*"))';
  wrapper.body.append(script);

  function connect(introduce: (owner: Window, key: string) => void) {
    const container = frame.contentWindow!;
    const player = container[0];
    const key = randomKey();
    const { promise: channel, resolve } = Promise.withResolvers<MessagePort>();
    // The one-time key travels down the same path as the layout. Opaque
    // apps share the serialized origin "null", so origin alone cannot bind it.
    const receive = (event: MessageEvent) => {
      if (!event.isTrusted || event.data?.type !== EMBED_ACTION || event.data.key !== key ||
          event.data.src !== url.href || !event.ports[0] || !frame.isConnected) return;
      if (event.origin !== "null" || !event.source || !("top" in event.source) ||
          event.source.top !== window) return;
      window.removeEventListener("message", receive);
      introduce(event.source, key);
      resolve(event.ports[0]);
    };
    // A provider can post to parent before its owner has answered. Queue
    // those notifications and the real load event in their original order.
    container.addEventListener("message", async e => {
      if (e.source === player && e.origin === url.origin) {
        (await channel).postMessage({ data: e.data }, [...e.ports]);
      }
    });
    container.document.querySelector("iframe")!.addEventListener("load", async () => {
      (await channel).postMessage({ loaded: true });
    });
    window.addEventListener("message", receive);
    container.addEventListener("pagehide", () => window.removeEventListener("message", receive));
    send({ path, src: url.href, key });
  }
  Object.assign(frame, { connect });
  return nonce;
}

export function installPlayerWindows(origin: string) {
  const cleanup = new WeakMap<HTMLIFrameElement, () => void>();

  function disconnect(frame: HTMLIFrameElement) {
    cleanup.get(frame)?.();
    cleanup.delete(frame);
  }

  function connect(frame: HTMLIFrameElement, { src, key }: Connect) {
    if (src !== frame.src || typeof key !== "string" || !key) return;
    disconnect(frame);
    const { port1, port2 } = new MessageChannel();
    const providerOrigin = new URL(src).origin;
    function onWindow(event: MessageEvent) {
      if (!event.isTrusted || event.origin !== origin || event.data?.type !== "sw-embed-window" ||
          event.data.key !== key || !frame.isConnected || frame.src !== src) return;
      const wrapper = event.source as Window | null;
      if (wrapper?.parent !== window.top || !wrapper.length) return;
      window.removeEventListener("message", onWindow);

      // Native postMessage preserves targetOrigin, transfers and the app's
      // own sender identity. The app never sends as the trusted wiki host.
      const player = wrapper[0];
      Object.defineProperty(frame, "contentWindow", { configurable: true, value: player });
      port1.onmessage = ({ data, ports }) => {
        if (!frame.isConnected || frame.src !== src || frame.contentWindow !== player) return;
        if (data.loaded) return frame.dispatchEvent(new Event("load"));
        const message = new MessageEvent("message", { origin: providerOrigin, data: data.data, ports: [...ports] });
        // Firefox rejects a cross-process WindowProxy in MessageEventInit.
        Object.defineProperty(message, "source", { value: player });
        window.dispatchEvent(message);
      };
    }
    window.addEventListener("message", onWindow);
    cleanup.set(frame, () => {
      window.removeEventListener("message", onWindow);
      port1.close();
      Reflect.deleteProperty(frame, "contentWindow");
    });
    window.top!.postMessage({ type: EMBED_ACTION, key, src }, origin, [port2]);
  }
  return { connect, disconnect };
}
