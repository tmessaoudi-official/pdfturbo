# PDFturbo — Known Limitations & Structural Ceilings

PDFturbo runs **entirely in the browser** with no backend and nothing uploaded. That design
choice is the product's core value — and it also sets hard limits in a few places: where a glyph
outline simply isn't present in the file, where the target format can't represent the source, or
where a library/spec doesn't expose the operation.

The items below are **not defects and not on a fix list** — they are the honest edges of a pure
client-side editor. Each notes the "escape hatch" that *would* lift it and the trade-off of taking
it, so the limit is understood rather than mistaken for a bug.

_Last updated: 2026-11-11._

---

## Privacy — data at rest (by design)

To restore your work after a reload, PDFturbo saves the open document — **including the raw PDF
bytes** — in your browser's **IndexedDB**. This data never leaves your device, but it is stored
**unencrypted** like normal browser site data. Use **"Start fresh"** on load, clear site data, or
work in a private/incognito window when editing sensitive documents on a shared machine. See
[`SECURITY.md`](SECURITY.md).

**The browser decides how long this data lives.** Safari deletes a site's IndexedDB, localStorage, service-worker
registration and caches after seven days of Safari use without user interaction on that site; an app added to the
home screen keeps its own count and is not expected to lose its data (WebKit, *Full Third-Party Cookie Blocking and
More*, 2020-03-24, webkit.org/blog/10218). So in Safari the saved session, the offline app and the files cached on
first use (the "up to 30 / 90 days" in the README) can be gone sooner. Other browsers may also clear site data
under storage pressure; no claim is made here about any other browser's rule.

**Nothing used on the very first visit is kept for offline use.** The service worker that keeps the fonts, the OCR data,
pdf.js's data files and the QR scanner starts with the visit after it was installed. Use them once more, online, after
opening the app again.

**One tab saves.** With the app open in two tabs or windows, the first one keeps the saved session. The other one works, but
says that its work is not saved, and never reads, replaces or clears what the first one saved. It does not start saving when
the first one closes: that would replace the first one's work. A browser without the Web Locks API (Safari before 15.4)
cannot tell, and there the last tab to save still wins.

---

## Escape-hatch families (the levers — most ceilings map to one)

| EH | Lever | Unlocks | Trade-off |
|----|-------|---------|-----------|
| **EH-A** | **PDFium-WASM** (page-object text API) | In-place edit that keeps an embedded font when the glyphs are in it. It does NOT lift C1: no engine draws a glyph absent from the file | **Measured 2026-09-27 (limits row 17), not adopted.** 4.6 MB raw / 2.1 MB gzip of wasm (`@embedpdf/pdfium` 2.15.1, MIT) — the whole app precache is 5.6 MB. On 729 text runs (15 corpus files, first two pages, the run replaced by itself reversed, so every glyph is present) it kept font, ink, text and width on 474 (65%); 242 changed width, 222 of them runs containing spaces, where the space read back as `ÿ` [Inferred cause: no space glyph in the subset]. Its gain is embedded simple fonts: our engine, run on the 630 of those runs it located, edited 0 in place (608 standard-font redraws, 22 refusals) — Path 2 takes hex operands only, and all 171 runs with a usable ToUnicode are literal strings. Rows 38–39 close that without a second engine. No Type3 run was in the sample, so C3 is unmeasured |
| **EH-B** | **HarfBuzz-WASM** shaping | — | **Measured 2026-09-27 (limits row 17): not needed.** 434 KB raw / 174 KB gzip. On Noto Naskh Arabic, fontkit (already a dependency) produced HarfBuzz's glyphs AND positions exactly — 5 strings, 69 glyphs, 0.00 pt apart. The tashkeel error (up to 12.25 pt at 24 pt) is pdf-lib discarding fontkit's GPOS positions, so C19 is fixed from fontkit (row 25). C18 is not a shaping problem, C8 is Word's own bidi (row 19), and C14's ToUnicode tension is unchanged by any shaper |
| **EH-C** | **Page-as-image** export | DOCX/export pixel-identity (C5) | Destroys editable/selectable/searchable text — defeats the DOCX use-case |
| **EH-D** | **Server-side conversion** (headless LibreOffice / render service) | Best-in-class fidelity (C5), TSA/LTV signing (C17) | **Breaks the no-backend / nothing-uploaded promise** — off the table unless that promise changes |
| **EH-E** | **Whitespace-inference table detection** | **RELEASED for CSV (C13) 2026-08-04**; for DOCX/MD/TXT (C9) 2026-09-27 behind a stricter gate | The confidence gate exists and its load-bearing rule is the multi-column-page discriminator (a table's rows span columns; a two-column page's lines do not). Ruled tables keep priority, so lattice output is unchanged |

## The structural ceilings (C1–C22)

