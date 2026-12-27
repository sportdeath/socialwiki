import type { BridgedServices } from "./shared";
import { installAutosizeChild } from "./autosize/child";
import { installEventsChild } from "./events/child";
import { installEmbedsChild } from "./embeds/child";
import { installDocumentMetadataChild } from "./document-metadata/child";
import { installGraffitiChild } from "./graffiti/child";
import { installHistoryChild } from "./history/child";
import { installNavigationChild } from "./navigation/child";
import { installResolutionChild } from "./resolution/child";
import { installPeripheralsChild } from "./peripherals/child";
import { consumeFrameData } from "./bootstrap";
import { installGuardIdentity } from "./graffiti/identity";
import { callParent, installQueryReceiver, notify } from "./tools/environment";
import { installToolsChild } from "./tools/child";

/** Install the child half of every capability provided over an iframe boundary. */
export function installChildBridgeEndpoints() : BridgedServices {
  const guardPath = installGuardIdentity(consumeFrameData("guardPath"));
  const events = installEventsChild();
  const embeds = installEmbedsChild(events, guardPath[0]);
  const tools = installToolsChild(events);
  installDocumentMetadataChild(tools.api);
  const createGraffiti = installGraffitiChild();
  const resolve = installResolutionChild(tools.api);
  const { documentRoute, setQuery } = installNavigationChild(to =>
    notify(callParent(tools.api, "navigate", { to })));
  installQueryReceiver(tools.api, setQuery);
  installHistoryChild(delta => notify(tools.api.call("traverseHistory", { delta })), documentRoute);
  const autosize = installAutosizeChild(events);
  const peripherals = installPeripheralsChild();
  return { guardPath, createGraffiti, resolve, documentRoute, peripherals, autosize, embeds, tools };
}
