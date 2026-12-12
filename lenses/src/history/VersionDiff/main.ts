import { computed, defineComponent, ref, shallowRef, watch, type PropType } from "vue";
import { useGraffiti } from "@graffiti-garden/wrapper-vue";
import type { Change } from "@codemirror/merge";
import type { SiteVersionObject } from "../../utils/site-versions";

type Part = { tag: "span" | "ins" | "del"; text: string };
const identical = "The source is identical.";

// Render the published HTML as text. Only these three tags become elements.
function diffParts(before: string, after: string, changes: readonly Change[]) {
  const parts: Part[] = [];
  let offset = 0;
  for (const { fromA, toA, fromB, toB } of changes) {
    if (offset < fromA) parts.push({ tag: "span", text: before.slice(offset, fromA) });
    if (fromA < toA) parts.push({ tag: "del", text: before.slice(fromA, toA) });
    if (fromB < toB) parts.push({ tag: "ins", text: after.slice(fromB, toB) });
    offset = toA;
  }
  if (offset < before.length) parts.push({ tag: "span", text: before.slice(offset) });
  return parts;
}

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
    // History is newest first. Compare with the latest other revision by default.
    const others = computed(() =>
      props.versions.filter(version => version.url !== props.version.url));
    const target = computed(() =>
      others.value.find(version => version.url === targetUrl.value) ?? others.value[0]);
    const targetIsOlder = computed(() =>
      props.versions.indexOf(target.value) > props.versions.indexOf(props.version));
    const comparison = shallowRef<string | Part[] | null>(null);

    async function readSource(document: string) {
      const media = await graffiti.getMedia(document, { types: ["text/html"] });
      return media.data.text();
    }

    watch(
      [open, () => props.version.value.document, () => target.value?.value.document, targetIsOlder],
      async ([expanded, selected, other, older], _previous, onCleanup) => {
        if (!expanded || !other) {
          comparison.value = null;
          return;
        }
        if (selected === other) {
          comparison.value = identical;
          return;
        }

        let current = true;
        onCleanup(() => { current = false; });
        comparison.value = "Loading comparison…";
        try {
          const [from, to] = older ? [other, selected] : [selected, other];
          const [before, after, { presentableDiff }] = await Promise.all([
            readSource(from), readSource(to), import("@codemirror/merge"),
          ]);
          if (!current) return;
          comparison.value = before === after ? identical
            : diffParts(before, after, presentableDiff(before, after, { timeout: 200 }));
        } catch (error) {
          if (current) comparison.value = `Could not compare these versions. ${String(error)}`;
        }
      },
    );
    return { open, others, target, targetUrl, targetIsOlder, comparison };
  },
});
