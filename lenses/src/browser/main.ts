import { GraffitiPlugin } from "@graffiti-garden/wrapper-vue";
import { createApp } from "vue";
import AddressBar from "./AddressBar/main";
import SettingsDialog from "./SettingsDialog/main";
import {
    computed,
    onBeforeUnmount,
    onMounted,
    onUnmounted,
    ref,
} from "vue";
import {
    useGraffiti,
    useGraffitiSession,
} from "@graffiti-garden/wrapper-vue";
import { useLensSources } from "./lens-resolver";
import { useBrowserHistory } from "./browser-history";
import { browserAddress, readBrowserAddress } from "../utils/browser-route";
import type { GovernanceLens } from "../utils/lenses";
import {
    applyDocumentMetadata,
    isDocumentMetadata,
} from "../../../kernel/src/bridges/document-metadata/shared";

function setup() {
    const { composeQuery, parseAddress } = window.route;

    const graffiti = useGraffiti();
    const session = useGraffitiSession();

    // The browser owns lens selection. Its resolver provides the selected View
    // lens to nested transclusions; Edit and History are loaded directly below.
    const lensSources = useLensSources(graffiti, () => session.value);
    const lensDiscoveryError = lensSources.error;
    const lensDiscoveryLoading = lensSources.isFirstPoll;
    const lensRevision = lensSources.revision;
    window.handleDocumentResolution(lensSources.resolveDocument);

    const lens = ref<GovernanceLens>("v");
    const lensParams = ref<URLSearchParams | undefined>(undefined);
    const siteAddress = ref<string | undefined>(undefined);
    const browserHistory = useBrowserHistory(siteAddress);
    const routeReady = ref(false);
    // The latest document produced by View or History. Any route change
    // invalidates it until the active lens reports its new output.
    const srcdoc = ref<string | null>(null);
    const showSettingsDialog = ref(false);
    const navOpen = ref(true);
    const isSmall = ref(false);
    const mq = window.matchMedia("(min-width: 700px)");
    const lensQuery = computed(() =>
        composeQuery(lensParams.value, siteAddress.value),
    );
    // View passes the site's public address through to its document. Edit and
    // History consume their own page name and receive the site as their query.
    const lensRoute = computed(() => composeQuery(undefined, lens.value === "v"
        ? browserAddress("v", parseAddress(siteAddress.value).name, lensParams.value)
        : lens.value === "e" ? "edit" : "history"));
    const lensSource = computed(() => lens.value === "v" ? lensQuery.value
        : browserAddress(lens.value, siteAddress.value, lensParams.value));

    function syncNav() {
        isSmall.value = !mq.matches;
        navOpen.value = mq.matches;
    }

    function openSettingsDialog() {
        showSettingsDialog.value = true;
        isDropdownOpen.value = false;
    }

    function openPermissions() {
        isDropdownOpen.value = false;
        if (isSmall.value) navOpen.value = false;
        void window.showPermissions().catch((error: unknown) => {
            console.error("Could not open permissions", error);
        });
    }

    function closeSettingsDialog() {
        showSettingsDialog.value = false;
    }

    function applyAddress(address: string) {
        const { lens: name, site: nestedAddress, params, canonical } = readBrowserAddress(address);
        if (address !== canonical) {
            window.navigate(composeQuery(undefined, canonical), { replace: true });
            return;
        }

        const { name: nextSiteName } = parseAddress(nestedAddress);
        const { name: currentSiteName } = parseAddress(siteAddress.value);
        const didDocumentChange =
            name !== lens.value ||
            nextSiteName !== currentSiteName ||
            (params?.toString() ?? "") !== (lensParams.value?.toString() ?? "");
        if (didDocumentChange) {
            // A new lens, lens configuration, or site invalidates the retained
            // output. The site's own query does not: View updates that state
            // without reloading or re-emitting the same source document.
            srcdoc.value = null;
            applyDocumentMetadata({ title: "", icon: null },
                nextSiteName || "Social.Wiki");
        }

        lens.value = name;
        lensParams.value = params;
        siteAddress.value = nestedAddress;
        routeReady.value = true;
    }

    function syncAddress() {
        applyAddress(window.address ?? "");
        syncNav();
    }

    window.addEventListener("querychange", syncAddress);
    if (window.address !== undefined) syncAddress();

    const loggingIn = ref(false);
    function login() {
        loggingIn.value = true;
        graffiti.login().finally(() => {
            loggingIn.value = false;
        });
    }

    // Keep the active lens's document so Edit can start from exactly what View or
    // History is displaying. Direct lenses use srcdoc for their own source, so
    // their output must come through the lens-output contract instead.
    function onLensOutput(event: CustomEvent<unknown>) {
        if (typeof event.detail !== "object" || event.detail === null) return;
        const { status, srcdoc: output } = event.detail as Record<string, unknown>;
        if (
            typeof status !== "string" ||
            (output !== undefined && typeof output !== "string")
        ) {
            return;
        }
        srcdoc.value = output ?? null;
    }

    function onLensMetadata(event: CustomEvent<unknown>) {
        if (!isDocumentMetadata(event.detail)) return;
        event.preventDefault();
        const siteName = parseAddress(siteAddress.value).name || "Social.Wiki";
        applyDocumentMetadata(event.detail, siteName);
    }

    onBeforeUnmount(() => {
        window.removeEventListener("querychange", syncAddress);
    });

    const homeRoute = "?/Social.Wiki";
    const viewRoute = computed(() => composeQuery(undefined, browserAddress("v", siteAddress.value)));
    const editRoute = computed(() => {
        // The current publication can be resolved from the clean editor URL.
        if (lens.value === "v" && !lensParams.value?.has("version")) {
            return composeQuery(undefined, browserAddress("e", siteAddress.value));
        }
        // Keep an in-progress draft or the historical source selected by the reader.
        const editParams =
            lens.value === "e"
                ? new URLSearchParams(lensParams.value)
                : new URLSearchParams(
                    srcdoc.value ? { draft: srcdoc.value } : undefined,
                );
        return composeQuery(undefined,
            browserAddress("e", siteAddress.value, editParams)
        );
    });
    const historyRoute = computed(() =>
        composeQuery(
            undefined,
            browserAddress("h", siteAddress.value),
        )
    );

    const isDropdownOpen = ref(false);

    // When input is submitted, the route changes
    // Preserve the current lens when only the site's own query changes.
    function routeForInputAddress(inputAddress: string) {
        // Extract the site name from the input
        const { name: inputSiteName } = parseAddress(inputAddress);
        const { name: currentSiteName } = parseAddress(siteAddress.value);
        if (inputSiteName === currentSiteName) {
            // If the user only changed the query, keep the current lens/params
            // and just update the site address
            return composeQuery(
                undefined,
                browserAddress(lens.value, inputAddress, lensParams.value),
            );
        }

        // Otherwise, navigate to the view lens
        return composeQuery(
            undefined,
            browserAddress("v", inputAddress),
        );
    }

    function navigateToInputAddress(inputAddress: string) {
        window.navigate(routeForInputAddress(inputAddress));
        blurActiveElement();
    }

    // Logic for open and closing navigation
    // mount, or route change sync the nav state
    onMounted(() => {
        syncNav();
        mq.addEventListener("change", syncNav);
    });
    onUnmounted(() => {
        mq.removeEventListener("change", syncNav);
    });

    function blurActiveElement() {
        (document.activeElement as HTMLElement | null)?.blur();
    }

    function onBackdropClick() {
        closeSettingsDialog();
        syncNav();
        blurActiveElement();
    }

    return {
        browserHistory,
        lensSource,
        editRoute,
        historyRoute,
        homeRoute,
        isDropdownOpen,
        isSmall,
        lens,
        lensDiscoveryError,
        lensDiscoveryLoading,
        lensRevision,
        lensRoute,
        lensSources,
        loggingIn,
        login,
        navOpen,
        navigateToInputAddress,
        onBackdropClick,
        onLensOutput,
        onLensMetadata,
        openPermissions,
        openSettingsDialog,
        routeForInputAddress,
        routeReady,
        session,
        showSettingsDialog,
        siteAddress,
        srcdoc,
        viewRoute,
    };
}

createApp({
    template: "#browser-template",
    components: { AddressBar, SettingsDialog },
    setup,
}).use(GraffitiPlugin, { graffiti: new window.Graffiti() }).mount("#app");
