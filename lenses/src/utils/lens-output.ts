import { onScopeDispose, useTemplateRef, watch } from "vue";
import { publishValue, receiveValue } from "../../../kernel/src/bridges/tools/value";
import type { TranscludeElement } from "../../../kernel/src/transclude/element";

const output = {
  get: "getSource",
  receive: "receiveOutput",
  description: "the source and status of the document displayed by this lens.",
  schema: {
    type: "object",
    required: ["status"],
    properties: {
      status: { enum: ["loading", "ok", "not-found", "error"] },
      srcdoc: { type: "string" },
    },
    if: { properties: { status: { const: "ok" } } },
    then: { required: ["srcdoc"] },
    additionalProperties: false,
  },
};
type Snapshot = { status: "loading" | "ok" | "not-found" | "error"; srcdoc?: string };

export function useLensOutput(readDraft?: () => string) {
  let current: Snapshot = { status: "loading" };
  const value = publishValue(window.tools, output, () =>
    readDraft ? { status: "ok" as const, srcdoc: readDraft() } : current,
  );
  onScopeDispose(value.destroy);
  return (status: Snapshot["status"], srcdoc?: string) => {
    current = { status, srcdoc };
    value.changed();
  };
}

export function useDisplayedSource(
  name: string,
  update: (snapshot: Snapshot, child: TranscludeElement) => void,
) {
  const element = useTemplateRef<TranscludeElement>(name);
  watch(
    element,
    (child, _, cleanup) => {
      if (!child) return;
      cleanup(
        receiveValue(window.tools, child, output, (value) => update(value as Snapshot, child)),
      );
    },
    { flush: "post" },
  );
  return element;
}
