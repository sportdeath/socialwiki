import type { ParentBridgeEndpointInstaller } from "../bridges/parent";
import type { NavigableTransclude } from "../bridges/navigation/shared";
import type { ResolvedDocument } from "../bridges/resolution/shared";
import { LoadingPage, ErrorPage } from "../status-pages";

/** The state and resources tied to the current physical iframe. */
type DisplayedFrame = {
  iframe: HTMLIFrameElement;
  bridges: ReturnType<ParentBridgeEndpointInstaller>;
  blobUrl: string | null;
  srcdoc: string;
};

/**
 * Owns the iframe used by one <sw-transclude> element.
 *
 * The <sw-transclude> element (see ./element.ts) decides which document
 * should be displayed. This class handles the mechanics of displaying it:
 * - replace the iframe when the document changes;
 * - reuse the current iframe when only its query changes;
 * - show a loading page during replacement; and
 * - connect and destroy the iframe's bridges.
 */
export class TranscludeFrame {
  readonly #host: NavigableTransclude;
  readonly #installParentBridgeEndpoints: ParentBridgeEndpointInstaller;
  readonly #onEvent: (event: CustomEvent<unknown>) => void;
  readonly #runtimeSource: Promise<string>;
  readonly #shadow: ShadowRoot;
  readonly #loadingIframe = document.createElement("iframe");
  #displayedFrame: DisplayedFrame | null = null;
  #route: string | undefined;
  #generation = 0;

  constructor(
    host: NavigableTransclude,
    installParentBridgeEndpoints: ParentBridgeEndpointInstaller,
    onEvent: (event: CustomEvent<unknown>) => void,
    runtimeSource: Promise<string>,
  ) {
    this.#host = host;
    this.#installParentBridgeEndpoints = installParentBridgeEndpoints;
    this.#onEvent = onEvent;
    this.#runtimeSource = runtimeSource;
    // Expose nested frames to browser testing and inspection tools. The iframe
    // sandbox, not the shadow root, isolates each document's live DOM.
    this.#shadow = host.attachShadow({ mode: "open" });

    const style = document.createElement("style");
    style.textContent = `
      iframe { position: absolute; inset: 0; width: 100% !important; height: 100% !important; border: none; }
      .redirect-notice {
        position: absolute; inset: 0 0 auto; z-index: 2;
        display: flex; align-items: center; flex-wrap: wrap; gap: .5rem; padding: .5rem;
        background: Canvas; color: CanvasText; border-bottom: 1px solid;
        font: 1rem system-ui;
      }
      .redirect-notice span {
        flex: 1 1 12rem; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
      }
      :host {
        position: relative;
        display: block;
        width: 100%;
        height: 150px;
        /* Let autosize make a flex item shorter than its default height. */
        min-height: 0;
        overflow: clip;
      }
    `;

    // Keep a status page visible while the next document loads instead of
    // showing stale content or about:blank.
    this.#loadingIframe.title = "Social.Wiki Loading";
    this.#loadingIframe.srcdoc = LoadingPage;
    this.#loadingIframe.style.zIndex = "1";
    this.#shadow.append(style, this.#loadingIframe);
  }

  disconnect() {
    this.showLoading();
  }