| ID | Ceiling | Why it's structural | Escape hatch |
|----|---------|---------------------|--------------|
| C1 | In-place edit of subset/CID fonts with a **new** glyph | The new character's outline is absent from the embedded subset, and no engine draws a glyph the file does not carry — PDFium (EH-A, measured by limits row 17) does not lift it either | None; this is the floor. Today: reuse in-subset glyphs (for a simple font without ToUnicode, codes its stream already draws — limits row 39), else a base-14 redraw (reported as a font substitution) or an overlay |
| C2 | Arabic in-place true-edit | Subset CID font: the shaped glyphs must already be in the subset (C1) | Shaping with the vendored Noto Naskh needs no new engine — fontkit matches HarfBuzz there (row 17); an embedded subset's own shaping tables are unmeasured and often stripped. Today: refuses → overlay, which renders correctly |
| C3 | Type3 true-edit | Type3 glyphs are CharProcs. The Form-XObject half is LIFTED (2026-06-25): a run inside a form edits in place with the form's own fonts (A3a), and a standard-font redraw is written into the form's own stream and resources (A3b); a form whose dictionary cannot be resolved still falls back to an overlay | EH-A (today: overlay) |
| ~~C4~~ | ~~`cm` rotation/shear in the Path-3 redraw~~ | **LIFTED 2026-06-25 (A1):** the redraw carries the run's full text-to-user matrix, so rotated, scaled and sheared text redraws in place. The engine composed nested `cm` operators in reverse order until limits row 47 (2026-09-27): every run of Publication 17 was placed where pdf.js does not draw it, so a click missed the run or picked a DIFFERENT run and edited text the user did not click; fixed. Row 48 (same day) applied the page CTM at a form's `Do`, which was also missing. Remaining bounds: text in a form drawn more than once, or also drawn by another page, is not edited in place (an edit would change every copy) and gets an overlay; a nested form's name is resolved in the page's resources | — |
| C5 | PDF→DOCX **pixel-identity** | Fixed-layout → reflowable is lossy by definition | EH-C (kills text) or EH-D. Target is high-fidelity *editable*, not identical |
| C6 | DOCX subset-font **face** | Narrowed by limits row 18 (2026-09-27). The subset tag and style suffix are stripped, then a family Word has maps to Word's name (allowlist plus equivalents such as NimbusRomNo9L → Times New Roman and vendor editions such as HelveticaLTStd → Arial); a real family Word does not know is written under its own name, split at word boundaries, and listed in `fontTable.xml` with a family/pitch hint for Word to substitute by. Generated names (TeX-internal CMR10, Acrobat TT…o00, bare ids, hashes) keep the serif/sans/mono generic. Census of 152 real family names in the corpus: 19 mapped, 32 passed through, 101 generic. The split is a heuristic: 24 of the 32 passed-through names were spelled as installed, 6 were not (OCRAStd, AdobePi Std, URW PalladioL, Arial UnicodeMS, Inconsolatazi4, Wingdings2), 2 could not be checked. The hint's family comes from the name when it states one (Mono/Sans/Gothic/Serif/Mincho …), otherwise from pdf.js's guess, which reads the FixedPitch flag and called a CJK serif face monospace | A misspelled name makes Word substitute by the hint. Content is exact; only typeface is approximate |
| C7 | DOCX CJK font-face | Narrowed by limits row 18 (2026-09-27): the real family is written in every `w:rFonts` slot, `w:eastAsia` included — 'Noto Serif CJK JP' and 'Aokin Mincho' reach the DOCX from the two tracked vertical files (real pdf.js extraction). No CJK face is FORCED where the PDF names none (Han unification) | A generated or unnamed CJK font still gets the generic; Word's own fallback renders the codepoints |
| C8 | DOCX char-level bidi / mixed LTR+RTL single line | Measured and fixed in limits row 19 (2026-09-27). Until then every Arabic word was written BACKWARDS into Word, Markdown and text: pdf.js already returns each RTL item in logical order and the export reversed it again; and a line whose Latin/punctuation items outnumbered its Arabic ones was read left-to-right. Now items keep pdf.js's text, a line's direction counts letters (and a near-even line takes its paragraph's), brackets and digits follow their neighbours, a bracket mapped to its mirrored shape is put back, and an Arabic phrase inside an English line reads right to left — seven LibreOffice lines, five Chrome print-to-PDF lines and the app's own Arabic bake export in typed order. Since limits row 42 table cells (CSV/XLSX and Word tables) do too | Order is decided per ITEM (pdf.js resolves bidi inside an item). A ligature glyph whose ToUnicode spans several characters extracts reordered — LibreOffice's lam-alef (`كلام` → `كالم`, pdftotext reads it the same), Chrome's `الله` (→ `اهلل`); a sentence-final `.` drawn in the same item as a number stays on the wrong side (`.2026`); a producer that draws RTL glyphs in logical order is read reversed, as by pdf.js's own copy; explicit embeddings are not modelled; the tagged-PDF path is not measured |
| C9 | DOCX **borderless** tables | **Wired 2026-09-27 (limits row 20).** A page with no ruled table whose text is laid out as a table exports to Word/Markdown/text as one table (no borders drawn in Word), behind a gate stricter than the CSV one: the geometric checks plus a refusal of the two layouts the real corpus misread — an INDEX (entries shaped `term + page numbers`) and a table of CONTENTS (dot leaders). On the 15-file / 360-page corpus (`scripts/c9-corpus-fetch.sh`, `C9_CORPUS=1 npx vitest run tests/tools/c9Corpus.test.ts`), through the export's page reconstruction with no drawn rules (an upper bound on this gate's firings): the 5 genuine tables (1099-MISC ×3, the W-4 wage table, a Pub 17 rate worksheet) are kept and the 10 layouts (9 index pages, 1 contents page) are refused — the geometric gate alone accepted all 10, which is why this stayed unwired. A ruled table still takes the lattice path first | Still read as a table: a contents page with no dot leaders, a multi-column roster of short names with no page numbers, a page of key-value pairs (arguably a table). Refused although tabular: a table whose label and value sit in one cell reads as an index. The whole page is one table: a page with a borderless table AND prose has the prose inside the grid (the geometric gate refuses most such pages). 15 files is a small corpus |
| C10 | DOCX **9+** column layout, and columns the vertical cut cannot see | Lifted for 4–8 columns, narrow gutters and spanning blocks (limits rows 21, 44–46, 55, 2026-09-27 → 2026-10-01): the cut is the gutter nearest the centre, three levels deep (up to 8 groups); a gutter splits when the gap MEASURED on 2pt bins is 10pt or more (a drawn gutter of about 14pt or more always; 11pt or less only between two body blocks of 20+ lines, down to a measured 6pt — about 8–9pt drawn — row 46); a page number in the gutter no longer blocks it (row 45); and when a title, figure, caption or table spans the columns the page is cut at full-width white bands first and each band is split into columns (row 44). Still bounded: 9+ columns come out as 8 groups (no word lost); only a band across the WHOLE page is cut, so a figure in one column of a two-column page is not, and two flowing columns with a gap at the same height in both read band by band; a text table whose every column has a median line of 18% of the page or more (6+ rows, beside prose) still splits into columns; a band with fewer than 6 lines per column stays interleaved; a number-heavy two-column TEXT page is refused as a table and keeps the old reading; a gutter label placed away from the bottom edge, or a footer piece wider than 4% of the page (row 44 review), or a narrow piece inside a run of text a quarter of the page wide (round 4), still blocks the cut (row 45); text turned 90° (a margin stamp, axis labels, a sideways table on a portrait page) is read after the upright text of its page, as vertical lines — but on a page with typed overlay text, or a DOCX page with a lattice table, a later y-sort puts every paragraph back in page order, undoing the column, band and rotated order (documented, not fixed; `.claude/rules/flow-export.md` § row 44, bound 7) | A band cut inside one column (a figure in one column); a real untagged three-column PDF to calibrate the narrow-gutter thresholds against |
| C11 | DOCX sheared images / ICC spot colour; links on tagged pages, in table cells and in RTL text | No DOCX representation / no client ICC engine; the struct-tree and table paths never receive link rectangles, and an RTL item is not cut | Internal GoTo links LIFTED by limits row 22 (2026-09-27): they reach Word as hyperlinks to bookmarks and Markdown as `(#…)` links to `<a id>` anchors, and a link covering part of a text item now tags only that part (external links too). On the corpus 4,343 of 4,434 links tag; the rest land on no text. EH-D for images and colour |
| C12 | Flatten of annotations with **no appearance**, and of the kinds kept on purpose | An annotation with no `/AP` has nothing to draw; drawing a link, a pending `/Redact`, an attachment or media would lose what it is | **Lifted by limits row 23 (2026-09-27):** "Flatten & download" draws each source annotation's appearance into its page (ISO 32000 §12.5.5), exactly as the editor canvas shows it, and removes it. Still bounded: ones with no appearance stay annotations and are counted in a warning; Link, Popup (removed with its flattened parent), Redact, Widget (left to form flatten), FileAttachment and media are kept; hidden ones are not drawn; NoRotate is ignored on a rotated page, as the editor ignores it; an annotation that would not print now prints | Generating the missing appearances, as pdf.js does for display |
| ~~C13~~ | ~~Borderless table → CSV~~ | **CLOSED 2026-08-04** — EH-E released for the CSV path (`src/utils/borderlessTable.ts`): columns inferred from global whitespace bands, behind a confidence gate that refuses rather than guesses | — |
| C14 | Arabic searchable-OCR **exact search** | Shaping yields contextual glyphs with incomplete ToUnicode | Richer ToUnicode — a different shaper does not change it (row 17). Selectable/screen-reader text already works |
| C15 | OCR recognition **accuracy** | Bounded by the tesseract LSTM model | Cloud OCR (breaks EH-D) or a larger local model |
| ~~C16~~ | ~~Encryption R6 hash-hardening~~ | **CLOSED 2026-09-13** by the upgrade to `@cantoo/pdf-lib` 2.11.0, which writes `/R 6`. Pinned by CORE-P0-2 in `tests/blockers/core-security.blockers.test.ts`; the R6 password hashing is exercised by the password round-trip in `tests/export/exportPasswordSave.test.ts` (pdf.js opens it with the password) | — |
| C17 | TSA / LTV signatures; PAdES-B-B is not yet the default | A timestamp or revocation data needs a server the browser can reach and a hash leaving the device: 9 of 10 public TSAs that answered send no CORS, the tenth is a proxy that allows any origin (probed 2026-09-27), and the CSP allows only `'self'`. PAdES-B-B (`ETSI.CAdES.detached`, hand-rolled ESS signing-certificate-v2) is built (limits row 24) and waits on an Adobe Reader check before it becomes the default. A CA-trusted signature is not a limit: it comes from a CA-issued `.p12` on the "Use my .p12" path — only a generated certificate is self-signed | EH-D, or a ruling on the CSP and the hash leaving the device. ISO 32000-1 `adbe.pkcs7.detached` ships by default |
| C18 | RTL text-layer select/copy/search **precision** | pdf.js builds the layer per-glyph, visual-order; highlight is item-level | Per-character advances inside a pdf.js text item — the glyphs and their positions come from the PDF, so a shaper cannot supply them (row 17 verdict). Logical copy/search reconstruction already works |
| C19 | ~~Arabic overlay tashkeel/GPOS micro-positioning~~ **FIXED 2026-09-27 (limits row 25)** | pdf-lib drew fontkit's glyphs with their plain advances and dropped the GPOS offsets: marks landed up to 12.25 pt off at 24 pt (measured, row 17). Each moved glyph is now placed by a TJ adjustment and a text rise from fontkit's own positions; ink overlap with Chrome's render of the same font 0.74–0.82 → 0.96–1.00, unvowelled lines byte-identical. Bound: with letter spacing (Tc) a mark still sits one Tc from its base (Tc accrues per glyph, not per cluster — inferred, not measured) | — (a READ-side split of a source PDF's items at the marks is separate, see the DOCX bidi bounds) |
| C20 | XFDF Acrobat byte-exactness | No Acrobat to verify against. **Rotated and cropped pages FIXED 2026-09-27 (limits row 26)**: coordinates go through pdf.js's own viewport at the page's total rotation, checked against pixels at every rotation and a CropBox origin; multi-line highlights and form field values now travel too (a field under a redaction is left out). A free text on a turned page is written with a `rotation` Acrobat's handling of which is unverified, and comes back upright unless it was turned by a quarter turn | The row 29 Acrobat pack |
| C21 | Raster ink — no per-stroke edit | Rasterised by design | Use the **vector** freehand tool |
| ~~C22~~ | ~~Flow LAYOUT on a non-zero CropBox origin~~ | **CLOSED 2026-09-02** — the normalisation happens ONCE, at the `_extractFlowDoc` boundary: words, links, rules, images, margins and the position-derived `colorMap` keys are all translated by the CropBox origin, so every consumer sees a single origin-(0,0) frame. The lockstep the row demanded is bought structurally rather than by discipline — `rules`, `vRules`, image CTMs and the colour keys all derive from `walkPageOps`' ctm, so one base-transform argument moves the four together and a partial normalisation of them is unexpressible. Guarded by `tests/browser/cropbox-origin-layout.browser.test.ts` | — |

---

## Deferred / nice-to-have (non-blocking)

### ~~node-forge advisory GHSA-86w9-cpqp-85rv~~ — CLOSED 2026-11-10

- node-forge 1.4.3 (2026-11-04) fixed it; the deploy-audit exemption was removed and the allowlist is empty. The WebCrypto verify in
  `src/signing/cmsVerify.ts` stays. Detail: `.claude/rules/audit-gate.md` § "Supply chain (#37)" (seventh occurrence).

### From the phone signature pad (2026-11-11)

- **Full screen on an iPhone is a layout, not browser fullscreen.** iPhone Safari has no element fullscreen, so ⛶
  only hides the controls and sizes the pad to the visible page; the address bar stays, and the phone does not turn
  to landscape by itself (the rotate hint asks). Android Chrome goes fullscreen and locks landscape: walked on a
  real Android phone 2026-11-13 (plan W24–W30). The iPhone layout, an iPad, and Android's back gesture out of full
  screen were not walked (W31).
- **The storage banner can cover the ✍ modal's Save button on a phone.** At 414 px wide on a FIRST visit, with the
  phone panel open, the Save row sits under the storage-notice banner (French, the longest strings: fully covered).
  Dismiss the banner and Save is reachable; the modal also scrolls. The cause is the banner's stacking (`z-index: 9000`)
  above the dialogs at 1000–2000, the ✍ modal among them, not this modal — left as is by ruling (plan § Known issues).
- **A camera busy in another app reads as "could not be used".** Chrome raises `NotReadableError` for it, which the
  scanner reports as the generic failure (`modal.signature.scanError.failed`: "Try again, or use Import image"), not as
  "the camera is in use".
