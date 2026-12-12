import { defineComponent, onScopeDispose, shallowRef, watch, type PropType } from "vue";
import { handleDefaultNavigation } from "../../../../kernel/src/bridges/navigation/default";

/** Let the displayed document initialize its own query without leaving the lens. */
export function useRedirectNotice(props: { frame?: HTMLElement | null; source?: string }) {
  const pending = shallowRef<{ to: string; follow: () => void }>();
  let dismissed = false;

  // View may swap a publication in place. Edit also remounts on Refresh.
  watch([() => props.frame, () => props.source], () => {
    pending.value = undefined;
    dismissed = false;
  });

  window.handleNavigation((to, frame) => {
    const navigate = () => handleDefaultNavigation(frame, to);
    if (frame !== props.frame || to.startsWith("?")) return navigate();
    if (navigator.userActivation?.isActive && document.activeElement === frame) {
      pending.value = undefined;
      return navigate();
    }
    // A page retrying its redirect cannot change the destination under a click.
    if (!dismissed && !pending.value) pending.value = { to, follow: navigate };
  });
  onScopeDispose(() => window.handleNavigation());

  function follow() {
    const request = pending.value;
    pending.value = undefined;
    request?.follow();
  }

  function stay() {
    pending.value = undefined;
    dismissed = true;
  }

  return { pending, follow, stay };
}

export default defineComponent({
  template: "#redirect-notice-template",
  props: {
    frame: Object as PropType<HTMLElement | null>,
    source: String,
  },
  setup: useRedirectNotice,
});
