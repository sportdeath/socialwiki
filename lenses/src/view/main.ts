import { computed, createApp, onMounted, onScopeDispose, ref, watch } from "vue";
import {
  GraffitiPlugin,
  useGraffiti,
  useGraffitiDiscover,
} from "@graffiti-garden/wrapper-vue";
import type { TranscludeElement } from "../../../kernel/src/transclude/element";
import { lensesUrl } from "../utils/locator";
import RedirectNotice from "../utils/RedirectNotice/main";
import {
  siteStateSchema,
  normalizeSiteVersions,
  pickVersion,
  sortSiteVersions,
} from "../utils/site-versions";
import { sortProtectionHistory } from "../utils/protection";
import { isProtectionObject } from "../utils/schemas";
import { useTrustContext } from "../utils/use-trust-context";
import { siteChannels } from "../utils/site-channel";
import {
  applyDocumentMetadata,
  isDocumentMetadata,
} from "../../../kernel/src/bridges/document-metadata/shared";
import {
  ErrorPage,
  LoadingPage,
  NoSiteSelected,
  SiteNotFound,
} from "../utils/status-pages";

const { parseAddress } = window.route;

const initUrl = new URL("init.js", lensesUrl).href;

// Update the containing document with this lens's status and HTML.
function emitLensOutput(status: string, srcdoc?: string) {
  window.emit("sw-lens-output", { status, srcdoc });
}