- **The signature modal is height-capped for everyone.** `.signature-content` got `max-height: 90vh; overflow-y: auto`
  with the phone pad; measured identical to before at 900 and 860 px high only. Below ~390 px of height (where the
  349 px modal meets the cap) it scrolls — not measured.
- **A signature PNG sent "as a photo" loses its transparency** (7b W22-F, 2026-11-12). A messenger's photo mode
  (WhatsApp measured) re-encodes the phone's PNG as a JPEG and its clear pixels turn black. *Import image* brings a
  coloured ink back from that black, but a BLACK ink is gone for good — black on black — and the import is refused
  with "send the PNG as a file (document)". Sent as a document, the PNG arrives unchanged.
- **A light sheet framed in pure black imports as the sheet.** The same detection reads any opaque image whose border
  is ≥ 90% pure black as a transparent PNG flattened on black — a scan with a black lid, a screenshot with black bars
  round a photo of paper: the sheet is kept as the ink and the signature becomes a hole. It was unusable before the
  W22-F fix too (the ink inside a thick black frame); a photo's surround is noisy and is not affected.
- **A thin stroke at the edge, sent as a photo, can escape that detection** (panel round 4 C3). A 1-px straight stroke
  running along the top or left edge, in a saturated colour other than yellow: the JPEG bleeds its colour onto the
  black border row, about half the border stays black, and the image is keyed as paper — the black comes back as ink.
  Measured on 252 synthetic shapes: 30 missed, all at the thinnest width; 2 px and wider never missed. Send the PNG as a
  document.
- **An image with at least 5% fully transparent pixels keeps its own alpha, whatever else it holds** (panel round 4
  C2, K9). A paper scan straightened and saved as PNG (≈ 10% clear corner wedges) imports as the whole sheet, not keyed
  — invisible on the white pad, visible where it covers the page's text; a transparent PNG carrying an opaque white box
  keeps the box. The other way round: a light ink covering more than 95% of a transparent image (under 5% clear) is
  keyed on white, and the light ink fades or is refused as "no ink found".
- ~~**The editor itself is hard to use on a phone**~~ (step-7 walkthrough W15, 2026-11-11) **FIXED 2026-12-22** by the
  phone layout, `docs/plans/mobile-editor-layout.plan.md`. Checked on emulated phone screens, not yet on a real phone.
- **The last camera frame may stay in the QR reader's memory.** The page releases its own copy when the scan ends; the
  zxing wasm heap may still hold the frame it last read, in memory only — never written or sent — until the tab closes.
- **Not certified by execution:** the deployed HTTPS build was walked on the developer's phone on 2026-11-12 — the
  service worker controlling the pad, the pad offline, a scan from the offline phone, and the editor's Update prompt
  accepted followed by a fresh scan (the update changed no pad file). Never walked: a phone on an OLDER
  service worker loading a NEWER pad page offline (the `pad-css` cache rule exists for it; the two-build case was
  never driven). The rule itself only reaches a phone once its worker has updated to a build that carries it. The
  reverse case: once the app updates on a phone, a pad page cached before the update loads assets the new worker no
  longer holds (workbox drops them on activate), so the offline pad breaks until it is opened online once — read from
  workbox's `PrecacheController.activate`, not driven.

### From QUAL-1 — releasing a closed document (2026-10-08)

- Closing or replacing a document now releases its pdf.js documents. What happens to an action still running at
  that moment depends on what it reads:
  - **A PDF or image export** (Download, Download page, Export page as image, Flatten, Sanitize, Compress, Sign) is
    built from the file's bytes, not from pdf.js, so it **finishes and saves the document as it was when you started
    the export** — its redactions, annotations, ink, watermark, page numbers, Lock PDF password, file name and pages
    included. (Until 2026-12-22 the watermark and the Bates stamp were read as the export reached each page, so after a
    close the plain pages carried none.)
    [Verified for Download: `tests/export/exportSnapshot.test.ts` and `tests/browser/leave-mid-export.browser.test.ts`,
    a close and a replacement mid-export; for Download page: `exportSnapshot.test.ts`; for Export page as image: what
    the page is given, same file; for the signed file's name: `tests/handlers/signingContext.test.ts`; Inferred for
    Flatten, Sanitize, Compress and Sign, which build through the same `_assemblePdfDoc`]. Until
    the milestone-2 review it read the annotation list live, so a close mid-export shipped a redacted page unredacted.
  - **A text export** (DOCX, Markdown, CSV, XLSX, XFDF) and **an OCR run** still drawing its page read pages through pdf.js and fail with
    their own failure toast [Inferred: each reaches its own catch; not exercised by a test]. An OCR run already recognising
    finishes, gives nothing and says the page changed [Verified: `tests/browser/ocr-stale-page.browser.test.ts`]. Since the export copies
    the source PDFs when it starts (M2 round 4, 2026-10-17), the same holds when a text edit leaves the undo history
    mid-export — a new edit after an undo releases the document the edit replaced, which the running export may still
    hold: the export then fails with `toast.exportFailed` and writes nothing [Verified by the M2 round-5 correctness
    reviewer's probe on a Markdown export with the real `HistoryManager` and `ReplaceSourcePdfBytesCmd`; not a
    committed test — before the copy (`d8db555`) the same probe wrote a file mixing the two versions].
  - **A crop, a signature placement, a page rotation or a true-text edit** started a few milliseconds before the close
    can raise an unhandled error in the console [Inferred: each is a single `getPage` with no catch].
  - **Rendering and thumbnails** settle quietly [Verified: `tests/core/releasedDocument.test.ts` and
    `tests/browser/document-release.browser.test.ts`]. **Search** settles quietly too [Inferred: tested only with a
    simulated rejection; pdf.js's own error on a released document was measured for `getPage` and `render`, not for
    the text-content read search uses].
- A document whose last page you delete stays loaded until the document is closed — then it is released. Not at the
  delete: the delete can be undone, and releasing it then needs to know that no undo step still holds it. Detail:
  `.claude/rules/ui.md` § "Closing a document never released its pdf.js documents — QUAL-1".

### Bookmarks in an exported PDF (2026-12-22)

- Only what a bookmark says and where it leads is kept: its title, style, page and place, or a web address. A bookmark that runs a
  script, opens another file or plays a sound keeps its title and does nothing.
- *Compress → flatten to images* draws each page anew, so a bookmark opens the page and not a place on it.
- A bookmark is not changed when the text it repeats is edited on the page.
- A document with a redaction has none in the export (see `SECURITY.md`).

### The watermark is under pictures in the editor and over them in the PDF (2026-12-22)

- The editor draws the watermark above the page and below what you add (`#watermarkOverlay`, chosen on 2026-06-25); the
  export draws it last, so it crosses a picture or a filled shape there. [Verified: the same page driven through the
  built app, editor and saved PDF side by side.] Which of the two is right is the developer's decision.

### Word editor: a paragraph that mixes a picture with words (2026-12-22)

- The editor and its PDF export show only the first picture of a paragraph that also holds words or a second picture. The
  saved Word file keeps the whole paragraph as long as you do not delete it. [Found while fixing the PDF export; not fixed.]

### Pages whose own content is broken

- An overlay (highlight, text, watermark, typed value, flattened note) added to a page that leaves a state open, or
  whose content is cut short, is exported in its place: what the page leaves open is closed first [Verified:
  `tests/browser/redaction-malformed-content.browser.test.ts`]. Two shapes are not handled, on a page with NO
  redaction: a page holding more than ten malformed path operators in a row, where pdf.js stops reading and shows
  nothing added after them (a test expects that failure), and a string left open after an inline image, whose end is
  a guess. A page with a redaction does not depend on any of this: it is drawn from separate pages.

### From TEST-3 — a form field pdf-lib cannot place is dropped by a flatten (2026-10-08)

- A widget pdf-lib can give an appearance to but cannot place — no `/Rect` with its `/AP` kept, or listed on no page —
  does not make `form.flatten()` throw: pdf-lib logs it, draws nothing and still removes the field, so its value
  leaves the flattened copy [measured by a probe; not pinned by a test]. pdf.js shows neither shape [Inferred: such a
  widget has no rect or no page to draw on]. A form pdf-lib cannot flatten at all now fails the export instead —
  including a combed field (`/MaxLen`) holding a longer value than it has cells, with no appearance. Detail:
  `.claude/rules/export.md` § "Form flattening (#62)", the TEST-3 paragraph.

### From SEC-1 — pages left out of an export (2026-10-08)

- **An export can refuse.** When a page you keep shares its resources (images, forms, fonts, graphics states) with a
  page left out — deleted, redacted, outside an extracted range, or simply not the page you download — the export
  keeps only what the kept page draws. If that page's drawing cannot be read (an undecodable stream, a stray
  delimiter, a stream compressed with a predictor, which pdf-lib's decoder ignores, or one naming its filter by the
  short keys `/F` or `/DP`, which pdf.js reads and pdf-lib does not, or a compressed stream the two libraries
  inflate differently — since 2026-11-15, a stored block that claims more bytes than it holds), what it draws is
  unknown, and the PDF exports
  refuse (`toast.exportResourcesUnreadable`) rather than carry the other page's content. They also refuse when a
  kept page, form or field holds its resources in something that is not a dictionary (an array, a stream) that
  reaches the left-out page's: pdf.js draws nothing from it, and the copy would carry it whole (round 8). Only a
  dictionary that holds something to prune is read, so one holding only colour spaces never refuses. **Compress → flatten to images** still works: it saves every page as a picture.
- **A link that names its target by a named destination is dead in every export.** The name table (`/Names
  /Dests`) lives on the catalog, which is never copied, so such a link points nowhere — it does not leak, and it
  does not work. Links by page reference land on the right export page.
