import type { Graffiti, GraffitiSession } from "@graffiti-garden/api";
import { fileSchema } from "@graffiti-garden/helper-files";

const htmlFile = fileSchema(["text/html"]);

export async function readSiteDocument(
  graffiti: Graffiti,
  url: string,
  session?: GraffitiSession | null,
) {
  const { value } = await graffiti.get(url, htmlFile, { session });
  return value.file.text();
}
