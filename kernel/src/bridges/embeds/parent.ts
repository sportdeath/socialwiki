import type { EventsParent } from "../events/parent";
import type { SetEmbeds } from "./child";
import { EMBEDS, isLayerList } from "./frames";
import { createEmbedHost } from "./host";
import { SCROLL } from "./scroll";

export function installEmbedsParent(iframe: HTMLIFrameElement, events: EventsParent, forward?: SetEmbeds) {
  let host: ReturnType<typeof createEmbedHost> | undefined;
  const stop = events.listen(event => {
    if (event.type !== EMBEDS) return;
    event.preventDefault();
    if (!isLayerList(event.detail)) return;
    if (forward) forward(iframe, event.detail, delta => events.send(SCROLL, delta));
    else if (window.top === window) {
      host ??= createEmbedHost(iframe, delta => events.send(SCROLL, delta));
      host.render(event.detail);
    }
  });
  let loaded = false;
  function onLoad() {
    if (loaded) destroy();
    loaded = true;
  }
  iframe.addEventListener("load", onLoad);
  function destroy() {
    iframe.removeEventListener("load", onLoad);
    stop();
    forward?.(iframe, []);
    host?.destroy();
  }
  return destroy;
}