- **What the reference cut covers is what was measured.** Links, form fields (siblings, and fields an action names),
  annotation replies, orphan page dictionaries, the catalog and page tree, and resources shared through the page
  (and its content stream's own resources), its forms, patterns, appearances, Type3 fonts (including one set through
  a graphics state or written inline) and form fields' default resources (`/DR`); since round 6 the page-tree
  ancestors' resources, field-tree nodes without a field type, the structure tree, application data, thumbnails,
  document parts and print alternates, resource categories no reader knows and an XObject's layer given by name;
  since round 7 a structure element or field by its shape, a value written directly inside an object a removed page
  reaches, metadata, associated files and measurement point data, a field value only a removed box shows, and a
  note tied to a removed page by `/P` or listed there before Flatten; since round 8 a resources dictionary written
  directly on the page tree, a resource category that is not a dictionary, a rich-text value (`/RV`), a field node
  only a `/Parent` names, a structure element or a widget written inline, and a note whose page is outside the tree
  or which has no `/Subtype` — pinned in `tests/export/copySourcePages.test.ts`, `copySourcePagesInventory.test.ts`,
  `copySourcePagesRound7.test.ts` and `copySourcePagesRound8.test.ts`. A carrier reached some other way is not
  ruled out; `SECURITY.md` states the same bound and lists the display-state carriers that are kept.
- **What a kept page still carries from a left-out one, by design.** A font both pages draw keeps its whole subset
  and its ToUnicode map, so the SET of characters the left-out page used is recoverable from the font (not their
  order or position). The layer settings (`/OCProperties`) are copied whole, so a layer name only the left-out page
  uses is in the file — even from a call that does not carry the layers, since pdf-lib saves the unlinked copy too.
  A radio group's value can name the button state chosen on the left-out page: the kept button inherits the value,
  though it has no such state and shows Off. Every object a kept page keeps is copied with whatever it references — a malformed one with
  an extra key (on a colour space, a function, a shading, a graphics state) carries what that key names. Colour
  spaces are never pruned: pdf.js resolves a colour-space name outside `cs`/`CS` (a
  shading's own `/ColorSpace`, an Indexed or Separation base), so pruning one recoloured kept pages, while a colour
  space draws nothing.
- **Leaving a page out costs time.** The prune reads every owner that shares resources with a left-out page.
  Current figures (row 10, below): about 0.8 s against 0.1 s for the 142-page file. Historical,
  before row 10 and at load 20–23: deleting the last page of a 142-page corpus file took a median 2.3 s against 0.28 s without it, the 67-page census
  report 1.3 s against 0.45 s, a 75-page paper 0.30 s against 0.07 s — `copySourcePages` alone, warmed up, five
  alternating runs, measured on the round-8 code (the commit that adds `copySourcePagesRound8.test.ts`, before the
  field-ancestor walk was made lazy), 2026-10-08,
  machine load 20–23; the probe's output, with the commit it ran on, is kept in `var/claude/raw/m1r8-cost.jsonl`
  (gitignored). Single runs varied from 1.2 s to 12.3 s on the 142-page file, so no difference from round 7 (1.6 s /
  1.1 s / 0.22 s at load 16–18, no output kept — R8-K-8) or round 6 (2.6 s / 1.4 s / 0.37 s) can be told apart at this
  noise; an idle machine was not available. A single-page copy (the thumbnail and page-as-image path) of the
  same file, after that walk was made lazy: 287 ms against 252 ms on the round-7 code with no prune, 300 against 389 with it (load 17–20),
  and on the final field-key gate 297 against 500 and 422 against 598 (load 24–33) — no slowdown that this noise can show. The profile below is round 6's. A profile puts ~80% of it in pruning resources (reading content, half of all time in tokenizing
  it) and ~5% in the undrawn-key check (`dropsUndrawn`, a transitive `touches`); the removed pages' reachability walk
  was not listed in the profile. **Row 10 (2026-10-17) replaced the tokenizer in that read with a name-only scan**
  (`scanNamedOps`), measured on an idle machine for the first time (load ~2; `copySourcePages` alone, warm, five
  alternating runs, two repetitions, the old code in a worktree at `fffe15f`): the 142-page file 902 / 876 → 612 / 543
  ms (about 100 ms with no prune), the census report 268 / 271 → 187 / 173 (about 60), the paper 76 / 85 → 58 / 66
  (about 16). The pruned output is byte-identical before and after on all 15 corpus files in 39 distinct runs (three
  page selections per file, which coincide on the three two-page forms). Both halves are in
  `var/claude/row10/cost.jsonl` (gitignored; the "before" medians were copied there from the session that measured
  them, whose worktree was removed — R10-K-1). Reading the page the way pdf.js does (next item) took most of
  that back. The scan alone is about 2.3× the plain name scan and 15% under the tokenizer (Publication 17's 1,001
  streams 184 / 426 / 499 ms, plain / pdf.js / tokenizer, timed alternately in one process at load ~2.5;
  `var/claude/row10/scancost.jsonl`). End to end, alternating with the code before row 10 (a worktree at `fffe15f`),
  three pairs at load 2.1–3.4, medians: the 142-page file 1102 → 793 ms, the census report 282 → 281, the paper
  95 → 91 (`cost.jsonl`, the `-alt` records) — the gain that remains is on the large file. The
  rest — pruning the resources, the reachability walk, the copier hook — is not optimised.
  **Since 2026-11-15 every Flate content stream the prune reads is inflated twice** (pdf-lib's decode and a strict
  fflate inflate that must agree — `.claude/rules/redaction.md` § "The DECODER changed too"): on Publication 17's
  1,007 streams, 144–201 ms of decode became 308–487 ms, about 2.1–2.4× (load ~5.6,
  `var/claude/depup-p0/checkcost-v3.jsonl`) — the price of refusing a stream the two decoders read differently.
  Not measured end to end.
- **The prune reads a page with pdf.js's own syntax and operator rules, and refuses an operand of the wrong type
  (since 2026-10-17), within four bounds.** It ends an inline image by its filter and pdf.js's `EI` rules, reads
  arrays, dictionaries, comments and references as pdf.js's parser does, applies pdf.js's operator table and operand
  counts, and reads a page's content streams as pdf.js does — back to back until pdfjs-dist 6.5.438, a line break after
  each since (2026-11-14). Until 2026-10-17 a JPEG inline image, a comment inside an
  array, two content streams read with a line break between them, or an operand pdf.js's evaluator stops on (`5 TJ`,
  then the rest of the page is not drawn) could hide a `/Fm2 Do` that the prune counted as drawn, keeping a removed
  page's form in the file (S10-1, R2S-1, R2C-1, R3S-1). The export now refuses where pdf.js's lexer, parser or operator
  reader stop reading the page; on any operand that is not of the type the PDF specification gives its operator
  (pdf.js stops on some of these and skips others — refusing them all is the safe side, and no corpus page or form
  has one); on a pattern name that names no tiling or shading pattern; and where it cannot follow pdf.js (a filter
  given by reference, an inline image inside an array or dictionary, among others). The bounds: **(1)** the prune does
  not track the colour space, so a pattern a kept page names with `scn`/`SCN` is kept under any colour space, while a
  viewer draws one only under a Pattern colour space — a removed page's pattern can stay in the file's bytes, drawn by
  nothing — and a numbers-only `scn` under a Pattern colour space, where pdf.js stops reading the page, is read past
  (plan row 33); **(2)** a page holding many inline images whose JPEG or ASCII85 data never ends costs time quadratic
  in its size, on the main thread — 3.6 s for a 248 KB stream (plan row 34); **(3)** the reading follows pdf.js
  6.5.438 (re-derived 2026-11-14 from 6.3.289), and only its operator table is re-derived by a test, so a pdf.js upgrade that changes its parser can diverge
  until the oracle tests catch it; **(4)** pdf.js's evaluator was audited, not mirrored, and it also stops — or empties the
  page — on what a well-typed operand RESOLVES to: a `/Font` resource that is not a dictionary, an inline image's
  `/OC` or a filtered image mask that fails to decode, a marked-content `/MCID` or graphics-state value of the wrong
  type, a `Do` name equal to pdf.js's own inline-image cache key; and inside a Type3 glyph, which pdf.js runs with no
  error recovery, any error (a name the resources lack is enough) empties that whole glyph, a form it drew BEFORE the
  error included (round 5, R5C-3). A kept page that names a removed page's form after
  such a point keeps that form in the file, though pdf.js never paints it there; everything after the stop is the kept
  page's own content and is exported as written either way. Each shape needs a malformed or deliberately built file,
  and each predates the 2026-10-17 change (plan row 35). These are the stops the audit found: a stop it missed is read
  past the same way. No corpus file has an inline
  image in a drawn stream; **(5)** a shading pattern's graphics-state soft mask (its `/ExtGState` `/SMask` group) counts
  as drawn: PDF 32000 Table 76 has a viewer apply it and pdf.js ignores it, so a removed page's form drawn only through
  such a mask stays in the file (developer ruling 2026-10-17, R5S-2); **(6)** a stream's own `/Resources` are read as
  drawn through only for a form (`/Subtype /Form`), a tiling pattern, a page's content and an annotation's appearance
  — a shading, a shading pattern, an image and a Type3 glyph procedure draw nothing through theirs, as in pdf.js
  (round 5, R5S-1) — so a soft-mask group that lacks `/Subtype /Form`, against the specification, keeps none of its
  own entries a removed page also reaches: a drawing lost, never a leak.
- **When a page is left out, a link whose target is a structure element (PDF 2.0) is removed, and a structure
  destination (`/SD`) is dropped from a link that also names a page.** The structure tree is never exported, and copying it would carry
  every page's marked content.
- **A widget's icon (`/MK`) is kept with the widget**, even when the removed page draws the same icon form — and so
  are a kept annotation's other appearance states (`/AP /D`, `/RO`), a movie poster, a screen icon, a media clip's
  form and a trap network's fonts (round 7, R7-S-11). A page whose content is split into several streams, one of them
  marked `/Subtype /Form` that no page draws as a form, keeps what that stream's own resources name (R7-S-7).
