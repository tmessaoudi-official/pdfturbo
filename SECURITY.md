# Security Policy

## Supported Versions

| Version | Supported |
|---------|-----------|
| latest (master) | Yes |

## Reporting a Vulnerability

**Please do not report security vulnerabilities in public GitHub issues.**

Use GitHub's private [security advisory](https://github.com/tmessaoudi-official/pdfturbo/security/advisories/new) to report vulnerabilities confidentially.

Include:
- A description of the vulnerability
- Steps to reproduce it
- Potential impact
- Any suggested fix (optional)

You can expect an acknowledgment within 48 hours and a resolution within 14 days for confirmed issues.

## Scope

This is a **client-side only** application — no server, no database, no user accounts. All PDF processing happens in your browser. All libraries (pdf.js, @cantoo/pdf-lib, and others) are bundled via npm — no CDN dependencies, no external network requests at runtime.

Security concerns most relevant to this project:
- XSS via malicious PDF content
- Malicious PDF files causing unexpected behavior in pdf.js
- Privacy: PDFs are processed locally and never uploaded anywhere
- Dependencies: the deploy fails on any high advisory (`npm run audit:gate`); its exemption list is empty since
  2026-11-10, when node-forge 1.4.3 fixed GHSA-86w9-cpqp-85rv (the app verifies RSA signatures with WebCrypto either way;
  see `KNOWN_ISSUES.md`).
- The phone signature pad (2026-11-11): a scanned QR code and an imported signature image are untrusted input — the
  PTSIG frame decoder (our code, which reads the text a QR code carries) is strict and fuzzed; the zxing-cpp reader that
  finds a QR code in a camera frame is third-party, NOT fuzzed here, and runs in its WebAssembly sandbox, handing back
  only text to that decoder. An image is size- and pixel-capped and re-encoded, and only ever becomes pixels on a
  canvas. A scan's ink colour and width are validated and clamped, then also set the PC's colour and line-width
  controls and the pad link it hands the phone. The pad link's `#fragment` (language, ink colour, width, the PC canvas width) is untrusted input too — anyone
  can hand a phone a crafted link: each field is read strictly (6 hex digits, bounded integers, a known language), a
  bad one falls back to its default, and the values only ever set the pad's ink and its labels. The camera runs only while scanning, frames are decoded on the device and never stored or sent, and every
  track stops on every exit (`.claude/rules/signing.md` § "The phone signature pad"; `public/privacy.html` § Camera).
  A camera permission is granted to the site's ORIGIN, and the app is served from a GitHub Pages origin shared with
  every other Pages project of the same account (`/pdfturbo/` is only a path): choose a one-time permission where the
  browser offers one, or revoke it after scanning.

## Hiding is not removing — which tool actually deletes content

Several tools make content *stop being visible*. Only some make it *stop being in the file*. If you are
removing something confidential, the difference is the only thing that matters — so here is every
surface, graded. Rows marked **[pinned]** have a test that builds a file, performs the operation, and tries to
recover the content — with pdf.js in `tests/browser/hide-vs-remove.browser.test.ts`, or, for the cross-page shapes
in the note below, by scanning the exported file's bytes in `tests/export/copySourcePages.test.ts` and
`tests/browser/redaction-orphan-leak.browser.test.ts`. Some of those drive the real export assembly (shape,
redaction, and the cross-page shapes); the others exercise the underlying operation directly, so they prove the
mechanism behaves as described rather than that every export path invokes it. Unmarked rows were established by
reading the code. Both are said plainly instead of implied to be measured.

