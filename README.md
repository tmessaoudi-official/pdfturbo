# PDFturbo

Edit, annotate, sign and fill PDFs entirely in your browser — nothing uploaded, nothing tracked.

## How to run

```bash
npm run dev
# opens at http://localhost:5173/pdfturbo/
```

To preview the production build locally:
```bash
npm run build
npm run preview
```

> **Do not open `index.html` by double-clicking** — the app is a Vite/TypeScript
> project and requires a dev server or built output to run. `npm run dev` handles this automatically.

## Deploy to GitHub Pages (free, HTTPS, always-on)

A GitHub Actions workflow (`.github/workflows/deploy.yml`) handles deployment automatically:

1. **Fork or push** to a repo named `pdfturbo` on your GitHub account.
2. **Enable Pages:** repo Settings → Pages → Source: `GitHub Actions`.
3. Push to the `master` branch — the workflow runs `audit gate (scripts/audit-gate.mjs) → ocr:assets → type-check → lint → test → test:browser → test:coverage:export → build → qa:sweep` and deploys the `dist/` folder to Pages. Every one of those is deploy-blocking; the three that used to be missing from this list (`ocr:assets`, the export branch-coverage gate and the live whole-app sweep) are exactly the ones that have produced a green-local / red-CI push before.
4. Your app is live at `https://YOUR_USERNAME.github.io/pdfturbo/`

> **Install it as an app:** on a phone, open the site and tap **Install the app** on the start screen (or ☰ → Install the app).
> On a computer, use the install button in the address bar, or File → Install the app in Chrome and Edge. An iPhone has no
> install button for web pages: the app shows the steps (Safari → Share → Add to Home Screen).

## Features

- Upload any PDF, fill form fields, annotate, sign, and export
- **Phone layout** — the page gets most of the screen, tools in one bar, finger-sized controls; installable
- **Text tool** — place editable text boxes with font/size/bold/italic/color controls
- **Edit PDF text** — click any word in the PDF to overlay and edit it in place
- **Shapes** — arrow, rectangle, ellipse, freehand draw. A filled shape drawn over text **does not hide
  it** — the text underneath stays fully selectable and copyable. To remove content, use **Redaction**
- **Highlight** — semi-transparent highlight over existing text
- **Eraser** — swipe over ink, text, shapes, pictures or notes to erase them; a redaction box stays until you select it and press Delete
- **Fill bucket** — flood-fill enclosed regions of freehand ink drawings with a chosen colour
- **Signature pad** — draw a signature on a canvas, then place it anywhere
- **Sign on your phone** — the PC shows a QR code that opens a signing page on your phone; you sign with your finger, the phone
  shows the signature as QR codes, and the PC's camera reads them back (⛶ gives the pad the whole screen; turn the phone
  sideways for a bigger one — walked on Android, not yet on an iPhone). No server and no account: the signature travels
  only as QR codes on the phone's screen. Without a webcam, download the signature as a PNG on the phone, move it to
  the PC yourself, and use **Import image** there (the paper background is removed)
