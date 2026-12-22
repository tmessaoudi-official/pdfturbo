import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';
import { VitePWA } from 'vite-plugin-pwa';
import { pdfjsAlias } from './scripts/pdfjs-legacy.mjs';

// F-B — surface the app version in the footer; bump package.json (npm version
// patch/minor) to ship a new number. Read here so the build is the single source.
const pkg = JSON.parse(
  readFileSync(new URL('./package.json', import.meta.url), 'utf-8'),
) as { version: string };

export default defineConfig({
  base: '/pdfturbo/',
  resolve: { alias: pdfjsAlias },
  define: {
    __APP_VERSION__: JSON.stringify(pkg.version),
  },
  build: {
    outDir: 'dist',
    target: 'es2020',
    // Two pages: the editor and the light phone signature pad (phone-signature-pad plan step 4). Vite 8 names the
    // option `rolldownOptions`; `rollupOptions` is its deprecated alias.
    rolldownOptions: {
      input: {
        index: fileURLToPath(new URL('./index.html', import.meta.url)), // keeps the editor's chunk names (index-*)
        pad: fileURLToPath(new URL('./pad.html', import.meta.url)),
      },
    },
  },
  plugins: [
    VitePWA({
      registerType: 'prompt',
      manifestFilename: 'manifest.json',
      workbox: {
        globPatterns: ['**/*.{js,mjs,css,html,svg}'],
        // #48 — keep the ~6 MB OCR engine (tesseract worker + wasm cores, which
        // match the .js glob) and the multi-MB traineddata OUT of the precache;
        // non-OCR users should never download them on SW install. They are
        // served via the 'ocr-assets' runtime cache below, on first OCR use.
        // Row 36 — pdf.js's decoder fallbacks under pdfjs/wasm/ are .js too, and are fetched only when a
        // JBIG2 / JPEG 2000 image meets a browser that cannot run WebAssembly; keep them out as well.
        // Phone-signature-pad 5c — pad.html is NOT precached: a precached page updates only when the EDITOR's update
        // prompt is accepted (registerType 'prompt'), and the pad shows no prompt, so "refresh the page on your phone"
        // could never cure a version mismatch. It is served NetworkFirst below instead.
        globIgnores: ['**/tesseract/**', '**/pdfjs/**', '**/pad.html'],
        // Load-bearing with the line above: the worker registers its index.html NavigationRoute BEFORE the runtime
        // routes, so without this a navigation to pad.html is answered with the EDITOR. Workbox tests a denylist
        // against pathname + search, hence the optional query — and the path is anchored (`^[^?]*`) so a query that
        // only MENTIONS pad.html (`/pdfturbo/?next=/pad.html`) keeps the editor on its offline fallback.
        navigateFallbackDenylist: [/^[^?]*\/pad\.html(?:\?|$)/],
        // pdf.js + pdf-lib chunks can be >2MB — raise the precache limit
        maximumFileSizeToCacheInBytes: 6 * 1024 * 1024,
        runtimeCaching: [
          {
            // OCR engine + language data — cache on first OCR use (must precede
            // the generic .js rule so the tesseract worker/cores land here, #48).
            urlPattern: ({ url }) => url.pathname.includes('/tesseract/') && url.origin === self.location.origin,
            handler: 'CacheFirst',
            options: {
              cacheName: 'ocr-assets',
              expiration: { maxEntries: 30, maxAgeSeconds: 90 * 24 * 60 * 60 },
            },
          },
          {
            // Row 32 — pdf.js's packed CMap files (168 + their LICENSE, ~1.7 MB), vendored into public/pdfjs/cmaps/.
            // Fetched only by CJK documents that need one, so they stay OUT of the precache (.bcmap
            // matches no globPattern) and are cached on first use; maxEntries covers every file so a
            // CMap's usecmap chain is never evicted mid-document.
            urlPattern: ({ url }) => url.pathname.includes('/pdfjs/cmaps/') && url.origin === self.location.origin,
            handler: 'CacheFirst',
            options: {
              cacheName: 'pdfjs-cmaps',
              expiration: { maxEntries: 200, maxAgeSeconds: 90 * 24 * 60 * 60 },
            },
          },
          {
            // Rows 36-37 — pdf.js's JBIG2 / JPEG 2000 decoders (2 wasm modules + 2 JS fallbacks) and its colour
            // module (qcms) in public/pdfjs/wasm/, and its CMYK profile in public/pdfjs/iccs/. Fetched on first use,
            // so cached then; this rule must precede the generic .js rule so the fallbacks land here.
            urlPattern: ({ url }) =>
              (url.pathname.includes('/pdfjs/wasm/') || url.pathname.includes('/pdfjs/iccs/')) && url.origin === self.location.origin,
            handler: 'CacheFirst',
            options: {
              cacheName: 'pdfjs-wasm',
              expiration: { maxEntries: 10, maxAgeSeconds: 90 * 24 * 60 * 60 },
            },
          },
          {
            // Phone-signature-pad 5b/5c — the QR scanner's zxing reader wasm (~950 KB, hashed under assets/), fetched
            // only when the PC camera scan starts, so it stays out of the precache and is cached on that first scan;
            // a later scan then works offline (for up to 90 days after that download). It is .wasm, so it never matches
            // the .js rule below.
            urlPattern: ({ url }) =>
              url.pathname.includes('/zxing_reader') && url.pathname.endsWith('.wasm') && url.origin === self.location.origin,
            handler: 'CacheFirst',
            options: {
              cacheName: 'zxing-wasm',
              expiration: { maxEntries: 2, maxAgeSeconds: 90 * 24 * 60 * 60 },
            },
          },
          {
            // Phone-signature-pad 5c — the phone pad page, from the network first whenever there is one (a deploy
            // reaches the phone once the browser's HTTP cache lets the request through), the last good copy when there
            // is none, for up to 30 days after the last online load. A pad never opened online is not available offline:
            // no claim is made for it.
            urlPattern: ({ url }) => url.pathname.endsWith('/pad.html') && url.origin === self.location.origin,
            handler: 'NetworkFirst',
            options: {
              cacheName: 'pad-page',
              expiration: { maxEntries: 2, maxAgeSeconds: 30 * 24 * 60 * 60 },
            },
          },
          {
            // Milestone panel round 1 (2026-11-11) — the pad's stylesheet. Precached with the build, but a phone still on
            // the PREVIOUS worker gets a NEW pad.html above whose hashed stylesheet that worker never precached: the .js
            // rule below caches the script, and nothing cached the stylesheet, so the pad served offline later lost its
            // styles. Hashed name, so CacheFirst.
            urlPattern: ({ url }) =>
              url.pathname.includes('/assets/pad-') && url.pathname.endsWith('.css') && url.origin === self.location.origin,
            handler: 'CacheFirst',
            options: {
              cacheName: 'pad-css',
              expiration: { maxEntries: 4, maxAgeSeconds: 30 * 24 * 60 * 60 },
            },
          },
          {
            // Limits row 10 — the vendored Arabic font (Noto Naskh, 172 KB, hashed name under assets/). Fetched only
            // when an export or the searchable-OCR layer shapes Arabic, so it stays out of the precache (as the OCR
            // assets do, #48) and is cached on first use. Order against the .js rule does not matter: .ttf never matches it.
            urlPattern: ({ url }) => url.pathname.endsWith('.ttf') && url.origin === self.location.origin,
            handler: 'CacheFirst',
            options: {
              cacheName: 'app-fonts',
              expiration: { maxEntries: 4, maxAgeSeconds: 90 * 24 * 60 * 60 },
            },
          },
          {
            // Cache large JS chunks (pdf.js worker, pdf-lib) at runtime
            urlPattern: ({ url }) => (url.pathname.endsWith('.js') || url.pathname.endsWith('.mjs')) && url.origin === self.location.origin,
            handler: 'CacheFirst',
            options: {
              cacheName: 'pdf-chunks',
              expiration: { maxEntries: 20, maxAgeSeconds: 30 * 24 * 60 * 60 },
            },
          },
        ],
      },
      manifest: {
        name: 'PDFturbo',
        short_name: 'PDFturbo',
        description: 'Edit, annotate, sign and fill PDFs in your browser',
        theme_color: '#2563eb',
        background_color: '#ffffff',
        display: 'standalone',
        // Fixed identity: without it the identity IS start_url, and changing that later would install a second app.
        id: '/pdfturbo/',
        start_url: './',
        // Real PNG files under public/icons/. They were `icon.svg`, a file at the repository root that no build step
        // copies: a 404 on the live site, hidden locally by the dev server's index.html fallback, so nothing could be
        // installed. The maskable one is separate because Android crops it to a circle (tests/infra/pwaInstall.test.ts).
        icons: [
          { src: 'icons/icon-192.png', sizes: '192x192', type: 'image/png', purpose: 'any' },
          { src: 'icons/icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any' },
          { src: 'icons/icon-maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
        ],
      },
    }),
  ],
});
