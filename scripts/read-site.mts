import type { GraffitiObjectBase } from "@graffiti-garden/api";
import { GraffitiDecentralized } from "@graffiti-garden/implementation-decentralized";
import { defaultTrustedEditors } from "../lenses/src/utils/default-trusted-editors";
import { siteChannels } from "../lenses/src/utils/site-channel";
import { selectSiteVersion, siteStateSchema } from "../lenses/src/utils/site-versions";

async function readSite(siteName: string) {
  const graffiti = new GraffitiDecentralized();
  const records = new Map<string, GraffitiObjectBase>();
  for await (const result of graffiti.discover(siteChannels(siteName), siteStateSchema(siteName))) {
    if (result.error) throw result.error;
    if (result.tombstone) records.delete(result.object.url);
    else records.set(result.object.url, result.object);
  }
  const version = selectSiteVersion([...records.values()], siteName, defaultTrustedEditors);
  if (!version) throw new Error(`No public version to display for "${siteName}".`);
  const media = await graffiti.getMedia(version.value.document, { types: ["text/html"] });
  return media.data.text();
}

const [siteName, ...extra] = process.argv.slice(2);
if (!siteName || extra.length) {
  console.error("Usage: npm run --silent read-site -- SITE_NAME");
  process.exitCode = 2;
} else {
  try {
    process.stdout.write(await readSite(siteName));
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