> **A page that linked to a removed page used to carry it back (found 2026-10-07, fixed 2026-10-08).** When a page
> you kept referred to a page you removed — redacted, deleted, or left outside an extracted range — through an
> internal link (a contents page, "see page 5") or a form field with boxes on both pages, the exported file
> contained the removed page whole, as an object no viewer showed but whose text was readable from the file's bytes.
> It reached every PDF output built from copied pages, the signed, sanitized and compressed files included —
> except **Compress → flatten to images**, whose output holds only pictures of the pages. The export now answers
> every reference to a source page itself instead of copying it: a link to a **redacted** page opens its image
> page, a link to a **deleted or out-of-range** page is removed (a jump chained behind another action, in `/Next`,
> stays and goes nowhere), and a form field keeps only the boxes on exported pages. The same fix repaired internal links by page reference — every one of them used to open page 1 — and
> stopped an annotated page from being stored twice.
>
> **The other routes, all closed the same day, and the one way it refuses.** A removed page also reached a kept one
> through: a form field whose *sibling* (same parent, boxes only on the removed page) held a typed value; a field an
> action on a kept page names (a reset or hide button); a signature's reference to the whole document; a page
> dictionary left outside the page tree by an export made before the fix; and **shared resources** — one
> resources dictionary, or one of its sub-dictionaries, listing every page's images, forms, fonts and graphics
> states. FPDF writes one such dictionary for the whole file, and FPDI's templates carry it on their own forms
> [Verified: setasign FPDI `FpdfTplTrait` writes `/Resources 2 0 R`], so it reaches a kept page through the page,
> a form or pattern it draws, an annotation's appearance or a Type3 font. Wherever a kept page, form, pattern,
> appearance, font or form field's default resources shares resources with a removed page, the export keeps only the
> entries it draws — the way pdf.js reads it, including a font set through a graphics state, a page whose content
> stream carries resources of its own, and a page's content read with pdf.js's own syntax and operator rules, an
> operand of the wrong type refused (since 2026-10-17: a picture's data, a comment inside a list, two content streams
> read as one, or an instruction of the wrong type that makes the viewer stop reading the page could hide a drawing instruction
> the export counted and no viewer runs, and resources attached to a shading, a picture or a glyph — which no viewer
> draws through — or an empty entry hiding a removed page's one were counted as drawn; the bounds of that reading are
> listed in `KNOWN_ISSUES.md`). When that drawing cannot be read, so what it draws is unknown, the PDF exports **refuse** with a
> message rather than guess; **Compress → flatten to images** still works on such a document. Each of these shapes
> is pinned by a test that finds the removed page's text in the source and not in the export
> (`tests/export/copySourcePages.test.ts`, `copySourcePagesInventory.test.ts`, `copySourcePagesRound7.test.ts`,
> `copySourcePagesRound8.test.ts` and `inlineImagePdfjs.test.ts` in the same folder, and
> `tests/browser/redaction-orphan-leak.browser.test.ts`; `prunePdfjsDifferential.test.ts` checks the page reading
> against pdf.js without exporting). **Not covered,
> and stated:** a carrier reached some other way than these is not ruled out; a pattern a kept page names with
> `scn` under a colour space that is not a Pattern one is kept, though no viewer draws it there, and a numbers-only
> `scn` under a Pattern colour space, where pdf.js stops reading the page, is read past (plan row 33); where pdf.js
> stops reading a kept page, or drops its whole drawing, on a malformed resource — a font resource that is not a
> dictionary, an inline image's optional-content reference or a mask that fails to decode, a marked-content or
> graphics-state value of the wrong type, a form named like pdf.js's internal inline-image key, or any error inside a
> Type3 font's glyph, which empties the whole glyph — a removed page's form
> the kept page names after that point is kept, though pdf.js never paints it there (the rest of the kept page after
> the stop is its own content and is exported as written; plan row 35); these are the stops a review found, and one
> it missed would be read past the same way; a removed page's form drawn only through a shading pattern's soft mask
> is kept, because the PDF specification draws it there although pdf.js does not (ruled 2026-10-17); a link that names its target by
> a *named destination* is dead in every export (the name table is not copied) — it does not leak, and it does not
> work. Three residues are kept by design, because the kept page needs the object they live in: a **font** shared
> with a removed page keeps that page's glyph shapes and its character map, so which characters the removed page
> used (not their order) can be read from the font; the **names of layers** a removed page alone uses stay in the
> file's layer settings; and **colour spaces** are copied whole. Every object a kept page keeps comes with whatever
> it references: no key the PDF standard defines on a colour space, function or shading names something that draws
> (a graphics state's soft mask and font do, and are pruned like any other owner), but a malformed object carrying an
> extra key carries what that key names. A form field's **icon** (`/MK`) is kept with its widget even when the
> removed page draws the same form. Since 2026-10-08 (round 6) the cut also covers the **structure tree** (a
> structure destination names the whole tree, every page's marked content included), a **field-tree node** without a
> field type that holds a value, and data no viewer draws for the kept page — application data (`/PieceInfo`), a
> thumbnail, a PDF/VT document part, an image's print alternates — which is dropped when it reaches a removed page.
> Round 7 (2026-10-08) closed two classes rather than single shapes: a structure element or form field is cut by its
> **shape** as well as by membership, so one the document's own tree does not list (or lists through an array stored
> on its own) is still cut; and inside an object a removed page reaches, the values written directly in it are dropped
> where nothing kept draws them — an undrawn resource entry (a property list's `/ActualText` in a shared resources
> dictionary), a resource category no viewer reads, and the keys no viewer draws (application data, metadata, associated
> files, measurement data) — while what a kept object shows, such as a shared field's name, stays with it. Metadata,
> associated files and measurement point data joined the undrawn list; a field's value only a removed page's box
> shows is dropped from the copy; a note whose `/P` names a removed page, or that **Flatten** took out of that page's
> list before the copy, is cut; and a kept page whose content is compressed with a **predictor** cannot be read here,
> so it refuses where it must be read. **Stated, not fixed — what needs a malformed or contrived file, or keeps a
> display state:** an annotation on a kept page that points its other appearance states (`/AP /D`, a redaction's
> `/RO` overlay), a movie's poster, a screen annotation's icon, a media clip's form or a trap network's fonts at an
> object the removed page draws carries that object, as the form-field icon does; and a page's content split into
> several streams, one of which is marked as a form though no page draws it as one, keeps what its own resources
> name. Round 8 (2026-10-08, the last round before certification) closed: a resources dictionary written directly on
> the page tree and inherited, which is the removed page's like a shared one; a resources value that is not a
> dictionary but holds the removed page's (an array, a stream), which now **refuses** — pdf.js draws nothing from it,
> and the copy would carry it whole; a stream that names its filter or parameters by their short keys (`/F`, `/DP`),
> which refuses where it must be read; since 2026-11-15, a compressed stream pdf-lib inflates differently from a strict
> inflater (a stored block that claims more bytes than it holds, which pdf-lib pads and pdf.js 6.5 does not), which
> refuses too; a rich-text value (`/RV`) only a removed box shows; a field node only its
> kid's `/Parent` names; a structure element written inline in a link's `/SD` or `/Dest`; a widget written inline in
> a field's `/Kids`; and a note whose page is outside the tree or which lacks its type. **Also stated:** a radio
> group's value names the button state chosen on a removed page (`/V /Yes`), because the kept button inherits the
> value, though it cannot show that state. **And one consequence of the ruling:** a link to a page outside the export
> is removed with its visible appearance, if it has one — a deleted page or one outside an extracted range in the
> exported PDF, and EVERY other page in a single-page download, a page exported as an image, a thumbnail and a
> redacted page's image, which each copy one page alone.
> See `KNOWN_ISSUES.md`.

| Tool | Content is… | Notes |
|---|---|---|
| **Redaction** | **removed** | **[pinned]** The page is rasterised, so the text is genuinely unextractable — and so is the *rest* of that page's text. That cost is why it is not the default. Web links on that page (`http`, `https`, `mailto`) that meet no redaction are re-created on the image page, where they were drawn (since 2026-09-25); a link that meets a redaction, a link with any other scheme, and a link to another page are not. The Word and Markdown exports leave out a link that meets a redaction too (since 2026-12-22). Applies to a page from a real PDF; see the note below on **blank** pages, on the CSV/Excel and OCR exports, on **vertical (top-to-bottom) text**, and on **source annotations** (a note, stamp or form field under a redaction is now removed with it). |
| **Delete page** | **removed** | **[pinned]** The export is assembled from copied pages; a deleted page is never copied, a link or form field on a kept page that points to it is cut rather than followed, and resources a kept page shares with it keep only what the kept page draws (since 2026-10-08 — the shapes pinned are listed in the note above, with when the export refuses and what is not ruled out). |
| **Edit text → delete** | **removed** | **[pinned]** Surgically removes the string from the content stream, with no rasterisation, so the rest of the page stays real text. Unlike *replacing* text — which can decline on fonts it cannot redraw — deleting is font-agnostic: it blanks the operator that draws the text, so nothing needs drawing. The copy kept for screen readers (`/ActualText`, `/Alt`, `/E`) goes with it, from the marked content and from the structure elements that hold the text (since 2026-12-22). |
| **Compress → flatten to images** | **removed** | The **flatten-to-images** setting only; "lossless optimise" and "shrink images" keep all text, and "shrink images" re-saves each photo whole, including any part a crop hides. Rasterises every page, so it is redaction's grade applied document-wide. |
| **Export page as image** (PNG/JPEG) | **removed** | Rasterises the page, so only what you can see survives. A form field shows the value you typed, or nothing where you cleared it, as in Download (until 2026-12-22 it showed the file's original value). |
| **Extract page range** | **removed** | **[pinned]** Like deleting pages: the new file is built from copied pages, so pages outside the range are never in it — a reference to one is cut, not followed, and resources shared with one keep only what the extracted pages draw (since 2026-10-08; pinned through the real assembly of a range, with the same bounds as Delete page). |
| **Crop** | *hidden only* | A view setting. See below. |
| **Shape / rectangle over text** | ***not even hidden*** | **[pinned]** See below — this is the one that catches people. |
| **Highlight** | *not hidden* | A semi-transparent annotation drawn over the text. |
| **Sanitize** | metadata, scripts, egress, attachments | **[pinned]** Strips `/Info`, XMP `/Metadata` on **every** object (catalog, pages, form and image XObjects, fonts — until 2026-09-05 only the catalog and pages, while this row said "XMP" unqualified), `/PieceInfo` private application data (Illustrator and InDesign embed the source document there), and document JavaScript — including a script reached through an action chain (`/Next`), listed in an array-valued `/A`, attached to an `/Outlines` bookmark, hung as `/AA` on the page-tree root or on a form field that `/Fields` never lists (pdf.js inherits `/AA` through `/Parent`, so both ran after sanitize until 2026-09-05), or a 3D annotation's `/OnInstantiate` — and, since 2026-09-05, the **non-JavaScript actions that reach outside the document**: `/SubmitForm` (posts form data to a URL), `/Launch` (starts an external program or file), `/GoToR` and `/GoToE` (open another document), `/ImportData` (reads a file into the form) and a `/Thread` naming another file. Since 2026-12-22 these and scripts are recognised by what they are, under any key and in any array — a page navigation node's `/NA` and `/PA`, a link's `/PA`. A hyperlink chained behind a removed action keeps working; `/URI` and `/GoTo` links are never touched. Embedded files are removed from the `/Names` tree, as `/FileAttachment` (paperclip) annotations — listed on a page or reached only through a form field, with their Popup removed from whichever page lists it — and as `/AF` associated files on any object (catalog, page, annotation, field, bookmark, XObject). In every case the file's **bytes** leave the exported copy, because the Filespec itself loses its embedded stream rather than only the reference to it: a file that a kept media clip also pointed at is gone too, and that clip degrades to a name-only reference. Every JPEG picture loses its EXIF (GPS position, owner, device), XMP, Photoshop/IPTC and comment blocks and anything put before or after the picture, without being re-encoded or turned (since 2026-12-22; until then a placed photo kept all of it). Remote addresses are cut from what stays: a stream whose data is fetched from another file, the URL or network-share name of a media clip, a movie or any other file specification, the base address a clip starts from, the address naming a media player, and a Flash player's variables when they hold one. Two addresses no media action reads are kept: the base of the document's web links, and the record a captured web page keeps of where it came from. Every claim in this row, including the kept list below, has a test. It does **not** touch page content, and does not claim to: a picture written inline in the page content keeps its metadata, and so does a JPEG 2000 picture. A comment keeps its author, dates and text, because they are what it shows. A file holding an object the sanitizer **cannot parse** is refused rather than passed through with a clean report (since 2026-09-13): such an object can hide a script that no walk can see. So is one holding a JPEG packed in a way the sanitizer cannot open, such as a predictor over it, because its metadata could not be read. What it deliberately keeps: in-document media actions (`/Rendition` without script, `/Sound`, `/Movie`, `/GoTo3DView`, `/RichMediaExecute`). These are **not** inert — a reader plays them when you click (pdf.js does; until 2026-09-13 this row said no browser reader executes them, which was false) — but they no longer lead to a remote address, and removing them would delete legitimate content. The media files they play stay with them (a clip's own file, the `/Assets` of a `/RichMedia` annotation), and a clip may still **name** a local file. |
| **Flatten (form fields and annotations)** | *converts, not conceals* | **[pinned]** See below. |

Every grade above is about **the file you export** — none is about the copy in your browser. To restore
your work after a reload, PDFturbo keeps the opened PDF's bytes in IndexedDB. Redaction and page deletion
do not touch those bytes, so neither removes the underlying content from your own machine. (Editing text
in place *does* rewrite them, so the stored copy is not always the file you opened.) (Deleting
*every* page that came from a given file does drop that file's bytes.) See **Data at rest** below.

### Bookmarks and page labels (since 2026-12-22)

An exported PDF keeps the source's bookmarks and page labels. They are rewritten from their titles and target pages; nothing else
of the source is copied with them. A bookmark to a page that is left out is not in the file, title included. With a redaction
anywhere in the document the file has no bookmarks and no labels, because a title can repeat what the redaction hides, and
the app says so. Two things to know: replacing or deleting text on a page does **not** change a bookmark that repeats it, and
*Sanitize* keeps titles and web addresses, as it does for links on a page (it removes scripts). Extract the pages, or place a redaction, to leave the bookmarks out.

### A note or form field under a redaction used to survive it (fixed 2026-08-29)

If the area you redacted contained a **source annotation** — a sticky note, a FreeText comment, a
stamp, or a form field still holding its value — that annotation's content was drawn back **on top of
the black box** in the exported file, and stayed plainly readable.

This was worse than the leaks fixed on 2026-08-05, which left content *extractable*. Here it was
simply *visible*: the export looked like a redacted page with the secret printed over the redaction.

The cause is an ordering rule in the PDF format. The black box is written into the page's content
stream, but annotations are painted **after** the content stream, so they land above it. Redaction has
always rasterised the page — that part was true — but it rasterised with the annotations still
attached, so they were baked into the image on top of the burn.

Any annotation whose rectangle touches a redaction is now removed before the page is rasterised — on
every export path, at every page rotation, and with or without a crop. (The first version of this fix
got that wrong: it removed the annotation correctly on the PDF export but not on the image export or
the thumbnail when the page was rotated or cropped.)

The page thumbnails fail closed too (since 2026-09-26): if the thumbnail of a page carrying a redaction
cannot be drawn, the strip shows "Preview unavailable" rather than the page without its redaction.
Before, it silently fell back to the plain page image — on screen only, never in a file, but showing
exactly what the redaction hides.

To be precise about what is *tested* rather than merely believed: the PDF-export rasteriser, the
thumbnail and "export page as image" are each driven end-to-end on real pdf.js pixels, at rotations
0/90/180/270 and with a crop. Until 2026-09-02 the image export was the exception — it was covered
only by tests that stub pdf.js at the module seam, so they pinned the option →
viewport/format/save-name wiring rather than the output, and reverting the fix left that one path
green. It no longer does. Two consequences worth knowing:

- **The whole annotation goes, not just the covered part.** A comment that overlaps a redaction by one
  corner disappears entirely. That is deliberate: for a leak filter, removing too much is the only safe
  direction to err in.
- **Annotations clear of every redaction are untouched** and still appear in your export.

### Unusual page-box values could make the black box miss (fixed 2026-09-26)

A PDF page declares its paper size (`MediaBox`) and, optionally, the part of it that is shown
(`CropBox`). The editor shows exactly what pdf.js shows, but the export used to read the `CropBox` as
written. On four kinds of page the two disagreed, and the black box of a redaction was burned in the
wrong place, **leaving the secret visible** in the exported file:

- a `CropBox` that extends past the page's paper size;
- a `CropBox` that does not overlap the paper at all;
- a malformed `CropBox` on a page whose paper does not start at (0,0);
- an empty `CropBox`, which exported a blank page instead (content lost rather than leaked).

None of the 360 pages of the real-file test corpus has any of these shapes, and every one of them opens
normally, so nothing warned you. The export now uses the same visible area the editor shows, and each
shape is tested end to end on real pdf.js pixels, including a rotated page.

**The same day: pages with a `UserUnit` (fixed 2026-09-26).** A PDF can declare that one of its units is
larger than a point, typically for very large engineering drawings. pdf.js drew such a page larger in the
editor while the export placed everything in plain points, so on a page with `UserUnit 2` a redaction
drawn over a secret was burned at twice its position, and the secret stayed visible — in the exported
PDF and in the Word / Markdown / text export. The editor now works in points on every page, so what you
cover is what is removed; this is tested end to end on the real editor canvas. Two visible consequences:
at 100% zoom such a page now shows at its size in points rather than its physical size, and anything you
had placed on such a page in a session saved before this fix reopens scaled down by that factor. Pages
turned into images — a redacted page, "flatten to images" compression and export-page-as-image — keep
their physical size and the resolution you chose.

### Redaction reaches the other exports too (fixed 2026-08-05)

> **Fixed 2026-10-17 — an undo while an export was running (M2R3-1 and M2R3-2, found by the milestone-2 review on
> 2026-10-08).** The Word, Markdown, text and XFDF exports took the annotations once, at their start, but read the page
> list again while they ran: undoing a page delete meanwhile brought the page back without the redaction the delete
> removed, so its covered text or form field value was written to the file under the usual success message. The CSV
> and Excel exports read the redactions only after loading the page's text, so undoing a redaction meanwhile exported
> the cell it covered. Every export now works from one copy of the pages, the annotations and the source PDFs taken
> when it starts — each page and annotation copied as well. The milestone-2 review's fourth round (2026-10-17) found two
> more of the same: the source PDFs were still read live, so undoing a text edit that deleted words, while an export
> ran, put the deleted words back into a file whose copy no longer held the redaction removed after the edit —
> **[pinned]** for Markdown and for the PDF of a document assembled from several files; Word reads the same text through
> the same function, protected by construction; XFDF reads the source too and now reads the copy, though no text edit
> changes what it exports (a form field's value is not page text); and **OCR → "Copy text" /
> "Export to Word"** burned the redactions only after rendering the page, so undoing one meanwhile left the text under
> it to be recognised **[pinned]** — the OCR now copies the page's turn and its redactions before rendering. An undo
> that moves, turns or crops a page or a box in place does not reach a running export either: **[pinned]** for the PDF
> downloads (whole document, one page, a range — turn, crop and box), the CSV export (a box moved) and the OCR (a box
> moved, the page turned); every other export reads the same copy, which is what protects it, without its own test.
> Whether such an in-place undo ever misplaced a burn in a PDF export before the fix was not measured [Inferred: the
> rasteriser read the page's rotation, its crop and the boxes at different moments, with awaits between them]; the
> copy removes the question. The form values, your handwriting (ink), the watermark and Bates settings, the Lock PDF
> password and the file name are part of the copy too (since 2026-12-22), so closing the document during an export
> changes none of them. The fifth round (2026-10-17) found the same race in the other direction — not an export, a write: a text edit
> or an OCR searchable layer is built from the file's bytes over several steps, and an undo or redo landing meanwhile
> was overwritten when the edit was saved, so a deleted word could come back. An edit now refuses to save over bytes it
> was not built from **[pinned]**.

Redaction rasterises the page, which is what makes it removal-grade — but several exports do not go
through that path, and until 2026-08-05 each handed the redacted text back:

- **Table → CSV / Excel** read the page's text directly, so a redacted cell appeared in the file.
- **OCR → "Copy text" / "Export to Word"** recognised the page *before* the box was applied.
- **Export to Word / Markdown / text and XFDF** exported a redacted *text box you had typed* — the PDF
  export removed it, and these handed it back.
  Since 2026-09-27 an XFDF also carries **form field values**; a field whose widget meets a redaction is
  left out — the value you typed and the value the PDF was filled with alike **[pinned]**.
- **A redaction on a blank page** (one you added in PDFturbo, not from a PDF) was drawn as an opaque
  rectangle over text that remained fully selectable.
- **On a rotated page**, the filter that was supposed to protect the Word/Markdown export did nothing at
  90° and 270°, so redacted text leaked there — despite a code comment claiming rotation was handled.

Two more of the same shape were found and fixed on 2026-08-28:

- **Pictures were never filtered at all.** A redaction over an image removed the *words* on top of it
  while the image itself was embedded whole in the Word / Markdown / text export. On a **scanned** page
  that image is the entire page, which is the case redaction exists for — so the tool's core promise was
  inverted exactly where it mattered most.
- **A page with a non-zero CropBox origin defeated the filter completely.** PDF pages can declare a
  visible area that does not start at the origin (common in print-ready and cropped files). On such a
  page the redaction box and the page's text were compared in two different coordinate frames, nothing
  matched, and the redacted text went straight into the Word, Markdown, text, CSV and Excel exports.
  Nothing about the document looked unusual, and every other export path was unaffected.

Two more of the same family were found and fixed on 2026-08-29, both in the Word / Markdown / text
export and both about *where a picture sits* rather than whether it was filtered:

- **A picture wrapped in a "form" escaped the filter.** PDFs often place an image inside a reusable
  container rather than directly on the page — what most tools produce for a stamp or a placed page.
  The filter computed such an image's position without the container's own offset, so it looked for
  the picture in the wrong place, found no overlap with your redaction, and exported it intact.
- **A picture drawn by a stamp or comment escaped it too.** An image painted by an annotation was
  positioned as if it sat at the page's bottom-left corner. A redaction over the stamp therefore
  missed it — and, in the other direction, a redaction that happened to sit in that corner wrongly
  removed a picture nowhere near it.

All of those now remove the content, at every rotation and at any CropBox origin. The limits below are
worth stating rather than leaving you to discover them:

- **A redacted picture is dropped whole.** There is no way to remove part of an embedded image from
  these text-oriented exports, so the whole picture is left out. The practical consequence: on a scanned
  document, *one* redaction anywhere on the page removes that page's scan from the Word / Markdown / text
  export. The PDF export is unaffected — it rasterises, so it keeps the page with the box burned in. Use
  that one if you need the rest of the scan.

- **Dropping is blunt by design.** An element only *partly* under the box is removed entirely, because
  leaving it would leak the covered part. An element you deliberately placed *on top of* a redaction is
  also removed from these exports, even though the PDF export draws it above the box.
  This was re-examined on 2026-09-04 and deliberately left as it is. Clipping the element down to just
  its uncovered part was tried and measured: a PDF clip stops the covered words being *drawn*, but they
  stay in the file — still copyable, and still reaching the Word / Markdown export. It works for
  freehand ink, which is stored as pixels and really can have the covered ones erased (see above), and
  it does not work for anything stored as text or shapes. Removing the whole element is what actually
  removes it.
- **Typed text is judged by where it is DRAWN, not by its box (since 2026-09-26).** A text box does not
  grow as you type, and a long line continues on the next row, so rows can be drawn below the box; the text of a
  box that holds one line only can run past its right edge. Before this date a redaction that missed the box but covered that overflow
  left the overflowing text in these exports and, on a blank page, in the PDF too. Now the test uses
  every line's drawn position. It errs towards removing: a glyph's ink is bounded by the font's own
  outer box, so text a fraction of a letter-width left of its line or just above its box can count as
  covered; all the lines of one text box count as one block, so an empty line between them counts too;
  and Arabic text whose font cannot be loaded counts as reaching the page's right edge, and its bottom too in a box that wraps.
- **Rotation is now accounted for (since 2026-09-02).** A redaction — like any element — can be rotated,
  and the box burned into the export is the rotated one. Until this date every filter tested the upright
  box instead, so content under the parts that stick out was painted over yet left fully extractable.
  Both sides of the test now use the upright box that *contains* the rotated one. That errs towards
  removing more than the box strictly covers rather than less — and for a long, thin redaction it is
  considerably more, not slightly: a 20x260 bar turned on its side is tested as a 260x260 square.
- **A little MORE than the box is removed, by design.** The filter treats a line of text as reaching
  a quarter of its type size below the baseline, because that is where the tails of g, j, p, q and y
  sit and a box covering only those tails must still remove the line. The cost is that a redaction
  placed immediately under a line can also remove text just below it from the Word / Markdown / text
  / CSV / Excel exports. Removing slightly more than you drew is the safe direction for a redaction;
  the PDF export is unaffected.

- **Vertical (top-to-bottom) text IS covered (since 2026-09-25).** Until then it was not: for text set
  in a vertical writing mode, as some Japanese and Chinese documents use, the filter placed the area
  it tested on the wrong side of the text, so a redaction over a vertical column could leave it in the
  Word / Markdown / text / CSV / Excel exports, and a redaction drawn just *above* a column could
  remove it although the box was nowhere near it. The tested area is now measured against where
  pdf.js actually draws vertical text — on pdf.js's own vertical test document and on a synthetic
  one, at every page rotation and with a non-zero crop origin. **One bound:** the area reaches 0.6 of
  a character's size either side of the column's centre and a tenth of a character past its ends,
  which covers every shape measured; a font whose own vertical metrics place characters further out
  is not covered, because the text extraction does not report those metrics. The PDF export
  rasterises the page and removes the content in every case.

- **Freehand ink IS covered (since 2026-09-02).** It previously was not: the ink layer is stamped after
  the burn, so handwriting under a box was composited on top of it and baked into the exported pixels.
  Ink is now clipped to the redactions on the layer's own canvas, which removes the covered pixels and
  leaves the rest of the same stroke intact. A rotated redaction clips by the upright box containing it,
  so more ink is removed than the box strictly covers — considerably more for a long, thin one, and the
  safe direction.

### Deleting an image in the DOCX editor now removes it from the file (fixed 2026-09-04)

The grades above are about PDFs. The **Word editor** used to have a case worth knowing: deleting an
image removed it from the document, but **the image data stayed inside the `.docx`**. An OPC package
is a ZIP, so the picture remained as an unreferenced part that anyone could extract by renaming the
file to `.zip`. It disappeared in the editor and in Word, which is what made it convincing.

**Fixed.** Saving now also removes any picture in the package that nothing refers to any more, along
with the dead reference that pointed at it.

The care is all in deciding what "nothing refers to it" means, because deleting a picture that is
still in use is far worse than leaving a stray one. So the check reads **every** part of the package,
not just the main document — a picture used only in a header, a footer, a footnote or a comment is
kept — and anything it cannot read with confidence is kept as well. Only pictures are ever removed;
no other part of the file is touched. A save that deletes nothing leaves the file exactly as it was.

One thing it does not do: a picture that was already orphaned by some other program before you opened
the file is also collected on the next save. That is the same rule applied evenly, but it means a save
can shrink a file you did not knowingly change.

### A black rectangle over text hides nothing

Drawing an opaque filled shape over sensitive text is the single most common way people believe they
have redacted a PDF, and on screen the result is indistinguishable from a real redaction. **The text
underneath is completely untouched** — select-all/copy returns it, and so does any extraction tool. The
shape is an annotation painted on top, nothing more.

PDFturbo does not claim otherwise, but the tools sit next to each other in the same toolbar, so: if the
goal is concealment, the shape tool is never the right one. Use **Redaction**.

### Crop hides content — it does not remove it

**Cropping a page is a view setting, not a deletion.** PDFturbo writes the PDF `CropBox`, which tells a
viewer to display only that region; the page's full content stream and `MediaBox` are unchanged, so the
cropped-away area is still in the exported file and a recipient can bring it back by removing one key.

This matters because **the obvious way to check gives a false negative**: text extraction (select-all /
copy, or a text-extraction tool) respects the CropBox, so cropped-away text looks gone even though the
drawing operators are still present.

If you need content **actually gone** — a classification banner, a case number, a letterhead, anything
confidential — use **Redaction**, which rasterises the affected page so the content is not recoverable.
Cropping is for framing.

Exceptions worth knowing — crop *is* destructive whenever the page gets rasterised on the way out, which
happens in more than one place: on a page that also carries a redaction, when you use **Compress →
flatten to images**, and when you **export a page as an image**. In each of those the cropped-away region
is genuinely gone. So the grade depends on the export you choose, not on the crop alone — do not
generalise in either direction.

### Form flatten makes field values *more* exposed, not less

"Flatten" can sound like it might obscure what was typed into a form. It does the opposite, by design:
the value stops being an editable field and becomes permanent page text that anyone can select and copy.
That is the point of the feature — it is just worth knowing that flattening a form containing a national
insurance number does not protect it.

Since 2026-09-27 the same button also draws the file's own annotations into the page. Two consequences follow
from the same "converts, not conceals" grade. A text box's words become page text. A sticky note's pop-up
text is no longer shown anywhere, because the note is now only its icon. But it leaves the file only when nothing
still refers to the note. A reply kept as an annotation (for example, one with no appearance to draw) still points
at it, so the note's text stays in the file's bytes, where no viewer shows it. **[pinned]** Pending redaction
marks (`/Redact` annotations from another program) are deliberately not drawn: baking one would put a redaction
mark into the page over text that is still there. Only PDFturbo's own redaction removes content.

### A layer switched off in the source stays off in the export (found and fixed 2026-09-24)

A PDF can carry **optional-content layers** (a draft stamp, an alternate language, a print-only layer) that
the file itself switches off, so the viewer does not draw them. PDFturbo shows them hidden, as the file says.
Until 2026-09-24 the PDF export did not keep that setting: it builds a fresh document and copies the pages into
it, and the setting lives on the document, not on the pages. Every viewer then drew every layer, so content never
seen on screen was visible to whoever received the file (measured on a synthetic file: 0 dark pixels in the hidden
layer's band on the original, 307 in the export). Every export that copies pages — the PDF downloads, a page as an
image, the thumbnails and a redacted page — now carries the source's layer settings with its pages.

One case is refused instead: an export that combines two or more documents which each carry layer settings, when
one of them switches a layer off. A PDF has a single set of layer settings, and merging two is not done here, so
PDFturbo says so rather than publish the hidden layer. Export those documents separately.

### Lock PDF — what the password encrypts, and what it cannot

**Lock PDF** encrypts the export with AES-256 (`/R 6`). Until 2026-09-13 the encryption covered only
content streams: strings such as a link's URL or a note's text were written **in plaintext** —
readable in a text editor — while the file told readers they were encrypted, so a reader given the
correct password showed them as blank. A locked export now places ordinary objects inside encrypted
object streams, which covers page content, annotation text, link URLs, form values and document
metadata. **Sanitize & download** applies the password too — until 2026-09-13 its copy was written
unencrypted even when a password was set, and opened without one.

What still cannot be encrypted this way, because the PDF writer keeps these objects outside object
streams — the kinds found so far, not a proof that nothing else is: strings stored **directly** on the
document catalog, the page tree or a page dictionary; strings in the **dictionary** of any stream object,
whose data is encrypted but whose dictionary is not — a form XObject's or an image's dictionary, or an
embedded file's parameters such as its modification date; signature dictionaries; objects with a
non-zero generation number; objects PDFturbo could not parse; and the trailer's document `/ID`. Annotations are
encrypted whether they were written as their own objects or inline in the page: since 2026-09-26 a locked export
first moves every inline annotation into an object of its own. If a string must not be readable without the password, do not
rely on it sitting in one of those places.

**A signed file cannot be locked.** The certificate signature is made over the finished file, and PDFturbo does not
encrypt it, so while a Lock PDF password is set it refuses to sign and says why: remove the lock, then sign.
**[pinned]** Until 2026-12-22 it signed anyway, without a word, and the `-signed.pdf` it downloaded opens with no
password at all. If you locked a document and then signed it in PDFturbo before that date, treat the signed file as an
open one; the locked download of the same document is not affected.

**A PDF that was locked when you opened it is saved without its password.** Since 2026-12-22 such a file can be exported (before,
every export failed). The copy opens without a password, and any restriction its author set on printing or copying is gone from it,
unless you set a password with Lock PDF; the app says so each time it saves one. While the file is open, its password and an
unlocked copy are in the page's memory; neither is written anywhere. What the browser stores stays locked, and restoring the session
asks for the password. The text you see of it (annotations, typed form values) is stored as for any other document. **[pinned:
`tests/browser/locked-source.browser.test.ts`, `tests/export/lockedSource.test.ts`]**

### Signatures made before 2026-09-27 report "does not cover the entire file" in strict validators (fixed)

A PDF signature's `/ByteRange` must leave out exactly the signature value — the `/Contents` string with its `<` and
`>`. Until 2026-09-27 PDFturbo left out only the digits between them, so the two delimiters were signed too. That
covers MORE of the file than required, never less: the document's content and the cryptography were always intact,
and any change to a covered byte still breaks the signature. But a strict validator measured it as a signature that
does not cover the whole file — pyHanko reported the result as INVALID. Whether Adobe Reader flagged it is not known
[not checked: no Reader was available]. To get a standard signature, sign the unsigned original again; a signed file
cannot be re-signed in place.

## One file, two readers — what you see is what you export and sign

PDFturbo **shows** a PDF with pdf.js and **builds** every PDF export (the whole document, a page range, one
page, a flattened copy, a page image), edit, signature, searchable OCR layer, sanitized copy and compressed
copy with a second library, pdf-lib. The two read a file differently where the file is damaged or
ambiguous, and until 2026-09-13 nothing checked that they agreed — so a file could show one page on screen
while the exported or signed copy carried another. Since then, those operations **refuse** such a file in
the cases below, with a message saying the file cannot be used because its structure is damaged or
ambiguous (since 2026-09-14; before, each showed its own generic failure, and signing and OCR asked for a
retry that could never succeed). Editing text in place shows no error: it falls back to an editable
overlay, and the export or signature built afterwards refuses. The Word, Markdown and text exports, the
table (CSV, XLSX) and XFDF exports, and OCR's text, Word and editable-box modes do not refuse: they read the
document through pdf.js, the same reader that draws it, so they export what is on screen when you start them. Opening and
viewing the file are unaffected.

- **pdf-lib dropped part of the file.** A damaged object that never closes is skipped by pdf-lib while
  pdf.js still draws it, so the export would lose it. A file is refused when anything it uses was dropped
  and nothing later in the file replaced it — including when the drop sits behind a second damaged object
  whose contents cannot be read at all.
- **The viewer and the export library would show different pages** (WS7 rounds 13–17; since WS8, 2026-09-24,
  checked by running the viewer itself). pdf.js finds objects through the cross-reference table the end of the
  file points to; pdf-lib reads objects in order and keeps the last copy of each. A crafted file can use that to
  show one page and export or sign another — a valid signature over content the signer never saw. Examples
  measured and refused: a table pointing at an earlier copy of an object; a table marking an object a page uses
  as free, or placing it at bytes that are not that object; an update pointing at a section the viewer skips; a
  trailer or document root the two libraries choose differently; a page tree whose page counts are wrong; a
  linearized ("fast web view") file whose first-page table names another copy.

  Until WS8 PDFturbo decided this by re-reading the file's cross-reference structure the way it believed pdf.js
  does, and a closing audit measured ten crafted shapes that got past that model wherever the two libraries read
  the same bytes differently. The model is gone. When a document is opened, PDFturbo now opens it in pdf.js a
  second time, builds the copy an export builds, opens that in pdf.js as well, and compares every page the viewer
  shows — its text, with each string's position, its drawing operations with their numbers and colours, and the
  decoded pixels of every picture it paints. Any page that differs
  refuses the export, signing and in-place editing for that document. None of the ten audit shapes gets past it: eight are refused as a page mismatch, one is a file pdf.js
  itself cannot open, and one (P5) has loaded since pdfjs-dist 6.5.438 because pdf.js itself now shows the page
  pdf-lib holds, so the viewer and the export agree on it. The check
  runs in the background from the moment the file opens, so an export usually finds it finished; on a large file
  it takes seconds.

  Measured on 15 real-world PDFs — forms, papers and reports, most of them updated or linearized — and on the 5
  test files kept in the repository: none is refused. On 2026-09-26, with the picture comparison added, 89 more
  public PDFs (44 tax forms, 15 tax publications and instructions, 30 research papers) were measured in Node and
  in Chrome: none is refused. One false-refusal bound: a picture pdf.js takes longer than 30 seconds to decode
  (a very large scan on a slow device) counts as a difference, and the verdict is kept until the file is opened
  again — the measurements above ran on a desktop machine, not on a phone.

What the check does not compare, stated rather than hidden: pages the export library holds beyond the ones the
viewer shows (they are never exported); annotation appearances (compared with annotations switched off, because
the export's copy draws form widgets differently); and a difference confined to a few pixels of a large picture —
since 2026-09-26 the decoded pixels of every picture a page paints are compared too, but reduced to 64×64 first,
so a change that does not survive that reduction is not seen. Bytes pdf-lib never reads as an object at all are covered only as far as they
change what a page draws. A file that was locked is compared as its unlocked copy with what the locked file shows.

## Data at rest (session persistence)

To restore your work after a reload, PDFturbo saves the open document — **including the raw
PDF bytes** — in your browser's **IndexedDB**. This data:

- **never leaves your device** (no upload, no sync, no network);
- is stored **unencrypted** (except a PDF that was locked, whose file stays locked), like normal browser site data, so anyone with access to your OS
  user profile / browser data can read it;
- persists until you clear it. Use **"Start fresh"** on load, clear site data, or use a
  private/incognito window if you are editing sensitive documents on a shared machine.

If you need stronger guarantees for sensitive files, edit them in a private window and do not
restore the saved session.
