import { computed, defineComponent, ref, watch, type PropType } from "vue";
import { useGraffiti } from "@graffiti-garden/wrapper-vue";
import type { SiteVersionObject } from "../../utils/site-versions";

type Part = { tag: "span" | "ins" | "del"; text: string };

export default defineComponent({
  template: "#version-diff-template",
  props: {
    version: { type: Object as PropType<SiteVersionObject>, required: true },
    versions: { type: Array as PropType<SiteVersionObject[]>, required: true },
  },
  setup(props) {
    const graffiti = useGraffiti();
    const open = ref(false);
    const targetUrl = ref("");
    const target = computed(() => props.versions.find(v => v.url === targetUrl.value) ?? props.versions[0]);
    watch(target, version => {
      if (targetUrl.value && targetUrl.value !== version?.url) targetUrl.value = "";
    });
    const parts = ref<Part[]>([]);
    const status = ref("");

    async function readSource(document: string) {
      const media = await graffiti.getMedia(document, { types: ["text/html"] });
      return media.data.text();
    }

    watch([open, () => props.version.value.document, () => target.value?.value.document],
      async ([expanded, from, to], _previous, onCleanup) => {
        parts.value = [];
        if (!expanded || !to) return;
        status.value = "The source is identical.";
        if (from === to) return;

        let current = true;
        onCleanup(() => { current = false; });
        status.value = "Loading comparison…";
        try {
          const [before, after, { presentableDiff }] = await Promise.all([
            readSource(from), readSource(to), import("@codemirror/merge"),
          ]);
          if (!current) return;
          if (before === after) {
            status.value = "The source is identical.";
            return;
          }
          const result: Part[] = [];
          let offset = 0;
          for (const { fromA, toA, fromB, toB } of presentableDiff(before, after, { timeout: 200 })) {
            if (offset < fromA) result.push({ tag: "span", text: before.slice(offset, fromA) });
            if (fromA < toA) result.push({ tag: "del", text: before.slice(fromA, toA) });
            if (fromB < toB) result.push({ tag: "ins", text: after.slice(fromB, toB) });
            offset = toA;
          }
          if (offset < before.length) result.push({ tag: "span", text: before.slice(offset) });
          parts.value = result;
          status.value = "";
        } catch (error) {
          if (current) status.value = `Could not compare these versions: ${String(error)}`;
        }
      },
    );
    return { open, targetUrl, parts, status };
  },
});