- **Image overlay** — insert PNG/JPEG/WebP images
- **Comment / sticky note** — place resizable sticky notes
- **Redaction** — permanent black-box redaction; the covered text is genuinely removed, not hidden. On a page from a source PDF this works by rasterizing that page, so the text becomes unextractable; on a **blank** page there is nothing to rasterize, so the covered annotations are instead not written to the export at all. Both paths remove; they remove by different means, and the bounds of each are graded in [SECURITY.md](SECURITY.md)
- **OCR** — recognise text in scanned/image PDFs (tesseract.js, 8 languages incl. Arabic); insert as editable text, or add an invisible searchable text layer
- **Digital signature (e-Sign)** — visible PKCS#12/CMS signature (node-forge); upload a `.p12` or generate a self-signed certificate in-browser
- **Lock PDF** — AES-256 password encryption on export; a few kinds of string cannot be encrypted, listed in [SECURITY.md](SECURITY.md#lock-pdf--what-the-password-encrypts-and-what-it-cannot)
- **Sanitize** — download a copy with metadata (`/Info`, XMP on every object, private application data) and JavaScript stripped: `/OpenAction`, `/AA` wherever it appears (including where a reader would inherit it from a parent), scripts on annotations, form fields and bookmarks, including ones chained behind a legitimate link, and 3D artwork scripts. Four kinds of non-JavaScript action go too — form submission to a URL, launching an external program, opening another document, importing form data — as do embedded files, whether attached through the document's name tree, as a **paperclip annotation** (on a page or hidden inside a form field), or as an associated file on any object; the file's bytes leave the copy even when something else in the document still pointed at them. JPEG photos lose their EXIF (GPS position, owner, device), XMP, Photoshop and comment blocks. Ordinary hyperlinks, comment authors and in-document media actions are kept; the remote address of a media clip is not. It does **not** alter page content
- **Native save dialog** — on Chromium, Download opens the OS "Save As" picker and writes the file directly (File System Access API); other browsers download as usual
- **Native open dialog + recent files** — on Chromium, Open uses the OS file picker and the File menu keeps a list of recently-opened documents so you can reopen one in a click; other browsers keep the ordinary file input. What is remembered is the browser's own file handle, **not** a path: the page never learns where the file lives, the list stays on your device, and the browser asks you to re-grant access the first time you reopen a file in a new session. **Clear recent files** at the bottom of the list forgets them all
- **Export to DOCX / Markdown / TXT** — reconstruct a flow document (headings, lists, tables, columns, images, hyperlinks, RTL) from the PDF text; uses the PDF's structure tags when present
- **DOCX editor** — open a `.docx` and edit it: rich text, headings, fonts/colour, **tables** (add/remove rows & columns, merge/split cells), **images** (insert/move/resize/cut-paste/drag), **hyperlinks**, find & replace, paste-from-Word cleanup; export back to `.docx` or to PDF
- **Per-page crop** — show only a chosen region: drag it, drag the frame's handles to adjust, or type per-edge margins
  (rotation-safe). **Crop HIDES, it does not remove:** it sets the PDF CropBox, so in a normal export the
  cropped-away area stays in the file and a recipient can restore it. (It *is* destroyed by any export
  that rasterises the page — see [`SECURITY.md`](SECURITY.md#hiding-is-not-removing--which-tool-actually-deletes-content).)
  To take content out permanently, use **Redaction**
- **Bates / page numbering** — prefix + zero-padded counter or "N / total", six anchor positions
- **PDF compress** — lossless optimize, shrink embedded JPEG photos to a chosen DPI (keeps text), or flatten-to-images at a chosen DPI/quality
- **Form flatten** — bake AcroForm field values, and the file's own annotations (notes, stamps, shapes), into the
  page on export. Note this *exposes* a value rather than concealing it: it stops being an editable field and
  becomes selectable page text
- Which tools actually **delete** content versus only hide it is graded surface-by-surface in
  [`SECURITY.md`](SECURITY.md#hiding-is-not-removing--which-tool-actually-deletes-content)
- **XFDF** — import / export annotations
- **Table → CSV / Excel** — extract a table from a page to a CSV file or a real `.xlsx` workbook
  (numbers stay numbers, so a price column can be summed). Ruled tables and, since EH-E, borderless
  ones inferred from column whitespace
- **Watermark** — tiled repeating watermark on export with configurable text, opacity, angle, density
- **Barcode / QR code** — generate and place 1D/2D barcodes or QR codes with custom content, format, and error-correction level
- **Text search** — find text in the PDF with highlighted matches and Add Highlight action
- **Form field fill** — auto-detect and fill AcroForm fields: text, checkboxes, radio groups, dropdowns and list boxes
- **Page management** — add pages from another PDF (merge), delete, reorder, rotate pages, and **extract a page range** (e.g. `1-3, 5, 8-10`) to a new PDF
- **Undo / Redo** — 50-command history (Ctrl+Z / Ctrl+Y)
- **Session persistence** — auto-saves to IndexedDB, restores on reload
- **Export options** — full PDF, single page PDF, page as PNG image
- **Export preview** — see annotation positions before downloading
- Pinch-to-zoom on mobile; Ctrl+Wheel on desktop
- Keyboard shortcuts for all major tools; annotations can be placed, moved, edited and deleted without a pointer
- PWA: installable, works offline for the app shell. Files only some documents need — the Arabic font,
  the OCR engine and languages, pdf.js's CJK CMaps, image decoders and colour profile, the QR scanner — are cached
  the first time they are used once the app has been opened before (not on the very first visit), so each needs one such
  online use before it works offline, and then works offline for up to
  90 days after it was downloaded. The phone signing page
  registers no service worker: it needs the network to open, unless the app itself was opened in that phone's browser
  and the signing page was then opened there online (the app's worker keeps that copy for up to 30 days after the page was
  last opened online, until the app updates on that phone); a signing page never opened online, or not since the
  last 30 days or the last app update, is not available offline. The browser may clear these copies sooner (Safari does
  after seven days of use without interacting with the site — see [`KNOWN_ISSUES.md`](KNOWN_ISSUES.md))
- Full EN / FR / AR (RTL) localisation

## License

PDFturbo is **proprietary** — © 2026 Takieddine Messaoudi, all rights reserved (see
[`LICENSE`](LICENSE)). It is not open-source; the source is published for transparency, not for
reuse or redistribution.

The application bundles third-party open-source libraries, all under permissive licenses
(MIT / Apache-2.0 / BSD-3-Clause) plus the Noto Naskh Arabic font (SIL OFL 1.1) — full
attributions in [`THIRD-PARTY-NOTICES.md`](THIRD-PARTY-NOTICES.md).
