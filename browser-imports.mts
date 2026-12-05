/** Public modules bundled into init.js and shared through each document's import map. */
export const browserImports = [
  "vue",
  "@graffiti-garden/wrapper-vue",
  "@graffiti-garden/api",
  // (infusion-6 live editing): expose GraffitiSynchronize, which wrapper-vue's plugin
  // makes internally, so that a page rendered without Vue - e.g. by Infusion 6 - gets the same post- and delete-aware
  // discovery streams. See infusion-6/a-scratch/social.wiki/workplan.md
  "@graffiti-garden/wrapper-synchronize",
];
