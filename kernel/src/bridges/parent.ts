import type { BridgedServices } from "./shared";
import { installAutosizeParent } from "./autosize/parent";
import { installEventsParent } from "./events/parent";
import { prepareEmbeds } from "./embeds/frames";
import { installEmbedsParent } from "./embeds/parent";
import { installGraffitiParent } from "./graffiti/parent";
import { installNavigationParent } from "./navigation/parent";
import type { TranscludeElement } from "../transclude/element";
import { installContainerTools } from "./tools/environment";
import { preparePeripheralsFrame } from "./peripherals/features";
import { installPeripheralsParent } from "./peripherals/parent";
import { prepareGuardFrame } from "./graffiti/identity";
import { installToolsParent } from "./tools/parent";

/** Create an installer that can be used to connect this document to a transcluded iframe */
export function createParentBridgeEndpointInstaller(
  bridgedServices: BridgedServices,
) {
  const { guardPath, createGraffiti, documentRoute, peripherals, autosize } = bridgedServices;
  const bind = installContainerTools(bridgedServices);
  const install = (host: TranscludeElement, iframe: HTMLIFrameElement) => {
    const events = installEventsParent(iframe);
    const stopTools = installToolsParent(events, host, iframe, bridgedServices.tools);
    const stopEmbeds = installEmbedsParent(iframe, events, bridgedServices.embeds);
    const navigationBridge = installNavigationParent(documentRoute);
    const unbind = bind(host, navigationBridge);
    const autosizeBridge = installAutosizeParent(host, iframe, events, autosize);
    const graffitiBridge = installGraffitiParent(iframe, host, createGraffiti());
    const peripheralsBridge = installPeripheralsParent(iframe, host, peripherals);

    return {
      destroy() {
        unbind();
        stopTools();
        navigationBridge.destroy();
        stopEmbeds();
        autosizeBridge.destroy();
        events.destroy();
        void graffitiBridge.destroy();
        peripheralsBridge.destroy();
      },
      setRoute: navigationBridge.setRoute,
      setQuery: navigationBridge.setQuery,
    };
  };
  install.tools = bridgedServices.tools;
  install.prepareFrame = (iframe: HTMLIFrameElement, host: HTMLElement, runtimeDocument?: Document) => {
    prepareGuardFrame(iframe, host, guardPath);
    if (runtimeDocument) prepareEmbeds(runtimeDocument, guardPath[0]);
    return preparePeripheralsFrame(iframe, host, peripherals);
  };
  return install;
}

type InstalledBridgeEndpoints = ReturnType<typeof createParentBridgeEndpointInstaller>;
export type ParentBridgeEndpointInstaller = {
  tools?: BridgedServices["tools"];
  (...args: Parameters<InstalledBridgeEndpoints>): ReturnType<InstalledBridgeEndpoints>;
  /** Prepare the frame before navigation. Only documents loading init.js can be rewritten. */
  prepareFrame?: InstalledBridgeEndpoints["prepareFrame"];
};
