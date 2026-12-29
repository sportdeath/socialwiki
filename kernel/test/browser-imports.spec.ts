import { afterEach, expect, it, vi } from "vitest";
import { browserImports } from "../../browser-imports.mts";
import { installBrowserImports } from "../src/browser-imports";

afterEach(() => {
  document.head.replaceChildren();
  vi.unstubAllGlobals();
});

it("maps bare imports to one document-local module", () => {
  const createObjectURL = vi.fn((_blob: Blob) => "blob:https://example.test/libraries");
  vi.stubGlobal("URL", { createObjectURL });
  vi.stubGlobal("BROWSER_MODULES_SOURCE", "export const marker = true;");
  vi.stubGlobal("BROWSER_IMPORTS", browserImports);

  installBrowserImports();
  const script = document.head.querySelector<HTMLScriptElement>('script[type="importmap"]')!;
  expect(script.type).toBe("importmap");
  expect(document.head.querySelectorAll('script[type="importmap"]')).toHaveLength(1);
  expect(createObjectURL).toHaveBeenCalledTimes(1);
  const blob = createObjectURL.mock.calls[0][0] as Blob;
  expect(blob.type).toBe("text/javascript");
  expect(blob.size).toBe("export const marker = true;".length);
  expect(JSON.parse(script.textContent!).imports).toEqual(
    Object.fromEntries([
      "vue",
      "@graffiti-garden/wrapper-vue",
      "@graffiti-garden/wrapper-synchronize",
      "@graffiti-garden/helper-files",
      "@graffiti-garden/api",
      "@graffiti-garden/api/utilities",
    ].map(name => [name, "blob:https://example.test/libraries"])),
  );

  // Each new document creates its own module URL.
  document.head.replaceChildren();
  createObjectURL.mockReturnValueOnce("blob:null/child-libraries");
  installBrowserImports();
  const childMap = document.head.querySelector<HTMLScriptElement>('script[type="importmap"]')!;
  expect(new Set(Object.values(JSON.parse(childMap.textContent!).imports)))
    .toEqual(new Set(["blob:null/child-libraries"]));
});
