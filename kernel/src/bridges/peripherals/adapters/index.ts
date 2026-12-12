import type { HostAdapter, PeripheralsService } from "../shared";
import { createGeolocationAdapter } from "./geolocation/host";
import { installGeolocationAdapter } from "./geolocation/child";

import { createWakeLockAdapter } from "./wake-lock/host";
import { installWakeLockAdapter } from "./wake-lock/child";

import { createMediaAdapter } from "./media/host";
import { installMediaAdapter } from "./media/child";

import { createFileSystemAdapter } from "./filesystem/host";
import { installFileSystemAdapter } from "./filesystem/child";

import { createPermissionsAdapter } from "./permissions/host";
import { installPermissionsAdapter } from "./permissions/child";
import { createNotificationsAdapter } from "./notifications/host";
import { installNotificationsAdapter } from "./notifications/child";

/** Register capabilities here; transport, scopes and lifecycle stay shared. */
export function createHostAdapters(): ReadonlyMap<string, HostAdapter> {
  return new Map([
    ["geolocation", createGeolocationAdapter()],
    ["screen-wake-lock", createWakeLockAdapter()],
    ["permissions", createPermissionsAdapter()],
    ["media", createMediaAdapter()],
    ["file-system", createFileSystemAdapter()],
    ["notifications", createNotificationsAdapter()],
  ]);
}

export function installPeripheralAdapters(service: PeripheralsService) {
  installPermissionsAdapter(service);
  if (service.features.geolocation) installGeolocationAdapter(service);
  if (service.features.screenWakeLock) installWakeLockAdapter(service);
  installMediaAdapter(service);
  installFileSystemAdapter(service);
  installNotificationsAdapter(service);
}