- **A link to a page outside the export is removed together with its appearance**, so a link drawn with a visible
  appearance disappears from the kept page (R7-C-7, a consequence of the 2026-10-08 ruling). In a PDF that is a link
  to a deleted page or one outside an extracted range. A single-page download, a page exported as an image, a
  thumbnail and a redacted page's image each copy ONE page, so there a link to ANY other page loses its appearance
  (R8-K-5).
- **A tiling pattern two kept pages draw keeps what both draw through it** (every kept page is read before any is
  copied, R8-C-2) — but when a form with resources of its own or an annotation appearance is what draws the pattern,
  that drawing is read during the copy, after the pattern may already be copied, so a font only it uses through the
  pattern can be missing (a substitute font is drawn; nothing leaks). Not measured on a real file.
- **The catalog and page tree are never copied by reference, even with every page kept.** A signature's
  `/Reference` to the whole document loses that target in every export; the document is rebuilt, never carried.

### From limits row 27 — Compress → shrink images (2026-09-27)

- **What "shrink images" leaves alone, on purpose.** It re-saves an embedded JPEG only when it can measure
  where the image is drawn and knows the re-save keeps its meaning. Left at full size: images stored in any
  other format (PNG-style Flate, JPEG 2000, JBIG2 — shrinking those means a new encoder); CMYK, Lab, indexed and
  one-channel ICC JPEGs; images with a `/Decode` array, a colour-key mask or an `/SMask` carrying `/Matte`; and any
  image also drawn by an annotation appearance, a pattern, a Type3 glyph or as another image's mask — or through a
  resource dictionary one of those shares — because its size there is not measured. A content stream the walk
  cannot follow (a malformed `cm`, a name it cannot resolve) leaves every image it can draw untouched. A gray JPEG
  comes back as RGB, since a canvas writes three channels.
- **A cropped image is kept whole.** Shrinking re-saves the entire photo, including any part a crop hides.
- **Colour conversion is off, not tested.** The decode passes `colorSpaceConversion: 'none'`, so a JPEG carrying
  its own ICC profile keeps its samples; no fixture carries one.

### From the WS8 design probe (2026-09-24)

- ~~**A layer the source switches OFF is visible in every PDF export**~~ — **FIXED by WS8 step 5 (2026-09-24).**
  `/OCProperties` lives on the catalog and `copyPages` never copied it, so the export had no optional-content
  configuration and every viewer drew every layer (measured: the OFF layer's band 0 dark pixels on the original, 307
  on the copy). Every export that copies source pages now carries the source's layer settings, copied with the same
  object copier as the pages so the groups the page references and the groups the settings list stay one object
  (`src/export/copySourcePages.ts`) — the PDF exports, the page as image, the thumbnail and the redaction rasteriser.
  One bound: an export combining two or more sources that EACH carry layer settings, where at least one switches a
  layer off, is refused (`toast.exportLayersConflict`) rather than merged — a PDF has one `/OCProperties`, and
  reconciling two means their order, radio groups and base states. Two layered sources whose layers are all ON
  export without either, which hides nothing — their groups stay referenced from the pages with no catalog listing,
  which pdf.js draws as visible; how Acrobat treats that, and the carried settings in general, is unmeasured (only
  pdf.js has been run on these exports). Guards: `tests/export/exportLayers.test.ts`,
  `tests/browser/export-layers.browser.test.ts`.
- **What the viewer check does not compare** (P3, bounds of a fix — WS8, 2026-09-24). The check runs pdf.js on a
  source and on the copy the export builds and compares each page's text (strings and origins) and drawing operators
  with a hash of their numeric operands and colours (per-document ids excluded).
  Not compared: pages pdf.js does not show when pdf-lib holds more — they are never exported; annotation appearances
  (operators are taken with annotations disabled, because the export copy drops the form dictionary and pdf.js
  draws widgets differently without it); a difference confined to a few pixels of a large image — since limits row 13
  (2026-09-26) each painted image XObject's DECODED pixels are hashed too, reduced to 64×64 in a browser (sampled to
  ~16k values without one), so a change that does not survive the reduction is not seen. A file that was locked is
  compared as its unlocked copy with what the locked file shows (2026-12-22). A file pdf.js cannot open at all is refused, as the app cannot open it either.

### From the WS7 closing audit (2026-09-24)