function setup() {
  const graffiti = useGraffiti();
  const { sessionReady, trustedEditors, trustError } = useTrustContext();
  const transclude = ref<TranscludeElement | null>(null);
  const displayed = ref({ html: LoadingPage, id: "loading" });
  const displayedSiteName = ref<string>();
  const siteQuery = ref("");
  const requestedAddress = ref(window.address);
  const requestedLensParams = ref(new URLSearchParams(window.params));
  const routeReady = ref(window.address !== undefined);
  const siteName = computed(() => parseAddress(requestedAddress.value).name);
  const { objects, error: siteError, isFirstPoll } = useGraffitiDiscover(
    () => (siteName.value ? siteChannels(siteName.value) : []),
    () => siteStateSchema(siteName.value),
  );

  function showDocument(html: string, id: string) {
    // Rechecking trust after login may select the version already on screen.
    if (displayed.value.id === id && displayed.value.html === html) return;
    displayed.value = { html, id };
  }

  function onChildMetadata(event: CustomEvent<unknown>) {
    if (!isDocumentMetadata(event.detail)) return;
    event.preventDefault();
    applyDocumentMetadata(event.detail, siteName.value || "Social.Wiki");
  }

  onMounted(() => {
    const child = transclude.value;
    if (!child) throw new Error("Missing transclusion");
    // Continue unhandled events across View in both directions. Bridge
    // handlers and listeners can preventDefault() to stop either path.
    child.onUnhandledEvent = (event) => {
      window.emit(event.type, event.detail);
    };
    window.onUnhandledEvent = (event) => {
      child.send(event.type, event.detail);
    };
    // Only View reports which document it resolved. Consume nested lens
    // output so the generic event pass-through does not forward it.
    child.addEventListener("sw-lens-output", (event) => {
      event.preventDefault();
      event.stopPropagation();
    });
  });

  let renderedAddress = "";
  let currentContentKey = "";
  let activeRenderVersion = 0;

  async function renderLens(force = false) {
    if (!routeReady.value) return;
    const address = requestedAddress.value;
    if (!address?.length) {
      if (currentContentKey !== "no-site") {
        applyDocumentMetadata({ title: "", icon: null }, "Social.Wiki");
        activeRenderVersion++;
        currentContentKey = "no-site";
        renderedAddress = "";
        displayedSiteName.value = undefined;
        siteQuery.value = "";
        emitLensOutput("not-found");
        showDocument(NoSiteSelected, "no-site");
      }
      return;
    }
    if (!sessionReady.value) return;

    const { name, query } = parseAddress(address);
    const requestedVersion = requestedLensParams.value.get("version") ?? "";
    // The site or explicit version identifies the document; its query is
    // replaceable state within that document and should not reload it.
    const contentKey = requestedVersion
      ? `version:${requestedVersion}`
      : `site:${name}`;
    const changingSite = contentKey !== currentContentKey;
    if (changingSite) {
      applyDocumentMetadata({ title: "", icon: null }, name || "Social.Wiki");
    }
    displayedSiteName.value = name;
    const editors = trustedEditors.value;
    // A site lookup needs both its first discovery and the trust list.
    // An explicit version URL can be loaded without either.
    if (!requestedVersion && (isFirstPoll.value || !editors)) {
      // Invalidate an earlier selection, but keep the current page mounted
      // while a login/trust update determines whether its version changed.
      activeRenderVersion++;
      if (changingSite) {
        currentContentKey = "";
        renderedAddress = "";
        const error = (isFirstPoll.value ? siteError.value : null) ??
          (!editors ? trustError.value : null);
        if (error) {
          emitLensOutput("error");
          showDocument(
            ErrorPage(`Could not check site data: ${error.message}. Retrying…`),
            "discovery-error",
          );
        } else {
          emitLensOutput("loading");
          showDocument(LoadingPage, "loading");
        }
      }
      return;
    }

    // Avoid work when both the site/version key and its route are unchanged.
    if (!force && address === renderedAddress && contentKey === currentContentKey)
      return;
    // A query-only change belongs to the same document: update its route
    // without fetching HTML or replacing the transcluded child.
    if (!force && contentKey === currentContentKey) {
      renderedAddress = address;
      siteQuery.value = query;
      return;
    }

    renderedAddress = address;
    currentContentKey = contentKey;
    // A newer route may finish first; ignore this render's later results.
    const renderVersion = ++activeRenderVersion;
    if (changingSite) {
      emitLensOutput("loading");
      showDocument(LoadingPage, "loading");
    }

    try {
      let mediaAddress = requestedVersion;
      if (!mediaAddress) {
        if (!editors) return;
        const values = objects.value;
        const siteVersions = sortSiteVersions(
          normalizeSiteVersions(values, name),
        );
        const protectionAnnotations = values
          .filter(isProtectionObject)
          .filter((object) => object.value["site name"] === name);
        const protectionHistory = sortProtectionHistory(
          protectionAnnotations,
          editors,
        );
        const isProtected =
          protectionHistory.at(0)?.value.action === "Protect site";
        const selectedVersion = pickVersion(
          siteVersions,
          editors,
          isProtected,
        );
        if (!selectedVersion) {
          emitLensOutput("not-found");
          showDocument(SiteNotFound(address, initUrl), "not-found");
          return;
        }
        mediaAddress = selectedVersion.value.document;
      }

      const media = await graffiti.getMedia(mediaAddress, {
        types: ["text/html"],
      });
      if (renderVersion !== activeRenderVersion) return;
      const html = await media.data.text();
      if (renderVersion !== activeRenderVersion) return;
      // The child's ID is a hash of its HTML. Changing the content resets
      // its Graffiti permission scope; changing only the query does not.
      const digest = await crypto.subtle.digest(
        "SHA-256",
        new TextEncoder().encode(html),
      );
      if (renderVersion !== activeRenderVersion) return;
      const id = Array.from(new Uint8Array(digest), (byte) =>
        byte.toString(16).padStart(2, "0"),
      ).join("");

      emitLensOutput("ok", html);
      showDocument(html, id);
      siteQuery.value = parseAddress(renderedAddress).query;
    } catch (error) {
      if (renderVersion !== activeRenderVersion) return;
      emitLensOutput("error");
      showDocument(
        ErrorPage(error instanceof Error ? error.message : String(error)),
        "error",
      );
    }
  }

  function onQueryChange() {
    routeReady.value = true;
    requestedAddress.value = window.address;
    requestedLensParams.value = new URLSearchParams(window.params);
  }
  window.addEventListener("querychange", onQueryChange);
  onScopeDispose(() => {
    window.removeEventListener("querychange", onQueryChange);
    activeRenderVersion++;
  });

  watch(
    [objects, trustedEditors],
    () => {
      if (!requestedLensParams.value.get("version")) void renderLens(true);
    },
    { flush: "post" },
  );
  // Connecting a child replays login; watching the session object itself
  // would reload the child and repeat that login indefinitely.
  watch(
    [routeReady, requestedAddress, requestedLensParams, isFirstPoll, siteError, trustError, sessionReady],
    () => void renderLens(),
    { immediate: true, flush: "post" },
  );

  return { transclude, displayedSiteName, siteQuery, displayed, onChildMetadata };
}

createApp({ template: "#app-template", components: { RedirectNotice }, setup })
  .use(GraffitiPlugin, { graffiti: new window.Graffiti() })
  .mount("#app");
