import type { HostAdapter } from "../../shared";
import { observeNotificationPermission } from "../notifications/state";
import { permissionFeatures } from "./shared";

/** A document is permitted only when both the site guard and browser permit it. */
export function createPermissionsAdapter(native: Permissions | undefined = navigator.permissions): HostAdapter {
  return { prepare(method, args, context) {
    const descriptor = args[0] as PermissionDescriptor;
    const name: string = descriptor?.name;
    if (method !== "query" || !permissionFeatures.has(name) || !context) {
      throw new TypeError("Unsupported permission query.");
    }
    const capabilities = [name];
    if (name === "midi" && (descriptor as MIDIOptions).sysex) capabilities.push("midi-sysex");
    return { permissions: [], start(update) {
      if (name === "notifications" && globalThis.Notification) {
        return { stop: observeNotificationPermission(context, Notification, (permission) =>
          update({ type: "data", value: permission === "default" ? "prompt" : permission })) };
      }
      let stopped = false;
      let status: PermissionStatus | undefined;
      let last: PermissionState | undefined;
      const refresh = () => {
        if (stopped) return;
        const states = capabilities.map(capability => context.permissions.state({ source: context.source, capability }));
        if (status) states.push(status.state);
        // Each capture requires a new surface choice, even with a remembered wiki grant.
        if (name === "display-capture") states.push("prompt");
        const state = states.includes("denied") ? "denied" : states.includes("prompt") ? "prompt" : "granted";
        if (state === last) return;
        last = state;
        update({ type: "data", value: state });
      };
      let unsubscribe = () => {};
      void (async () => {
        // Permission names vary between engines. Where querying is unavailable,
        // report the guard's state; the native operation still enforces its grant.
        try { status = await native?.query(descriptor); } catch { /* No native query support. */ }
        if (stopped) return;
        status?.addEventListener("change", refresh);
        unsubscribe = context.permissions.subscribe(refresh);
        refresh();
      })();
      return { stop() {
        stopped = true; unsubscribe(); status?.removeEventListener("change", refresh);
      } };
    } };
  } };
}
