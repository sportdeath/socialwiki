import type { EventsParent } from "../events/parent";
import { TOOLS_READY, type ToolEndpoint } from "./shared";

// Accept one private endpoint from the current child window.
export function installToolsParent(
  events: EventsParent,
  host: HTMLElement,
  iframe: HTMLIFrameElement,
  tools: ToolEndpoint,
) {
  const life = new AbortController();
  const { signal } = life;
  let connected = false,
    loaded = false;
  const stop = events.listen((event) => {
    if (event.type !== TOOLS_READY) return;
    event.preventDefault();
    const port = event.detail;
    if (!(port instanceof MessagePort)) return;
    if (connected || signal.aborted) return port.close();
    connected = true;
    tools.connect(port, host, signal);
  });
  // Self-navigation reuses the same WindowProxy. It cannot inherit a port.
  iframe.addEventListener(
    "load",
    () => {
      if (loaded) life.abort();
      loaded = true;
    },
    { signal },
  );
  return () => {
    stop();
    life.abort();
  };
}
