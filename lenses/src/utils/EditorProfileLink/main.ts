import { defineComponent } from "vue";

export default defineComponent({
  template: "#editor-profile-link-template",
  props: { actor: { type: String, required: true } },
});
