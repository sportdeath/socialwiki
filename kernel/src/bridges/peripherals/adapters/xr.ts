import type { HostAdapter, PeripheralsService } from "../shared";
import { installViewer, showViewer } from "./viewer";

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
          const frame = document.createElement("iframe");
          frame.title = "XR viewer";
          frame.sandbox.add("allow-scripts");
          frame.allow = "xr-spatial-tracking; gamepad 'none'";
          frame.setAttribute("credentialless", "");
          frame.referrerPolicy = "no-referrer";
          frame.srcdoc = `<!doctype html><meta http-equiv="Content-Security-Policy" content="frame-src 'none'; object-src 'none'">${srcdoc}`;
          const session = showViewer(frame, update);
          // Policy is captured on navigation. A later document must not inherit it.
          frame.allow = "xr-spatial-tracking 'none'; gamepad 'none'";
          return session;
        },
      };
    },
  };
}

export function installXR(service: PeripheralsService) {
  installViewer(service, "xr", "openXR");
}
