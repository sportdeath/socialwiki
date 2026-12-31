import type { GraffitiObject, GraffitiObjectBase, JSONSchema } from "@graffiti-garden/api";
import { confirmationSchema, isConfirmedOrLegacy } from "../../lenses/src/utils/schemas";
import { siteVersionSchema } from "../../lenses/src/utils/site-versions";
import { milliseconds } from "../../lenses/src/utils/timestamps";

export function versionSchema(siteName: string, actors: string[]) {
  return {
    properties: {
      ...siteVersionSchema(siteName).properties,
      actor: { enum: actors },
    },
    required: ["actor", "value"],
  } as const satisfies JSONSchema;
}

export type SiteVersion = GraffitiObject<ReturnType<typeof versionSchema>>;

export function versionFollowSchema(actor: string) {
  return {
    properties: {
      actor: { const: actor },
      allowed: { type: "array", maxItems: 0 },
      value: {
        type: "object",
        allOf: [confirmationSchema],
        properties: {
          action: { const: "Follow site admin versions" },
          "my version": { type: "string" },
        },
        required: ["action", "my version"],
      },
    },
    required: ["actor", "allowed", "value"],
  } as const satisfies JSONSchema;
}

export type VersionFollow = GraffitiObject<ReturnType<typeof versionFollowSchema>>;

export function isSiteVersion(object: GraffitiObjectBase): object is SiteVersion {
  return isConfirmedOrLegacy(object.value) &&
    (object.value as { action?: unknown }).action === "Publish site";
}

export function isVersionFollow(object: GraffitiObjectBase): object is VersionFollow {
  return isConfirmedOrLegacy(object.value) &&
    (object.value as { action?: unknown }).action === "Follow site admin versions";
}

export function followsOwnVersion(
  records: readonly GraffitiObjectBase[],
  myVersionUrl: string | undefined,
): boolean {
  return myVersionUrl !== undefined && records.some(
    (record) => isVersionFollow(record) && record.value["my version"] === myVersionUrl,
  );
}

// Respect publication history first, then order independent branches by time.
export function newestFirst(versions: SiteVersion[]): SiteVersion[] {
  const byUrl = new Map(versions.map((version) => [version.url, version]));
  const parents = new Map<string, number>();
  const children = new Map(versions.map((version) => [version.url, [] as string[]]));
  for (const version of versions) {
    const knownParents = [...new Set(version.value["previous versions"] || [])]
      .filter((url) => byUrl.has(url));
    parents.set(version.url, knownParents.length);
    for (const url of knownParents) children.get(url)!.push(version.url);
  }
  const ready = versions.filter((version) => parents.get(version.url) === 0);
  const ordered: SiteVersion[] = [];
  while (ready.length) {
    ready.sort((a, b) =>
      milliseconds(a.value.time) - milliseconds(b.value.time) || a.url.localeCompare(b.url),
    );
    const version = ready.shift()!;
    ordered.push(version);
    for (const childUrl of children.get(version.url)!) {
      const remaining = parents.get(childUrl)! - 1;
      parents.set(childUrl, remaining);
      if (remaining === 0) ready.push(byUrl.get(childUrl)!);
    }
  }
  return ordered.reverse();
}
