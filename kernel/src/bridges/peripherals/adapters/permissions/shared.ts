import type { PeripheralFeatures } from "../../shared";

/** Only intercept queries for features installed in this document. */
export const permissionFeatures = new Map<string, keyof PeripheralFeatures>([
  ["geolocation", "geolocation"], ["notifications", "notifications"],
  ["camera", "media"], ["microphone", "media"],
  ["display-capture", "displayCapture"], ["speaker-selection", "audioOutput"],
  ["screen-wake-lock", "screenWakeLock"], ["midi", "midi"], ["nfc", "nfc"], ["bluetooth", "bluetooth"],
  ["accelerometer", "sensors"], ["gyroscope", "sensors"], ["magnetometer", "sensors"], ["ambient-light-sensor", "sensors"],
]);
