import type { PeripheralSession, PeripheralSink, PeripheralsService } from "../shared";
import { restoreError } from "./errors";
import { expose } from "./events";

export function requireViewerActivation() {
  if (navigator.userActivation?.isActive === false) {
    throw new DOMException("Open the viewer from a click.", "InvalidStateError");
  }
}

export function installViewer(service: PeripheralsService, capability: "embed" | "xr", name: "openEmbed" | "openXR") {
  if (!service.features[capability]) return;
  expose(window, name, (content: string) => new Promise<void>((resolve, reject) => {
    requireViewerActivation();
    service.start({ source: [], capability, method: "open", args: [content] }, event => {
      if (event.type === "end") resolve();
      if (event.type === "error") reject(restoreError(event));
    });
  }));
}

/** The adapter sets the frame's policy before the host displays it. */
export function showViewer(frame: HTMLIFrameElement, update: PeripheralSink, link?: HTMLAnchorElement): PeripheralSession {
  const dialog = document.createElement("dialog");
  dialog.setAttribute("aria-label", frame.title);
  dialog.style.cssText = `
    color-scheme: light dark; font: 15px system-ui; width: min(94vw, 70rem);
    padding: 0; border: 1px solid GrayText; border-radius: .5rem;
  `;
  const header = document.createElement("header");
  header.style.cssText = `
    display: flex; align-items: center; justify-content: space-between;
    gap: 1rem; padding: .5rem 1rem; overflow-wrap: anywhere;
  `;
  const close = document.createElement("button");
  close.textContent = "Close";
  close.setAttribute("aria-label", "Close " + frame.title);
  close.style.cssText = "font: inherit; padding: .35rem .75rem; cursor: pointer";
  close.autofocus = true;
  close.onclick = () => dialog.close();
  dialog.onclose = () => update({ type: "end" });
  header.append(link ?? frame.title, close);

  frame.style.cssText = "display: block; width: 100%; height: 75dvh; border: none";
  // Navigating the viewer itself ends its grant.
  let loaded = false;
  frame.onload = () => {
    if (loaded) dialog.close();
    loaded = true;
  };
  dialog.append(header, frame);
  document.body.append(dialog);
  try { dialog.showModal(); }
  catch (error) { dialog.remove(); throw error; }
  return { stop() { dialog.close(); dialog.remove(); } };
}
