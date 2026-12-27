import type { Graffiti } from "@graffiti-garden/api";
import type { DocumentResolver } from "./resolution/shared";
import type { NavigableTransclude } from "./navigation/shared";
import type { DocumentRouteState } from "./navigation/document-route";
import type { PeripheralsService } from "./peripherals/shared";
import type { AutosizeContext } from "./autosize/shared";
import type { SetEmbeds } from "./embeds/child";
import type { ToolClient } from "./tools/child";

export type BridgedServices = {
  guardPath: readonly string[];
  createGraffiti: () => Graffiti;
  resolve: DocumentResolver;
  navigate?: (child: NavigableTransclude, to: string) => void;
  documentRoute: DocumentRouteState;
  peripherals: PeripheralsService;
  tools: ToolClient;
  autosize?: AutosizeContext;
  embeds?: SetEmbeds;
};