  /** Stops the current document and shows the loading page. */
  showLoading() {
    this.#generation++;
    this.#disposeFrame();
    if (this.#loadingIframe.srcdoc !== LoadingPage) this.#loadingIframe.srcdoc = LoadingPage;
    this.#loadingIframe.style.removeProperty("visibility");
  }

  render(next: ResolvedDocument) {
    // An address change can resolve to the same lens HTML with a new query.
    // Preserve that lens instance; only changed HTML requires a new iframe.
    if (this.#displayedFrame?.srcdoc === next.srcdoc) {
      this.#displayedFrame.bridges.setQuery(next.query);
      return;
    }

    void this.#replaceFrame(next);
  }

  setRoute(route?: string) {
    this.#route = route;
    this.#displayedFrame?.bridges.setRoute(route);
  }

  send(eventName: string, payload?: unknown) {
    this.#displayedFrame?.bridges.send(eventName, payload);
  }

  async #replaceFrame(next: ResolvedDocument) {
    this.showLoading();

    const iframe = createIframe();
    iframe.title = this.#host.getAttribute("aria-label") ||
      this.#host.getAttribute("name") ||
      this.#host.getAttribute("src") || iframe.title;
    const generation = this.#generation;
    let srcdoc = next.srcdoc;
    try {
      const preparation = this.#installParentBridgeEndpoints.prepareFrame?.(iframe, this.#host);
      // Bridges may need bootstrap data before the child's scripts execute.
      if (preparation) await preparation;
      if (generation !== this.#generation) return;

      const document = new DOMParser().parseFromString(srcdoc, "text/html");
      const script = document.querySelector<HTMLScriptElement>(
        'script[src="https://social.wiki/init.js"]',
      );
      if (script) {
        script.removeAttribute("src");
        script.text = await this.#runtimeSource;
        if (generation !== this.#generation) return;
        srcdoc = (document.doctype ? "<!doctype html>" : "") + document.documentElement.outerHTML;
      }
    } catch (error) {
      if (generation === this.#generation) this.#loadingIframe.srcdoc = ErrorPage(String(error));
      return;
    }

    // WebKit needs a blob URL at the top level to avoid deeply nested srcdoc
    // frames. Other browsers can use srcdoc, including embedded previews that
    // cannot load sandboxed blob frames.
    const useBlob = window.top === window && window.origin !== "null" &&
      useBlobForRootFrame(navigator.userAgent);
    const blobUrl = useBlob
      ? URL.createObjectURL(new Blob([srcdoc], { type: "text/html" }))
      : null;
    // Safari before version 27 rejects deeply nested about:srcdoc documents
    // as prohibited self-references (WebKit bug 305276). Once a nested frame
    // uses a sandboxed data URL, keep its descendants on data URLs as well.
    // Only WebKit needs this fallback. Its data: frames are not secure contexts,
    // so APIs such as crypto.subtle and crypto.randomUUID are unavailable there.
    // https://bugs.webkit.org/show_bug.cgi?id=305276
    // https://github.com/whatwg/html/issues/12091
    const dataUrl = useDataUrlForNestedFrame(window.location.href, navigator.userAgent)
      ? `data:text/html;charset=utf-8,${encodeURIComponent(srcdoc)}`
      : null;

    iframe.addEventListener(
      "load",
      () => {
        const displayedFrame = this.#displayedFrame;
        if (displayedFrame?.iframe !== iframe) return;

        // Keep the reusable status document laid out so Safari does not
        // reconstruct it later with a stale or zero-width viewport.
        this.#loadingIframe.style.visibility = "hidden";
      },
      { once: true },
    );
    // Set the source before appending so the first load is the target rather
    // than the initial about:blank document.
    if (blobUrl) iframe.src = blobUrl;
    else if (dataUrl) iframe.src = dataUrl;
    else iframe.srcdoc = srcdoc;
    this.#shadow.append(iframe);

    const bridges = this.#installParentBridgeEndpoints(
      this.#host,
      iframe,
      this.#onEvent,
    );
    this.#displayedFrame = {
      iframe,
      bridges,
      blobUrl,
      srcdoc: next.srcdoc,
    };
    bridges.setRoute(this.#route);
    bridges.setQuery(next.query);
  }

  #disposeFrame() {
    if (!this.#displayedFrame) return;
    void this.#displayedFrame.bridges.destroy();
    this.#displayedFrame.iframe.remove();
    if (this.#displayedFrame.blobUrl) {
      URL.revokeObjectURL(this.#displayedFrame.blobUrl);
    }
    this.#displayedFrame = null;
  }
}

export function useDataUrlForNestedFrame(parentUrl: string, userAgent: string): boolean {
  return /^(about:srcdoc|data:)/.test(parentUrl) &&
    isWebKit(userAgent);
}

export function useBlobForRootFrame(userAgent: string): boolean {
  // These iOS browser shells can download a blob iframe instead of loading it.
  const iosBrowserWithBlobDownload = /\b(?:iPhone|iPad|iPod)\b/.test(userAgent) &&
    /\b(?:FxiOS|DuckDuckGo|Ddg)\//i.test(userAgent);
  return isWebKit(userAgent) && !iosBrowserWithBlobDownload;
}

function isWebKit(userAgent: string): boolean {
  // Chromium's UA also contains AppleWebKit. CriOS/EdgiOS on iOS use WebKit.
  return /AppleWebKit\//.test(userAgent) &&
    !/(?:Chrome|Chromium|Edg|OPR)\//.test(userAgent);
}

function createIframe() {
  const iframe = document.createElement("iframe");
  iframe.title = "Social.Wiki Frame";
  // Hidden replacement frames must be eager. Some browsers never load them
  // lazily, which would leave the loading page visible forever.
  iframe.loading = "eager";
  iframe.sandbox.add(
    // Lenses need these capabilities, but intentionally do not receive
    // allow-same-origin or unrestricted top-level navigation.
    "allow-scripts",
    "allow-modals",
    "allow-pointer-lock",
    "allow-downloads",
    "allow-forms",
    // Permit user-initiated new tabs
    "allow-popups",
    // External sites need unsandboxed tabs for normal operation.
    // A new blank tab inherits the document's opaque origin, not the host's origin,
    // so there is no risk to it accessing top-level social.wiki or graffiti credentials.
    "allow-popups-to-escape-sandbox",
  );
  iframe.allow = [
    "fullscreen *",
    "clipboard-read *",
    "clipboard-write *",
    "web-share *",
  ].join("; ");
  return iframe;
}
