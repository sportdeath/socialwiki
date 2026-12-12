import { expect, it } from "vitest";
import { createEditorDrafts } from "../src/editor-drafts";
const unavailable = { open() { throw new Error("Unavailable"); } } as unknown as IDBFactory;
const drafts = createEditorDrafts(unavailable);
const large = "x".repeat(100_000);

it("recognizes large legacy and canonical editor drafts without interpreting a site's own parameters", () => {
  for (const lens of ["e", "edit"]) expect(drafts.needsStorage(`?/${lens}?draft=${large}/mypage`)).toBe(true);
  expect(drafts.needsStorage("?/e?draft=short/mypage")).toBe(false);
  expect(drafts.needsStorage(`?/v?/mypage?draft=${large}`)).toBe(false);
});

it("marks an unavailable reference and preserves the return destination", async () => {
  expect(await drafts.expand("?/edit?draftKey=missing&redirect_route=%23%2Fhome/alice"))
    .toBe("?/edit?redirect_route=%23%2Fhome&draftUnavailable=1/alice");
});
