import { defineComponent } from "vue";
import { useGraffitiActorToHandle } from "@graffiti-garden/wrapper-vue";

export default defineComponent({
  template: "#editor-profile-link-template",
  props: { actor: { type: String, required: true } },
  setup(props) {
    const { handle, error } = useGraffitiActorToHandle(() => props.actor);
    return { handle, error };
  },
});
