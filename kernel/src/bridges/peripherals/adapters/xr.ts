import type { HostAdapter, PeripheralsService } from "../shared";
import { restoreError } from "./errors";
import { expose } from "./events";

declare global {
  interface Window {
    /** Open standalone HTML in a one-use XR viewer. Resolves when the viewer closes. */
    openXR?(srcdoc: string): Promise<void>;
  }
}

// XRSession and rendering contexts belong to their document. Keep native inline
// sessions in place and delegate tracking only to this isolated viewer.
export function createXRAdapter(): HostAdapter {
  const api = (navigator as Navigator & { xr?: { requestSession?: unknown } }).xr;
  const policy = (document as Document & { featurePolicy?: { allowsFeature(name: string): boolean } }).featurePolicy;
  const xr = typeof api?.requestSession === "function" && policy?.allowsFeature("xr-spatial-tracking") !== false;
  return {
    features: { xr },
    prepare(method, args) {
      const [srcdoc] = args;
      if (!xr || method !== "open" || args.length !== 1 || typeof srcdoc !== "string" || !srcdoc.trim()) {
        throw new TypeError("Expected standalone XR viewer HTML.");
      }
      return {
        permissions: [{ capability: "xr", label: "XR viewer with spatial tracking", singleUse: true }],
        start(update) {
          const dialog = document.createElement("dialog");
          dialog.setAttribute("aria-label", "XR viewer");
          const close = document.createElement("button");
          close.textContent = "Close XR viewer";
          close.onclick = () => dialog.close();
          dialog.onclose = () => update({ type: "end" });

          const frame = document.createElement("iframe");
          frame.title = "XR content";
          frame.style.cssText = "display:block;width:85vw;height:75dvh;border:none;margin-top:0.5rem";
          frame.sandbox.add("allow-scripts");
          frame.allow = "xr-spatial-tracking; gamepad 'none'";
          frame.setAttribute("credentialless", "");
          frame.referrerPolicy = "no-referrer";
          frame.srcdoc = `<!doctype html><meta http-equiv="Content-Security-Policy" content="frame-src 'none'; object-src 'none'">${srcdoc}`;
          let loaded = false;
          frame.onload = () => {
            if (loaded) dialog.close();
            loaded = true;
          };
          dialog.append(close, frame);
          document.body.append(dialog);
          // Policy is captured on navigation. A later document must not inherit it.
          frame.allow = "xr-spatial-tracking 'none'; gamepad 'none'";
          try { dialog.showModal(); }
          catch (error) { dialog.remove(); throw error; }
          return { stop() { dialog.remove(); } };
        },
      };
    },
  };
}

export function installXR(service: PeripheralsService) {
  if (!service.features.xr) return;
  expose(window, "openXR", (srcdoc: string) => new Promise<void>((resolve, reject) => {
    if (navigator.userActivation?.isActive === false) throw new DOMException("Open XR from a click.", "InvalidStateError");
    service.start({ source: [], capability: "xr", method: "open", args: [srcdoc] }, event => {
      if (event.type === "end") resolve();
      if (event.type === "error") reject(restoreError(event));
    });
  }));
}
