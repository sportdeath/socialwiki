import { computed, createApp, onScopeDispose, ref, watch } from "vue";
import {
  GraffitiPlugin,
  useGraffiti,
  useGraffitiDiscover,
} from "@graffiti-garden/wrapper-vue";
import type { TranscludeElement } from "../../../kernel/src/transclude/element";
import { useLensOutput } from "../utils/lens-output";
import { lensesUrl } from "../utils/locator";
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
  followMetadata,
} from "../../../kernel/src/bridges/document-metadata/shared";
import {
  ErrorPage,
  LoadingPage,
  NoSiteSelected,
  SiteNotFound,
} from "../utils/status-pages";

const { parseAddress } = window.route;

const initUrl = new URL("init.js", lensesUrl).href;

function setup() {
  const publish = useLensOutput();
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

  // The lens owns output, metadata and routing. Pass other supplied tools
  // through to the displayed document, preserving upstream requirements.
  const local = new Set(["receiveMetadata", "receiveOutput", "navigate", "resolveDocument", "traverseHistory"]);
  watch([transclude, () => displayed.value.id], ([child], _, cleanup) => {
    if (!child) return;
    const stopMetadata = followMetadata(window.tools, child, () => displayedSiteName.value || "Social.Wiki");
    const stopTools = window.tools.watch({}, (tool, { via }) => {
      if (via !== parent || local.has(tool.name)) return;
      return child.provideTool(tool, { requirePermission: false });
    });
    cleanup(() => { stopTools(); stopMetadata(); });
  }, { flush: "post" });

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
        publish("not-found");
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
          publish("error");
          showDocument(
            ErrorPage(`Could not check site data: ${error.message}. Retrying…`),
            "discovery-error",
          );
        } else {
          publish("loading");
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
      publish("loading");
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
          publish("not-found");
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

      publish("ok", html);
      showDocument(html, id);
      siteQuery.value = parseAddress(renderedAddress).query;
    } catch (error) {
      if (renderVersion !== activeRenderVersion) return;
      publish("error");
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

  return { transclude, displayedSiteName, siteQuery, displayed };
}

createApp({ template: "#app-template", setup })
  .use(GraffitiPlugin, { graffiti: new window.Graffiti() })
  .mount("#app");