- ~~**The viewer/export agreement check models pdf.js on pdf-lib's parse, and a crafted file can get past it**~~
  — **CLOSED by WS8 (2026-09-24)**: the mirror is gone and the check runs pdf.js itself; none of the ten shapes below gets past it
  — eight refuse with a page mismatch, P6, which pdf.js cannot open, fails with pdf.js's own error, and P5 has LOADED since
  pdfjs-dist 6.5.438 because pdf.js itself now shows the page pdf-lib holds (it clears a rejected stream's `streamState`,
  #22375; dependency-upgrade-2026-11 P4) — pinned by `tests/utils/ws8AuditShapes.test.ts`. Kept for the record: A branch-by-branch audit of pdf.js 6.3.289's cross-reference reader
  and page walk against `src/utils/pdfLoadGuard.ts` measured ten shapes that show one page and export or sign
  another while the guard loads the file: a `%startxref` comment after `%%EOF` (pdf.js takes it), a
  cross-reference stream without `/Type /XRef`, a table hidden inside stream data, a middle table short of rows,
  a non-first subsection `1 N` with a free first row, a row offset written `100.0` or `+100`, an entry landing on
  `4 0 obj` text inside another object, a `/Type /XRef` stream without `/W` before a good one, a page tree listing
  `5 0 R` and `5 1 R` (pdf.js caches objects by number), and a linearization dictionary with `/P null`. One cause:
  wherever the two libraries tokenize the same bytes differently, the mirror sees a success pdf.js did not have or
  compares nothing. The 15 real files are unaffected. Closing the class needs pdf.js itself run and compared per
  page, not a closer mirror — see `docs/ws7-certification-record.md` § Closing audit. The audit's one false
  refusal (a table declaring more or fewer rows than it has) is FIXED.

### Superseded by WS8 (2026-09-24)

- Four bounds written for the cross-reference / page-tree mirror of WS7 rounds 13, 14 and 17 — a second
  cross-reference stream after a rejected one, what the page-order check did not compare, cross-reference
  streams not decoded as pdf.js does, and what the viewer/export agreement check still did not compare —
  described code that WS8 deleted when it replaced the mirror with pdf.js itself. The current bounds are
  "What the viewer check does not compare" above. Their text is in git history:
  `git log -S 'What the page-order check does not compare' -- KNOWN_ISSUES.md` (collapsed by limits row 30).

### From WS7 round 14 (2026-09-13)

- ~~**A damaged file pdf.js repairs while opening can be refused**~~ — **CLOSED by WS7 round 16 (2026-09-14).**
  pdf.js checks the first and last page as it opens a file and, when an entry on the way to one lands on the
  wrong object, rebuilds its table by scanning (`checkFirstPage` / `checkLastPage`, including the whole-tree walk
  the last-page check falls back to). PDFturbo now mirrors those walks and compares nothing for such a file.
  The bound this left — pdf.js takes a linearized file's first page and page count from its linearization
  dictionary — is closed by WS7 round 17, which mirrors both.

### From WS7 round 13 (2026-09-13)

- **A reachable damaged object makes any dropped object refuse the file** (P3, deliberate). Its contents
  cannot be read, so whether it points at a dropped object cannot be decided; the guard refuses rather than
  guess. A file with one reachable damaged object and one unrelated, unused dropped object is refused.

### From WS7 round 10 (2026-09-13)

- ~~**A damaged object in an incrementally-updated PDF can export its OLDER revision**~~ — **CLOSED by
  WS7 round 12 (2026-09-13).** Since the 2026-09-13 upgrade, `@cantoo/pdf-lib` silently drops an object
  it cannot parse when no `endobj` follows, and PDFturbo refuses such a file rather than exporting it
  without the object. The refusal used to look for a reference that resolves to nothing, so when an
  incremental update rewrote an object and the NEW revision was the one dropped, the old revision stood
  in and the export carried stale content. The guard now records when pdf-lib dropped each object and
  refuses unless pdf-lib assigned that object again afterwards; a drop that a later revision replaced still
  loads — since round 13 even when the replacement is the same value as the older revision, which the
  round-12 comparison by value refused. Both are pinned in `tests/utils/pdfLoadGuard.test.ts`, on a file
  built for it.
- ~~**A legal dangling reference can be taken over by pdf-lib's metadata stamp** (P3, pre-existing).~~
  **FIXED 2026-09-26 (limits row 14, C5):** measured, it changed an export — a page whose font `/F2` dangled got the
  Info dict as its font, and pdf.js dropped the text drawn with it ("WORLD") from the export and from a true-edit
  save while the viewer showed it; a later registration (a true edit's font) could take a higher dangling number the
  same way. `loadPdfDocument` now reserves every referenced number (`reserveReferencedNumbers`), so new objects are
  numbered above all of them; a file whose references all lie at or below its largest defined number is untouched —
  0 of 104 corpus files are changed (3 have dangling references, all below it). The walk reads every indirect
  object's dictionary on every guarded load: 22–71 ms on Publication 17 (71,413 objects, first run slowest), about
  5 ms on a 75-page paper — against a pdf-lib parse of seconds. Bound: a reference inside an object pdf-lib keeps as
  unparseable (`PDFInvalidObject`) cannot be read, so its number is not reserved. Pinned in
  `tests/utils/pdfLoadGuard.test.ts` and the browser bundle. The rest of this entry is the original record. When pdf-lib stamps `/Info` on load it registers the dictionary under the next free object number;
  a reference to that number which pointed at nothing (legal — it reads as null) then resolves to the
  Info dictionary. The load guard closes this for DROPPED objects by checking before the stamp, and
  deliberately leaves header-less dangling references alone, because refusing them would reject
  ordinary old files. [Inferred from the mechanism measured for the dropped case.] Since WS7 round 12 the
  guard does not read the file's text at all: it records each drop inside pdf-lib's parser, so text that
  merely reads `9 0 obj` cannot make a legal dangling reference look dropped. Rounds 10 and 11 scanned the
  text for object headers, and that scan could both refuse a legal file and — for a stream with no
  `endstream`, a glued or commented header, or `>> stream` inside a string — accept one pdf-lib had
  dropped from. What the recorder cannot see: bytes pdf-lib never parses as an object (skipped as junk,
  or swallowed by a stream whose end it places too late) are not a drop, so they are not detected; and
  when an object stream fails before its member list is known, ANY reachable dangling or damaged reference
  in that file refuses it, since the lost members cannot be named.
- **Sanitize refuses a file that holds an object it cannot parse**, rather than cleaning it. Such an
  object can hide an active script no walk can see, so a clean report would be false; the cost is that
  a merely damaged file cannot be sanitized. An unreferenced damaged object is swept first and does not
  trigger the refusal. A JPEG packed inside another filter that cannot be opened (damaged Flate data, or a
  PNG/TIFF predictor over it) is refused the same way, since its photo metadata could not be read; the
  message then calls it a damaged object, which a predictor is not.
- **Sanitize does not clean every picture**: metadata inside a JPEG 2000 picture, or in a picture written
  inline in the page content, is kept. A normal Save or Download keeps the metadata of a photo, and so does
  Compress for a picture it does not redraw; only Sanitize sets out to remove it.

### From the WS5 adversarial audit (2026-09-04)

- ~~**Text drawn outside its Form XObject's `/BBox` exports to Word/Markdown/text although it is
  invisible everywhere else**~~ — **FIXED 2026-09-26 (A2).** Each text item is now attributed to the
  form that drew it: marker injection on a throwaway copy of the page, paired with the clip of each form
  placement. An item wholly outside its clip leaves the Word/Markdown/text and CSV/XLSX exports. Real
  files: 5 such runs in 1 of 15 (figure labels in an arXiv paper), each render-confirmed invisible; the
  other 14 files pay nothing, because the attribution runs only on a page where the operator walk sees
  form text outside its box. Bounds: a run that crosses the box edge is one item and exports whole;
  a run that starts after a `TJ` gap or an unpositioned second show op may not trip the trigger and is
  kept; on any disagreement between the copy and the page, or any failure, the page exports as before.
  The editor's own text layer (select, copy, search) still exposes such text; this fix covers the
  exports only. Guards: `tests/browser/form-hidden-text.browser.test.ts` and
  `tests/export/formHiddenText.test.ts`.

- ~~**A disabled crop flag leaves the editor drawing a frame the export ignores**~~ — **CLOSED
  2026-09-04.** It was INTRODUCED in this range (an earlier note called it pre-existing and that was
  WRONG: `d945127`, which added `isEnabled('crop')` to `exportPipeline`, is INSIDE `dfe34ae..HEAD` —
  `git merge-base --is-ancestor d945127 dfe34ae` → not an ancestor. Before it the export honoured a
  stored crop unconditionally. Checking that a commit exists is not checking that it is out of
  range). With `VITE_FEATURE_CROP` off, a restored session showed a dimmed crop frame with LIVE
  grips that still committed `SetPageCropCmd`, while the export emitted the full page.
  **It was deferred as a product call and it was not one.** `main.ts` already removes the crop button
  and `#cropControls` when the flag is off, and `exportPipeline` gates BOTH its paths, so the frame
  was the one surface where the feature outlived its own switch — the seam had already decided, and
  `_renderCropFrame` had simply missed the gate. The alternative reading (keep honouring a stored
  crop on export) contradicts the comment at `exportPipeline.ts:299-303`, which says in as many words
  that a switch killing the button rather than the feature is the opposite of what a kill switch is
  for. Now gated, with the gate placed AFTER the stale-overlay removal so flipping the switch off
  clears a frame an earlier render left behind. Guarded by three cases in
  `tests/core/pageRenderPipeline.test.ts`; sabotage-verified twice — reverting the gate fails the two
  switched-off cases and not the ON control, and moving the gate ABOVE the removal fails exactly the
  leftover-frame case.

- ~~**Redaction over VERTICAL-writing text is UNCERTIFIED**~~ — **CLOSED 2026-09-25** (limits walkthrough A1).
  Measured in real pdf.js on pdf.js's own `vertical.pdf` (dvipdfmx, `Identity-V`) and a synthetic `Identity-V`
  run: a vertical run's ink is centred across its origin and runs DOWN by its advance, while the old footprint
  sat right of the origin and ABOVE it — so it leaked (12 of 14 guard cases red on the old code) and dropped
  text a redaction above the column never touched. `isItemRedacted` now branches on pdf.js's `dir: 'ttb'`.
  Remaining bound: ±0.6 em across and 0.1 em past each end covers every measured shape; a font whose `/W2`
  vertical metrics place ink further out is not covered (`getTextContent` does not expose them). Guards:
  `tests/browser/redaction-vertical.browser.test.ts` (14) and the vertical block in
  `tests/utils/flowDocRedaction.test.ts`.


Thirty findings across three lenses. The P0 and both P1s were fixed in that stream under TDD, as
were the trivial P2/P3s; what follows is everything left open, each with the reason it was NOT
landed rather than a bare "todo". Full lens reports: `var/claude/ws5/` (gitignored).

- ~~**OCR "visible" mode places words with no user-rotation term** (P2).~~ **FIXED 2026-09-26 (A3).**
  Each word keeps its reading size from the bbox. Its centre is mapped from the OCR canvas to the
  display by the exact inverse of the redaction burn's mapping, and it carries `rotation = userRot`, so
  on a page the user rotated it lands on, and reads along, the text it came from (measured up to 110pt
  off before). User rotation 0 is the original formula. Remaining bound: the engine still READS the
  canvas at the intrinsic `/Rotate`, so on a page rotated upright by the user it sees the glyphs
  sideways, as before. A word also keeps its rotation if the page is rotated again later, like every
  element. Guards: `tests/browser/ocr-visible-rotation.browser.test.ts` (10 + 2 visual) and the A3
  cases in `tests/handlers/ocrHandler.test.ts`.
- ~~**FileAttachment annotations survive `sanitizePdf`** (P2).~~ **CLOSED 2026-09-05** by developer
  ruling: the whole paperclip annotation goes, with its `/Popup` (from whichever page lists it), and
  BOTH `/FS` and `/AF` are deleted on the dict itself so the file leaves the bytes even when a reply
  note (`/IRT`) or a popup still references the annotation — removing it from `/Annots` alone left the
  payload reachable for the sweep, which is the reference-deleted, payload-serialised shape WS5 P1
  found. The first version cut `/FS` only; a post-push review found a paperclip carrying `/FS` AND
  `/AF` kept its file with the flag saying removed (P0), fixed the same night. `/AF` now goes on every
  annotation, field and bookmark, not only the catalog and pages. The same ruling widened sanitize to the
  non-JavaScript egress action class (`/SubmitForm`, `/Launch`, `/GoToR`, `/GoToE`, `/ImportData`),
  spliced at every chain position like scripts. WS7 round 9 then found the walks' blind spots — `/AA`
  inherited through `/Parent` (page-tree root, unlisted field parent), a Filespec shared with kept media,
  XMP and `/AF` on XObjects, a paperclip reachable only through `/Fields`, and the paperclip's own
  scripts — closed by a backstop over every dictionary in the file and by cutting the embedded stream on
  the Filespec itself. Guards: three blocks in `tests/utils/pdfSanitizer.test.ts` — 15 (the ruling), 5
  (the `/AF` review), 11 (round 9; the twelfth code finding, opcGc, is pinned in `tests/docx/opcGc.test.ts`) — sabotage-verified with the figures in CLAUDE.md § PDF sanitizer.
- ~~**An overlay text link is lost on the RASTER export path**~~ — **CLOSED 2026-09-25** (limits
  walkthrough A4). The rasteriser now reads the temp page's links after the overlays are baked —
  source links that survived the annotation strip AND overlay links — keeps each `/S /URI` link whose
  URL passes `sanitizeLinkUrl` and whose rect meets no redaction, and re-creates it FRESH on the image
  page, mapped through the same viewport and clip offset as the crop. Not carried: links that meet a
  redaction (including an overlay link stacked under one), `GoTo` links (their destination page is
  gone), and any non-web scheme. Guards: `tests/export/rasterLinks.test.ts` (19) +
  `tests/browser/redaction-raster-links.browser.test.ts` (10 — four rotations, source `/Rotate`,
  source CropBox origin, two crops, a pixel under every re-added rect).
- ~~**A text element's lines below its stored box escape the blank-page drop** (P3).~~ **CLOSED
  2026-09-26** (limits walkthrough A5). Reachability was VERIFIED, not unlikely: the default 200×30 box
  at 14pt draws its SECOND line at baseline y+29.4, i.e. below the box, and a long line runs past the
  right edge because the bake never wrapped then (it does since 2026-12-22, `export-4`). Reproduced first — a redaction clear of the stored box but
  across the overflow left the line as live text in the PDF and in the Markdown export — then fixed by
  testing the DRAWN extent: `textDrawnFootprint` (`src/export/textExtent.ts`) is the union of the stored
  footprint and every line's drawn box, with line positions from `layoutTextLines`, the same function
  the bake draws with. One finding on the way: pdf-lib's `widthOfTextAtSize` applies kerning while the
  bake draws un-kerned `Tj`, so a kerned line inks past its measured width (by over 1 em for Times-Bold
  "AVAVAVAVA" at 40pt), and the same holds for the Latin runs of a mixed Arabic line; the
  footprint uses the un-kerned advance. Guards: `tests/browser/redaction-text-overflow.browser.test.ts`
  (5), `tests/browser/text-extent-ink.browser.test.ts` (33 — every inked pixel inside the footprint
  across 26 configs, and the drop's decisions both ways) and `tests/export/textExtent.test.ts` (6).
  Stated over-drop bounds are in `SECURITY.md` § "Dropping is blunt by design".
- **A page thumbnail shows the page, not everything on it** (P3): typed form values never appear in it, and a watermark
  added or changed after a drawing shows only once that page is edited again. The exported file is right in both cases.
- ~~**A failed redaction render degrades to an un-redacted THUMBNAIL** (P3).~~ **CLOSED 2026-09-26**
  (limits walkthrough A6). `renderThumbnailWithOverlays` now REJECTS when a page carrying a redaction
  cannot be rendered — a bake error, a refused source load, a missing source document or no canvas
  context — and the thumbnail panel shows a visible "Preview unavailable" tile instead of the plain
  source raster. An unredacted page keeps the old fallback (its plain raster hides nothing). The failure
  is not cached, so the next re-render tries again. Guards: `tests/export/thumbnailFailClosed.test.ts`
  (5, each rejection case with an unredacted control), the A6 case in
  `tests/ui/pageThumbnailPanel.test.ts` (which also pins the page button's `aria-describedby`, since its
  `aria-label` would otherwise hide the placeholder from a screen reader), and
  `tests/browser/thumbnail-unavailable.browser.test.ts` (5 — the tile is visible, the page image is
  hidden, the text fits in en/fr/ar, and a REAL failure: with the Arabic font unreachable, as offline on
  first use, the live ExportService + panel show the placeholder for a redacted page and still fall
  back to the plain raster for an unredacted one).
- ~~**`getPageCropBox` falls back to a MediaBox-derived box with a hardcoded (0,0) origin** (P3).~~
  **FIXED 2026-09-26 (B1), and it was a P1 redaction leak, not a P3.** The premise "pdf-lib's
  `getCropBox` essentially never throws" was wrong: it throws on a malformed `/CropBox`, and on a
  MediaBox whose origin is not (0,0) the burn then missed its secret. Three sibling shapes leaked
  through the same function, because it returned pdf-lib's RAW `/CropBox` while every editor coordinate
  is measured against pdf.js's view (CropBox ∩ MediaBox): a CropBox past the MediaBox and a disjoint
  one left the secret visible, and a zero-area one exported a blank Letter page. All four pass the
  source loader. `getPageCropBox` is now a mirror of pdf.js's `Page.view`, and equals pdf.js's
  `viewBox` on all 360 corpus pages (none of which has any of the four shapes). Guards:
  `tests/browser/cropbox-view-parity.browser.test.ts` (18 — parity against pdf.js itself, and the burn
  on the secret for each shape including a rotated one) and `tests/core/exportCoords.test.ts` (11).
- ~~**A page with `/UserUnit` misplaces every overlay, redactions included** (P1).~~ **FIXED
  2026-09-26.** pdf.js scales every viewport by `/UserUnit` (`pdf.mjs:1095`) and the export works in
  plain points, so on a `/UserUnit 2` page a redaction drawn over the secret baked at twice its position
  and the secret stayed visible, in the PDF and the Word/Markdown/text exports. Every viewport in `src/`
  now comes from `pointViewport` (scale ÷ UserUnit), direct `.getViewport(` calls are banned by a test,
  and the text layer's CSS factor is `scale × userUnit` — it was already 1/u the canvas size on such
  pages. The redaction raster and lossy compress, which build a new page from a render, copy the
  source's `/UserUnit` onto it so the page keeps its physical size. Bounds, both consequences of the ruling: at 100% zoom such a page shows at its size in points,
  not its physical size; elements saved in a session before the fix were measured at u times and
  restore scaled by 1/u (no `SCHEMA_VERSION` bump — they exported to the wrong place anyway, and 0 of
  360 corpus pages carry `/UserUnit`). The three rasters (redaction page, lossy compress, page-as-image) multiply their raster scale
  by the UserUnit, so the chosen DPI stays physical. Guards: `tests/infra/pointViewport.test.ts` (5) and
  `tests/browser/userunit-frame.browser.test.ts` (16).
- ~~**CJK text encoded with a predefined Adobe CMap did not show, select, search or export**~~ **FIXED
  2026-09-26 (row 32).** `src/` never gave pdf.js its CMap files, so pdf.js's own `vertical.pdf` showed a
  blank page and extracted nothing. The files are now vendored into `public/pdfjs/cmaps/` and every
  `getDocument` passes them (`withPdfjsAssets`, guarded by `tests/infra/pdfjsParams.test.ts`; behaviour by
  `tests/browser/cjk-cmaps.browser.test.ts`). Bound, like the OCR assets: each CMap file is cached the first
  time a document needs it, never precached, so offline, a document needing a CMap not yet fetched (a
  Chinese one after only Japanese ones, say) shows no text for that font.
- ~~**JBIG2 and JPEG 2000 images drew nothing**~~ **FIXED 2026-09-26 (row 36).** pdf.js loads those decoders
  from `wasmUrl`, which `src/` never passed, so a scanned black-and-white page (JBIG2 is what bilevel
  scanners write) was blank in the editor, thumbnails, rasters and OCR — measured 0 pixels on four of pdf.js's
  own test files. The vector PDF export was not affected. The decoders are now vendored into
  `public/pdfjs/wasm/` and every `getDocument` passes them (`tests/browser/scan-codecs.browser.test.ts`).
  Same offline bound as the CMaps: cached the first time a document needs them, never precached.
- ~~**pdf.js's ICC colour management was off**~~ **FIXED 2026-09-26 (row 37).** DeviceCMYK was drawn with an
  approximate formula (rich black came out slate-blue) and ICC profiles were ignored. pdf.js's colour module
  and CMYK profile are now served and every `getDocument` turns colour management on, as pdf.js's own viewer
  does (`tests/browser/icc-colour.browser.test.ts`). Same offline bound as the decoders: cached the first time
  a document needs them, never precached — offline before that, colours fall back to the old approximation.
- **The searchable-OCR layer ignores the CropBox** (P2, found 2026-09-26, not yet ruled).
  `searchableTextLayer.ts` positions its invisible text with the MediaBox size at origin (0,0) while
  the OCR canvas is pdf.js's view, so on a page whose CropBox differs from its MediaBox, or whose
  MediaBox origin is not (0,0), the searchable text is offset from the words it transcribes. Placement
  only, not a leak. 0 of 360 corpus pages have a CropBox that differs from the MediaBox.
- ~~**`MODE_HINT_KEYS` is not exhaustive by type or test** (P3).~~ **FIXED 2026-09-26 (limits row 8, `d0f218c`):**
  typed `Record<Exclude<ToolMode, 'select'>, string>` and pinned per locale by `tests/ui/modeHintCoverage.test.ts`. Was: all 16 modes are present today, so
  this is a guard gap, not a defect — the sibling `badgeKeys` was made exhaustive AND pinned after
  the signRect drift. Deferred as a one-line follow-up rather than mixed into an audit commit.
- ~~**The vendored Arabic `.ttf` is not precached and no runtime rule matches it** (P3),~~ **FIXED 2026-09-26
  (limits row 10, `50cf966`):** a same-origin `.ttf` runtime rule (`app-fonts`, CacheFirst) caches it on first use, still out
  of the precache; measured on the built app, fetched once and then served offline. README says so. Was: so the Arabic
  overlay and searchable-OCR need network after install, which README's "app shell offline" does not
  say. Deferred: adding it to `globPatterns` grows the install payload, the opposite of the #48
  decision that moved the OCR assets OUT of precache.
- ~~**The PWA guard pins the tesseract caching rule's presence, not its ORDER** (P3),~~ **FIXED 2026-09-26 (limits
  row 9, `babd6c9`):** a case pins the OCR rule above the `.js` catch-all. Was: though the
  comment says the order is load-bearing — reordering keeps the test green while the cores fall into
  the wrong cache. Deferred with the same one-line-follow-up reasoning as `MODE_HINT_KEYS`.
- ~~**Two exports have no production caller** (#54 / #54b):~~ **FIXED 2026-09-26 (limits row 11, `4f3c5fd`):** the File
  menu now has a "Clear recent files" control calling `clearRecentFiles`, and `canUseFsSave` was deleted. Was: `canUseFsSave`
  (`src/utils/fileSystemAccess.ts`) and `clearRecentFiles` (`src/infra/recentFiles.ts`). The first is
  a capability probe nothing branches on — `pickSaveTarget` degrades internally instead, which is the
  better design, so the probe is simply unused. Both are kept as the tests' entry points and as the
  natural hooks for a "save location" hint and a "clear recents" control — until a control exists a
  user clears recents through the browser's site-data settings. Recorded rather than
  deleted, and recorded TOGETHER: the audit found `clearRecentFiles` first and the sibling only on
  the next round, which is the pattern this list exists to break.

- ~~**The live OCR `status` string is dropped** (P3):~~ **FIXED 2026-09-26 (limits row 12, `0b25e8b`):** the label now
  reads "Loading the OCR model…" until recognition starts, then "Recognizing text…"; an engine status it does
  not know keeps the current label (`src/ocr/ocrStatus.ts`). Was: `ocrHandler` emits `{progress, status}` while the
  callback is typed `{progress}`, so the modal shows a static "Recognizing text…" through model
  download and recognition alike. Deferred as a UX improvement, not a defect.
- ~~**The viewer check cannot tell two same-size images apart** (P3):~~ **FIXED 2026-09-26 (limits row 13):** each
  page's fingerprint now carries a hash of the decoded pixels of every image XObject it paints (see "What the viewer
  check does not compare" for the 64×64 bound). Was: an image reaches pdf.js's operator list only as an id, a width
  and a height, so a file whose image object is defined twice with different pixels showed one picture and exported
  the other (`buildDupImagePdf`, pinned in Node and in Chrome). Cost, measured on the heaviest corpus paper (75
  pages, 83 images, the largest 19 megapixels): +3.4 s per fingerprint pass, almost all of it waiting for pdf.js to
  hand over the decoded images; the reduction itself 149 ms, the longest main-thread step 36 ms. The pass runs when
  a file opens and is cached, so it does not lengthen an export. Wrong refusals: none on 89 more public PDFs
  (`scripts/viewer-corpus-fetch.sh` — 44 IRS forms, 15 publications and instructions, 30 arXiv papers) in Node, and
  none on the same files plus the 15-file corpus in Chrome. Bound: an image pdf.js does not hand over within 30 s
  fingerprints as missing on that side, so a slow decode (a very large scan on a slow device — not measured, the
  corpus ran on a desktop) refuses the file, and `viewerVerdict` keeps that verdict until the file is opened again.
- ~~**Lock PDF left an inline annotation in plaintext** (P3, a stated bound in `SECURITY.md`):~~ **FIXED 2026-09-26
  (limits row 15):** a locked export first registers every annotation written inline in a page's `/Annots` as its
  own object, so it lands in an encrypted object stream. Was: pdf-lib writes page dictionaries outside object
  streams, so such a note's text or a link's URL was readable in a text editor, and pdf.js with the password read it
  as garbage. Pinned on all six locked entry points in `tests/export/exportPasswordSave.test.ts`.
- ~~**A signature drawn on a redacted page landed displaced** (P3, recorded in CLAUDE.md only):~~ **FIXED 2026-09-26
  (limits row 16):** the signer signs the assembled document, where a redaction-bearing page is rebuilt as an image
  at origin (0,0) with its rotation baked in, so the prefilled position was off by the crop origin, and rotated at
  90/270. The prefill now assembles that one page the way the export does, reads its box and maps onto it. Measured
  in Chrome at every rotation, with a crop and with a page crop. Cost: picking a rectangle on a redacted page
  rasterises that page once (about a second on a loaded machine), and only that page.


- **Arabic locale strings** — reviewed 2026-07-30: all 31 then-unverified keys were validated by a
  native speaker, and that pass changed no value. The fifteen values added or re-worded after it —
  `toolbar.exportXlsxTitle`, `badge.signRect`, the six `toolbar.cropMargin*` keys,
  `toast.cropMarginsTooLarge`, the three re-worded on 2026-08-05 to match the hide-vs-remove grades
  (`toolbar.cropTitle`, `toast.modeHint.crop`, `toast.redactionPlaced`), the two added by #54b
  (`toolbar.recentFiles`, `toast.recentFileUnavailable`) and `toolbar.sanitizeTitle` — plus the two
  UNRECONCILED marker sets (`formatting.*` Slice 2, `modal.signers.*`) were **CLOSED BY DEVELOPER
  RULING on 2026-09-13** ("consider the arabic review done"). That is a ruling, not a second native
  read, and it is recorded as one. **207 values are pending** (counted against `ar.json` by script on 2026-12-22: 72
  before, 135 since) — the phone layout's 108 `phone.*` keys and `toolbar.install` (2026-12), the twenty-six of the
  whole-app audit (2026-12-22: `docxEditor.confirmClose`/`image`/`keptObject`/`pastePicturesSkipped`, `docxToolbar.blockType`,
  `modal.help.actions.Enter`, `findbar.keepHighlightTitle`/`replaceAllTitle`, `sign.error.LOCK_ACTIVE`/`UNSUPPORTED_KEY`, `toast.bookmarksLeftOut`, `charsNotDrawn`,
  `docxExported`, `extractUnreadable`, `imageExported`, `mdExported`, `notesCut`, `ocrPageChanged`, `pdfStaysLocked`, `redactionNotCovered`, `savedWithoutPassword`, `sessionInOtherTab`, `sessionNeedsPassword`,
  `unsupportedFields_one`/`_other`, `toolbar.exportTableTitle`), the 41 phone-signature-pad keys (`pad.*` 19, `modal.signature.*` 22 — the pad page f251f30, Sign on phone + Import image 16906ff, Scan 3cd3054, the pad's ink controls (7b, `pad.color`/`width`/`widthDown`/`widthUp`), the full-screen controls (row 11, `pad.fullscreen`/`exitFullscreen`/`rotateHint`), the flattened-image refusal (7b W22-F, `modal.signature.importError.flattened`); 2026-11-10/12, all new, session-written), then `toolbar.addTextTitle`, `toolbar.signersTitle`, `formatting.fontSizeDownTitle`, `toolbar.ocrTitle`, `toolbar.signCertTitle`, `formatting.fontSizeUpTitle`, `toolbar.editTextTitle`, `toolbar.exportDocxTitle`, `toolbar.exportMdTitle`, `formatting.superscript`, `formatting.subscript`, `formatting.bulletList` and `formatting.numberedList` (re-worded so the accessible name starts with the visible text, WCAG 2.5.3, axe-core 4.14 on 2026-11-10) and `toolbar.langAria` (new, same change), `toast.trueEditDecorationSkipped` and `toast.trueEditFontSubstitutedDecorationSkipped` (new, milestone 2), `toast.exportResourcesUnreadable` (new, SEC-1,
  2026-10-08) and the fourteen below (this line said three from WS7 round 10 on and
  missed five later keys: `toast.pdfLoadRefused` (WS7 round 15), `toast.exportLayersConflict` (WS8),
  `thumbnail.previewUnavailable` (A6), `toolbar.clearRecentFiles` and `progress.ocrLoadingModel` (limits rows
  11 and 12), all session-written; limits row 23 then added `toast.flattenAnnotationsSkipped` and re-worded
  `toast.flattenDone`, limits row 27 added `modal.compress.modeImages` and `modal.compress.hintImages`, and limits row 30
  re-worded `toolbar.compressTitle` (it named two of the three compress modes) and `toast.ocrRotatedUnsupported`
  (it said rotated pages were unsupported; only a `/Rotate` that is not a multiple of 90 is)).
  `toolbar.sanitizeTitle` had UNDER-claimed
  since `8ae525c` deleted a word and the 2026-09-05 scope widening left it behind, so it was re-worded
  the same day to the English and French scope — by the session, not by a native speaker, so the new
  wording starts `[Unverified]` like any new value. WS7 round 10 added two more the same day,
  `docxEditor.pdfImagesSkipped`, `toast.sanitizeRefusedInvalidObject`, also written by the session. This list lived in four prose copies and drifted
  three times (11 / 12 / 14 / 15) before the closure; `CLAUDE.md` § "The hide-vs-remove audit" is the
  count's home. Outside the count (not an `ar.json` key): two Arabic passages of `public/privacy.html` are
  session-written and unreviewed too — the **Camera** paragraph (added 2026-11-11 for the phone signature pad) and the
  whole **local storage** list (التخزين المحلي: its intro, the IndexedDB, localStorage, sessionStorage and Cache Storage
  items and the two closing sentences, "stored unencrypted" and "clear this site's data"; the recent-colours clause added 2026-11-12 in 7b B, the
  rest rewritten the same day for panel round 4, R4-1). **RTL rendering was not part of that review** — see ceiling C18 (select/copy/search precision); C19 (tashkeel/GPOS in the overlay) was fixed by limits row 25.
  Overlay bracket mirroring and RTL list-marker placement were fixed by limits row 25 (2026-09-27): brackets, `•`, `-` and `%`,
  which the Arabic font has no glyph for, used to draw as empty boxes and extract as U+0000. Two bounds remain: a mirrored
  guillemet extracts as its mirror (`«` drawn as `»` copies as `»`, as in any viewer's copy of such a PDF), and the export
  resolves a line's direction from its first strong letter, while the editor honours the box's RTL/LTR toggle. (Until
  2026-12-22 the export also right-aligned every Arabic line; it now follows the box's alignment.)
- Crop: numeric per-edge **margins** SHIPPED 2026-08-04 (converted per page); resizable **handles**
  SHIPPED 2026-08-05 (8 grips, clamped so a drag cannot invert the rect). **Aspect-ratio-aware
  apply-to-all SHIPPED 2026-09-04**: a drawn crop now maps onto every page as a PROPORTION of that
  page's own box rather than as one absolute rect clamped to it, preserving the crop's shape (a
  uniform scale, so it is not stretched on a page of a different aspect ratio) and its relative
  position (the centre, not the corner). Exactly the identity on a uniform document.
- **XLSX table export** — DONE (2026-08-04): `src/export/xlsxWriter.ts`, no new dependency (XLSX is OPC,
  written with the fflate `zipSync` this repo already uses for DOCX). Shares table detection with the CSV
  export, and writes numeric cells as real numbers so a price column can be summed.
- ~~Open-via-picker + recent-files for the native save dialog.~~ **SHIPPED 2026-09-04 (#54b)** —
  `showOpenFilePicker` where available, handles remembered in an IndexedDB `recent` store, and a
  recent-files list in the File menu with permission re-requested at click time. The plain
  `<input type=file>` path is untouched, so browsers without the API are unaffected.

> Releasing any escape hatch is a deliberate, per-need decision — most cost multi-MB dependencies,
> significant build complexity, or the no-backend privacy promise. **EH-E is released (2026-08-04) for
> the CSV *and* XLSX table exports**, which was possible precisely because it costs none of those three:
> no dependency, no WASM, no backend — only an algorithm and a confidence gate. Both exports call the
> same `_resolveTableGrid`, and the harm reasoning is identical for each: the fallback runs only when the
> user has explicitly asked for a table. EH-A through EH-D remain un-greenlit.
