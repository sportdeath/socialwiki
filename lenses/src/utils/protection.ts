import type { Graffiti, GraffitiSession } from "@graffiti-garden/api";
import type { ProtectionObject, ProtectionSchema } from "./schemas";
import { isConfirmedOrLegacy } from "./schemas";
import { siteChannel } from "./site-channel";
import { milliseconds } from "./timestamps";

export function sortProtectionHistory(
  annotations: ProtectionObject[],
  trustedActors: string[],
) {
  const trustedActorSet = new Set(trustedActors);
  const relevantAnnotations = annotations.filter(
    (a) =>
      trustedActorSet.has(a.actor) &&
      isConfirmedOrLegacy(a.value) &&
      (a.value.action === "Protect site" || a.value.action === "Remove site protection"),
  );
  const protectUrls = new Set(
    relevantAnnotations
      .filter((a) => a.value.action === "Protect site")
      .map((a) => a.url),
  );

  return relevantAnnotations
    .filter(
      (a) =>
        a.value.action === "Protect site" || protectUrls.has(a.value["protection removed"]),
    )
    .sort((a, b) => {
      const timeDifference = milliseconds(a.value.time) - milliseconds(b.value.time);
      if (timeDifference !== 0) return timeDifference;

      // At the same instant, a removal comes after the protection it removes.
      const aRemovesBProtection =
        a.value.action === "Remove site protection" &&
        b.value.action === "Protect site" &&
        a.value["protection removed"] === b.url;
      if (aRemovesBProtection) return 1;

      const bRemovesAProtection =
        b.value.action === "Remove site protection" &&
        a.value.action === "Protect site" &&
        b.value["protection removed"] === a.url;
      if (bRemovesAProtection) return -1;

      return a.url < b.url ? -1 : 1;
    })
    .reverse();
}

export async function updateSiteProtection(
  graffiti: Graffiti,
  siteName: string,
  isProtected: boolean,
  activeProtection: ProtectionObject | null | undefined,
  session: GraffitiSession,
) {
  if (isProtected) {
    if (!activeProtection) return;
    return await graffiti.post<ProtectionSchema>(
      {
        channels: [siteChannel(siteName)],
        value: {
          "confirm with guard": true,
          action: "Remove site protection",
          "site name": siteName,
          "protection removed": activeProtection.url,
          time: Date.now(),
        },
      },
      session,
    );
  }

  return await graffiti.post<ProtectionSchema>(
    {
      channels: [siteChannel(siteName)],
      value: {
        "confirm with guard": true,
        action: "Protect site",
        "site name": siteName,
        time: Date.now(),
      },
    },
    session,
  );
}
