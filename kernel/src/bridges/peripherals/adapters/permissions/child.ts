import type { PeripheralsService } from "../../shared";
import { restoreError } from "../errors";
import { eventAttribute, expose } from "../events";
import { permissionFeatures } from "./shared";

export function installPermissionsAdapter(service: PeripheralsService) {
  const nativePermissions = navigator.permissions;
  const nativeQuery = nativePermissions?.query?.bind(nativePermissions);
  const query = createPermissionQuery(service);
  // Privacy browsers may install a nonconfigurable query on the native object.
  // Shadow it on a facade rather than redefining browser-owned properties.
  const permissions = Object.create(nativePermissions ?? null);
  Object.defineProperty(permissions, "query", { configurable: true, writable: true,
    value: (descriptor: PermissionDescriptor) => {
      const feature = permissionFeatures.get(descriptor?.name);
      if (feature && service.features[feature]) return query(descriptor);
      return nativeQuery ? nativeQuery(descriptor) : Promise.reject(new TypeError("Unsupported permission name."));
    } });
  expose(navigator, "permissions", permissions);
}
export function createPermissionQuery(service: Pick<PeripheralsService, "start">) {
  return (descriptor: PermissionDescriptor) => new Promise<PermissionStatus>((resolve, reject) => {
    let state: PermissionState = "prompt";
    let initialized = false;
    const status = new EventTarget();
    eventAttribute(status, "change");
    Object.defineProperties(status, { state: { get: () => state }, name: { value: descriptor.name } });
    const session = service.start({ source: [], capability: "permissions", method: "query", args: [descriptor] }, (event) => {
      if (event.type !== "data") {
        reject(event.type === "error" ? restoreError(event) : new DOMException("Permission query ended.", "AbortError"));
        return;
      }
      const next = event.value as PermissionState;
      const changed = state !== next;
      state = next;
      if (!initialized) { initialized = true; resolve(status as PermissionStatus); }
      else if (changed) status.dispatchEvent(new Event("change"));
    });
    window.addEventListener("pagehide", () => { session.stop(); reject(new DOMException("Document closed.", "AbortError")); }, { once: true });
  });
}
