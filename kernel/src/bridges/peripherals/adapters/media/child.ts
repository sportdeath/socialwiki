import type { PeripheralsService } from "../../shared";
import { watchEvent } from "../events";
import { createDeviceListing } from "./devices";
import { installAudioOutput } from "./output-child";
import { captureMedia } from "./capture";
import { displayConstraints, normalizeConstraints } from "./shared";

export function installMediaAdapter(service: PeripheralsService) {
  if (!service.features.media && !service.features.displayCapture && !service.features.audioOutput) return;
  // Do not retain native methods that would operate on the opaque iframe.
  const devices = new EventTarget();
  const selectedSpeakers = installAudioOutput(service, devices);
  Object.defineProperty(devices, "getSupportedConstraints", { configurable: true,
    value: () => structuredClone(service.features.media ?? {}) });
  if (service.features.enumerateDevices) {
    const listing = createDeviceListing(service, devices);
    Object.defineProperty(devices, "enumerateDevices", {
      value: async () => [...await listing.enumerateDevices(), ...selectedSpeakers()],
    });
    watchEvent(devices, "devicechange", listing.watch);
  }
  if (service.features.media) Object.defineProperty(devices, "getUserMedia", { configurable: true, writable: true,
    value: createGetUserMedia(service) });
  if (service.features.displayCapture) Object.defineProperty(devices, "getDisplayMedia", { configurable: true,
    value: async (options?: DisplayMediaStreamOptions) => {
      if (navigator.userActivation?.isActive === false) throw new DOMException("Screen sharing requires a click.", "InvalidStateError");
      return captureMedia(service, displayConstraints(options), "getDisplayMedia");
    } });
  Object.defineProperty(navigator, "mediaDevices", { configurable: true, enumerable: true, value: devices });
}

export function createGetUserMedia(service: Pick<PeripheralsService, "start">): MediaDevices["getUserMedia"] {
  return async (options = {}) => captureMedia(service, normalizeConstraints(options));
}
