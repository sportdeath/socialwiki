import { ref, computed, defineComponent, nextTick, onMounted, watch, useTemplateRef } from "vue";
import { useGraffitiDiscover } from "@graffiti-garden/wrapper-vue";
import {
    normalizeSiteVersions,
    siteVersionsSchema,
    sortSiteVersions,
    type SiteVersionObject,
} from "../../utils/site-versions";
import DialogFrame from "../../utils/DialogFrame/main";
import { siteChannels } from "../../utils/site-channel";
type Props = {
    modelValue: boolean;
    siteName: string;
    sourceSiteName: string;
    baseDocument: string | null;
    publishing: boolean;
    emptySource: boolean;
};
type Emit = {
    (event: "publish", siteName: string, summary: string,
        versions: SiteVersionObject[]): void;
    (event: "update:modelValue", value: boolean): void;
};
function setupPublishDialog(props: Props, { emit }: { emit: Emit }) {
    const open = computed({
        get: () => props.modelValue,
        set: (value: boolean) => emit("update:modelValue", value),
    });
    const publishSummaryInput = useTemplateRef<HTMLInputElement>(
        "publishSummaryInput",
    );
    const publishDialogSiteName = ref(props.siteName);
    const publishDialogSummary = ref(
        props.sourceSiteName ? `Duplicated from ${props.sourceSiteName}` : "",
    );
    const publishAudienceConfirmed = ref(false);
    const emptyConfirmed = ref(false);
    const confirmed = computed(() =>
        publishAudienceConfirmed.value && (!props.emptySource || emptyConfirmed.value),
    );
    const checkingVersions = ref(false);
    const normalizedPublishSiteName = computed(() =>
        publishDialogSiteName.value.trim(),
    );
    const normalizedPublishSummary = computed(() =>
        publishDialogSummary.value.trim(),
    );
    const { objects: publishedVersions, error: discoveryError, isFirstPoll, poll } =
        useGraffitiDiscover(
            () => normalizedPublishSiteName.value
                ? siteChannels(normalizedPublishSiteName.value) : [],
            () => siteVersionsSchema(normalizedPublishSiteName.value),
        );
    const versions = computed(() => sortSiteVersions(
        normalizeSiteVersions(publishedVersions.value, normalizedPublishSiteName.value),
    ));
    const latest = computed(() => versions.value[0]);
    const conflict = computed(() => {
        if (isFirstPoll.value || props.baseDocument === null) return false;
        if (props.sourceSiteName || normalizedPublishSiteName.value !== props.siteName) return false;
        return (latest.value?.value.document ?? "") !== props.baseDocument;
    });
    const previewSiteName = ref(normalizedPublishSiteName.value);
    const previewStatus = ref<"loading" | "ok" | "not-found" | "error">("loading");
    watch(normalizedPublishSiteName, (name, _previousName, onCleanup) => {
        previewSiteName.value = "";
        previewStatus.value = "loading";
        if (!name) return;
        const timeout = window.setTimeout(() => { previewSiteName.value = name; }, 250);
        onCleanup(() => window.clearTimeout(timeout));
    });
    const previewShowsSite = computed(() =>
        previewSiteName.value === normalizedPublishSiteName.value && previewStatus.value === "ok",
    );
    const publishSiteHref = computed(
        () => `#/v?/${normalizedPublishSiteName.value}`,
    );
    // The author confirms the destination and revision they saw before the final poll.
    watch([
        normalizedPublishSiteName,
        previewShowsSite,
        conflict,
        () => latest.value?.url,
        () => props.emptySource,
    ], () => {
        publishAudienceConfirmed.value = false;
        emptyConfirmed.value = false;
    }, { flush: "sync" });

    onMounted(async () => {
        await nextTick();
        publishSummaryInput.value?.focus();
    });
    function cancelPublishDialog() {
        publishAudienceConfirmed.value = false;
        if (!props.publishing) open.value = false;
    }
    function selectAllPublishSiteName(event: FocusEvent | MouseEvent) {
        const target = event.currentTarget;
        if (!(target instanceof HTMLInputElement)) return;
        target.select();
        target.setSelectionRange(0, target.value.length);
    }

    function onPreviewOutput(event: CustomEvent<unknown>) {
        event.preventDefault();
        if ((event.currentTarget as HTMLElement).getAttribute("src") !== previewSiteName.value) return;
        if (typeof event.detail !== "object" || event.detail === null) return;
        const status = (event.detail as { status?: unknown }).status;
        if (status === "loading" || status === "ok" || status === "not-found" || status === "error") {
            previewStatus.value = status;
        }
    }

    async function submitPublishDialog() {
        if (props.publishing || checkingVersions.value || !confirmed.value) return;
        checkingVersions.value = true;
        try {
            await poll();
            if (!open.value || isFirstPoll.value || discoveryError.value || !confirmed.value) return;
            emit("publish", normalizedPublishSiteName.value, normalizedPublishSummary.value, versions.value);
        } finally {
            checkingVersions.value = false;
        }
    }
    return {
        open,
        publishDialogSiteName,
        publishDialogSummary,
        publishAudienceConfirmed,
        emptyConfirmed,
        checkingVersions,
        conflict,
        latest,
        normalizedPublishSiteName,
        publishSiteHref,
        previewShowsSite,
        previewSiteName,
        discoveryError,
        cancelPublishDialog,
        selectAllPublishSiteName,
        onPreviewOutput,
        submitPublishDialog,
    };
}

export default defineComponent({
    template: "#publish-dialog-template",
    components: { DialogFrame },
    props: {
        modelValue: { type: Boolean, required: true },
        siteName: { type: String, required: true },
        sourceSiteName: { type: String, default: "" },
        baseDocument: { type: String, default: null },
        publishing: { type: Boolean, required: true },
        emptySource: { type: Boolean, default: false },
    },
    emits: ["publish", "update:modelValue"],
    setup: setupPublishDialog,
});
