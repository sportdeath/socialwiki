import type { HostAdapter, PeripheralsService } from "../shared";
import { installViewer, requireViewerActivation, showViewer } from "./viewer";

declare global {
  interface Window {
    /** Opens an external HTTPS embed after confirmation. Resolves when the viewer closes. */
    openEmbed?(url: string): Promise<void>;
  }
}

// An iframe inside an app inherits its sandbox. Load the provider in a
// separate host dialog so it can use its own origin while the app stays opaque.
function embedFrame(url: URL) {
  // The policy belongs to a script-free wrapper so it applies only to this
  // embed, including redirects. A provider must never navigate onto our origin.
  const wrapper = document.implementation.createHTMLDocument("External content");
  const policy = wrapper.createElement("meta");
  policy.httpEquiv = "Content-Security-Policy";
  policy.content = `default-src 'none'; frame-src ${url.origin}; style-src 'unsafe-inline'`;
  wrapper.head.append(policy);

  const content = wrapper.createElement("iframe");
  content.title = `Content from ${url.host}`;
  content.sandbox.add("allow-scripts", "allow-same-origin");
  content.allow = "fullscreen; gamepad 'none'";
  content.setAttribute("credentialless", "");
  content.referrerPolicy = "strict-origin";
  content.style.cssText = "position: absolute; inset: 0; width: 100%; height: 100%; border: none";
  content.src = url.href;
  wrapper.body.append(content);

  const frame = document.createElement("iframe");
  frame.title = "External content";
  frame.srcdoc = "<!doctype html>" + wrapper.documentElement.outerHTML;
  return frame;
}

export function createEmbedAdapter(): HostAdapter {
  return {
    features: { embed: true },
    prepare(method, args) {
      if (method !== "open" || args.length !== 1 || typeof args[0] !== "string") {
        throw new TypeError("Expected an embed URL.");
      }
      const url = new URL(args[0]);
      // Exclude wildcards and policy delimiters before using the host in frame-src.
      if (url.protocol !== "https:" || url.username || url.password || url.origin === location.origin ||
          url.hostname.length > 253 || !/^[a-z0-9.-]+$/.test(url.hostname)) {
        throw new TypeError("Expected an external HTTPS embed URL.");
      }
      requireViewerActivation();
      return {
        permissions: [{ capability: "embed", label: "external content",
          action: `show content from ${url.host}`, singleUse: true }],
        start(update) {
          // Browsers do not reliably announce when a provider refuses framing.
          const link = document.createElement("a");
          link.href = url.href;
          link.target = "_blank";
          link.rel = "noopener";
          link.referrerPolicy = "strict-origin";
          link.textContent = `Open ${url.host} in a new tab`;
          return showViewer(embedFrame(url), update, link);
        },
      };
    },
  };
}

export function installEmbed(service: PeripheralsService) {
  installViewer(service, "embed", "openEmbed");
}
