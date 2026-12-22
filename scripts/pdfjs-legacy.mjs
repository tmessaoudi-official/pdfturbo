// pdf.js ships two builds of the same version. The default one ("modern") calls Map.prototype.getOrInsertComputed,
// Math.sumPrecise, Uint8Array.fromBase64, URL.parse and Promise.try, on the page and in its worker. A browser without
// them draws NOTHING: the page area stays blank, which is what a phone that is not on the newest browser showed until
// 2026-12-21. The `legacy` build is upstream's own answer for those browsers: same API, with the missing pieces inside.
// Every config uses this one alias, so the tests run the build that ships. The worker half is
// src/utils/pdf-worker-shim.ts. Types still come from `pdfjs-dist`.
export const pdfjsAlias = [{ find: /^pdfjs-dist$/, replacement: 'pdfjs-dist/legacy/build/pdf.mjs' }];
