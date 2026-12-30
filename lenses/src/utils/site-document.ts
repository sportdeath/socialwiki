import type { Graffiti, GraffitiSession } from "@graffiti-garden/api";
import { fileSchema } from "@graffiti-garden/helper-files";

const types = ["text/html"];
const htmlFile = fileSchema(types);

// Until the migration, a document URL can refer to a file or to old media.
// get() can't find tagged media. For older, untagged media it finds the
// descriptor, which doesn't match the file schema.
async function getDocumentFile(
  graffiti: Graffiti,
  url: string,
  session?: GraffitiSession | null,
) {
  try {
    const { value } = await graffiti.get(url, htmlFile, { session });
    return value.file;
  } catch (error) {
    // The kernel and the lenses load separate copies of the error classes.
    if (error instanceof Error) {
      if (error.name === "GraffitiErrorNotFound") return;
      if (error.name === "GraffitiErrorSchemaMismatch") return;
    }
    throw error;
  }
}

export async function readSiteDocument(
  graffiti: Graffiti,
  url: string,
  session?: GraffitiSession | null,
) {
  const file = await getDocumentFile(graffiti, url, session);
  if (file) return file.text();
  const { data } = await graffiti.getMedia(url, { types }, { session });
  return data.text();
}

export async function deleteSiteDocument(
  graffiti: Graffiti,
  url: string,
  session: GraffitiSession,
) {
  // Deleting an untagged descriptor with delete() would leave its bytes behind.
  const file = await getDocumentFile(graffiti, url, session);
  if (file) await graffiti.delete(url, session);
  else await graffiti.deleteMedia(url, session);
}
