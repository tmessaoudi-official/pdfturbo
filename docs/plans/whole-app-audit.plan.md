# Whole-app audit and fixes

## Resume here (2026-12-22)

The developer ordered everything implemented to be certified, not only the current session's work. Eight read-only
auditors read the code at `ef60a34`; independent refuters then tried to prove each finding wrong (five per P0/P1, which
stands at 3 of 5; one per P2/P3). 114 of 116 stand: 8 P0, 40 P1, 45 P2, 21 P3. The register below is the work list.
Rows marked `ask` need a ruling.

**State 2026-12-22, at the close of the cloud session:** the fixes were written by eight owners on their own branches, each
reviewed by a different agent and repaired, then merged one after another. Every row is `fixed` except `export-11`
(ruled, not built) and `evidence-15` (partial). `trueedit-12` and `-13`, once listed as unconfirmed, turned out real and are fixed too.
Panel rounds 1 and 2 are done and all their findings fixed, each with a test that was red before the fix. The full deploy
gate passed on the last code change, and CI on the branch.

**Certification is NOT complete: panel round 3 never ran.** The reviewers were stopped at their start by the account's
weekly usage limit (it resets on 2026-12-26, 11:00 Paris). The round-2 fixes, commits `fix(export)`, `fix(editor)`,
`fix(docx)` and `fix(ui)` just before "docs: log panel round 3", are therefore covered by tests but by no independent
reviewer.

**The developer ruled all nine `ask` rows on 2026-12-22 and eight are built** (Decisions Log): the eraser, the second tab, the
odd characters, the offline wording, locked PDFs, the keyboard and the wrapping of long lines. No independent reviewer has
read those commits either, so round 3 covers them too. **Next: `export-11`** (bookmarks and page labels, `src/export/exportService.ts`
`_assemblePdfDoc`): rebuild the entries from title and destination, never copy a source dictionary (SEC-1); no bookmarks in an
export with a redaction, and say so.

**Author's own second look at those four commits (2026-12-22, asked for by the developer).** Not a substitute for round 3:
the reader wrote the code. It ran 30 new probes and found three small faults, now fixed with tests that were red first: Word's
search missed Greek words ending in ς (caused by the İ fix), a page move made while a text edit was still being written
undid the move before it, and an action still waiting ran after its document was closed, a download without a word. Form
fields turned on a page, on turned pages, turned by their own Matrix, larger than their box, with swapped corners, and a
tick box listed by two pages all export where the editor shows them.

**Next steps**
1. Panel round 3 (cap 5) on those four commits, three lenses. Look first at: page actions and exports that now wait for a
   text edit being written (undo order when a page is turned or deleted meanwhile), form fields drawn through their
   appearance's own coordinates, Word tables whose short rows get a filler cell on open.
2. The browser suite in real Google Chrome with sub-pixel text on the final code (the gate used the pinned Chromium).
3. The developer's answers below, then a release (1.2.0 is not cut).

**Decisions for the developer** (recommendation first)
- `export-4`: wrap long text-box lines in the export as the editor does. Related: the box for an edited Arabic line is only
  4 pt wider than the text.
- `privacy-2`: keep a PDF's password in memory so its export works; never store decrypted bytes.
- `core-16` / `evidence-5`: may the eraser remove annotations and redaction boxes? The README says it does not.
- `core-19`: two tabs share one saved session; hold a Web Lock and warn in the second.
- `export-11`: bookmarks and page labels are lost on download; warn and document it.
- `evidence-8`, `evidence-13`: wording of the accessibility statement and of "cached the first time".
- `privacy-11`: file names and error text show HTML entities; turn off the escaping where text is set as text.
- Not in the register: a normal Save keeps a photo's EXIF and GPS (strip them on export); the watermark lies under pictures
  in the editor and over them in the PDF; pasted quotations and code are saved in Word as plain paragraphs; the stale
  `setRunsOn` line in `.claude/agents/export-fidelity-reviewer.md`; ask-first rows 14, 21 and 34 of
  `review-remediation.plan.md`; file handlers and share target for the installed app.

**Never checked by execution:** a real phone, Safari, Firefox, an on-screen keyboard, a screen reader, Microsoft Word,
Acrobat, an external signature validator (pyHanko) in CI. The French and 202 pending Arabic messages need a native reader.
Some dependencies were hours to a day old when taken (docx, oxlint, vite, i18next). Known open: a Word paragraph holding
a picture and words shows and exports only its first picture.

## Decisions Log
- [2026-12-22 00:27] AGREED: Developer order 2026-12-21: certify everything implemented; findings are fixed as part of it.
- [2026-12-22 00:27] ASSUMED (review): Six owners split by file, P0 first, merged one at a time - basis: advisor() 2026-12-22. Alternatives: one long serial pass.
- [2026-12-22 00:27] ASSUMED (review): Rows marked ask are held for one batched question - basis: advisor(); each changes a product behaviour, a documented invariant or a promise. Alternatives: take the auditor's proposed fix.
- [2026-12-22 00:27] ASSUMED (review): Row privacy-6 fails closed with a message - basis: the safe default; detail when the fix lands. Alternatives: warn and continue.
- [2026-12-22 00:27] ASSUMED (review): The push hook takes the installed Node 26 when the shell's node is older, or refuses - basis: engines says >=26 and the suite hangs on 22. Alternatives: none that runs the gate.
- [2026-12-22 02:39] ASSUMED (review): the watermark keeps its two stacking orders (under pictures in the editor, over them in the PDF) — because the editor order was chosen in 2026-06 and no rule or test decides it; advisor() agreed to leave both. Alternatives: draw it over everything in the editor, or under what you add in the export
- [2026-12-22 02:53] ASSUMED (review): panel round 1 runs on ac69d90 with four opus reviewers (the correctness lens split in two, exports and editing) — because the diff is 8,000 source lines, too much for one reader, and the last Word fixes touch only src/docx and join round 2; source: the project's certification schedule and the reviewer default. Alternatives: one reviewer per lens, or waiting for the Word fixes
- [2026-12-22 02:56] ASSUMED (review): quotations and code pasted into the Word editor are saved as plain paragraphs (flowdocx-14) — because their text was silently lost on save, and this is the smallest form that keeps it; easy to change later. Alternatives: write real Quote and Code styles, or refuse them on paste
- [2026-12-22 03:35] ASSUMED (review): A click, an undo and every export wait for a text edit still being written (finishEdit) - because the panel reproduced a lost second edit and my test a saved file without the edit; advisor() agreed the design. Alternatives: rebase the second edit on the new bytes; only warn.
- [2026-12-22 04:34] ASSUMED (review): Panel round 3 (4 reviewers on opus) reviews the round-2 fixes on a frozen commit - because the certification schedule asks for a clean round after a finding. Alternatives: stop at round 2.
- [2026-12-22 06:08] AGREED: The author re-reads the four round-2 fix commits now, without separate reviewers; panel round 3 still follows after the usage limit resets.
- [2026-12-22 08:52] AGREED: export-4: a long line in a text box wraps at the box width in the exported PDF, as in the editor; the redaction footprint follows the same lines.
- [2026-12-22 08:52] AGREED: privacy-2: an encrypted source is exported after decrypting it with its open password; a message says the copy is not locked; the saved session keeps the original encrypted bytes and asks for the password again.
- [2026-12-22 08:52] AGREED: core-16 + evidence-5 (eraser): it keeps erasing every element except redaction boxes; the README is corrected.
- [2026-12-22 08:52] AGREED: core-19: a second tab warns that its work is not being saved because another tab is open; the first tab's saved session is never touched.
- [2026-12-22 08:53] AGREED: export-11: a PDF download keeps the source's bookmarks and page labels for the pages it keeps; bookmarks to left-out pages are dropped, and a title that could reveal redacted text needs a rule.
- [2026-12-22 08:53] AGREED: evidence-8: the accessibility statement is corrected in three languages, and keyboard support is built: Enter places the armed item mid-page, Enter on an item selects it, arrows and Delete then work; freehand still needs a pointer.
- [2026-12-22 08:53] AGREED: privacy-11: i18n escapeValue goes to false, with a source test that no translated string reaches an HTML sink; this replaces toolchain.md's rule against disabling escaping.
- [2026-12-22 08:53] AGREED: evidence-13: README, FEATURES and KNOWN_ISSUES say a tool is kept for offline use only once the app has been opened before; no clientsClaim.
- [2026-12-22 08:58] ASSUMED (review): core-19: the second tab does not take over saving when the first closes - because it would overwrite the first tab's stored work, which the ruling protects. Alternatives: take over at close (advisor).
- [2026-12-22 08:58] ASSUMED (review): privacy-2: after a true edit or OCR layer on a locked source, the saved session holds the edited bytes locked again with the same password - because the ruling is that nothing unlocked is stored. Alternatives: refuse those two edits on a locked source (advisor).
- [2026-12-22 08:58] ASSUMED (review): export-11: an export with any redaction carries no bookmarks and says so - because a title on another page can name the redacted text, and a leak filter errs towards dropping. Alternatives: drop only the bookmarks of redacted pages (advisor).

## Formal Plan

| Owner | Files |
|---|---|
| docx | `src/docx/**` |
| trueedit | `contentStreamEditor.ts`, `textEditHandler.ts`, `textSearchHandler.ts` |
| export | `exportPipeline.ts`, `exportService.ts`, `pdfElementRenderer.ts`, `arabicOverlay.ts`, `xfdf*` |
| flow | `flowDoc*.ts`, `tableExtract.ts`, `xlsxWriter.ts`, `pdfSanitizer.ts` |
| signing | `src/signing/**`, `signingHandler.ts`, `signaturePad.ts`, `signatureStrokes.ts` |
| core | `src/core/**`, `src/ui/**`, `src/elements/**`, the other handlers, public pages and README |

`locales/*.json`, the architecture baseline, the changelog and `.claude/rules/` are merged by the session itself.

## Register

| Id | Sev | Finding | Where | Confirmed | Status |
|---|---|---|---|---|---|
| flowdocx-1 | P0 | Saving a .docx destroys tabs, line and page breaks, footnote references, fields and embedded objects in every paragraph, even with no edit | `src/docx/docModel.ts` | 5/5 | fixed |
| flowdocx-2 | P0 | Saving a .docx copies the first run's formatting onto the whole paragraph and drops all other unmodelled run formatting, turning hidden text visible | `src/docx/docModel.ts` | 5/5 | fixed |
| flowdocx-3 | P0 | Saving a .docx with tracked insertions or equations reorders the sentence | `src/docx/docModel.ts` | 5/5 | fixed |
| flowdocx-4 | P0 | An unedited save of a merged table with an indented row (gridBefore) erases a cell's text | `src/docx/docModel.ts` | 5/5 | fixed |
| redaction-1 | P0 | The redaction burn is appended to the page's own content stream, so an unbalanced or truncated stream leaves the secret fully visible in every PDF, image and thumbnail output | `src/export/exportPipeline.ts` | 5/5 | fixed |
| trueedit-1 | P0 | Arabic-Indic and Persian digits export in reverse order (١٢٥ exports as ٥٢١) | `src/export/arabicOverlay.ts` | 5/5 | fixed |
| trueedit-2 | P0 | Path-3 edits on Chrome-printed PDFs draw the replacement mirrored, shrunk and in the wrong place, and remove the original | `src/utils/contentStreamEditor.ts` | 5/5 | fixed |
| trueedit-3 | P0 | Arabic-Indic digits next to a slash, bracket, Latin letter or Western digit export as question marks | `src/export/arabicOverlay.ts` | 5/5 | fixed |
| core-1 | P1 | Undo of typed text loses the original: a paste-over is not recorded, typing undoes to the wrong value | `src/elements/textElement.ts` | 5/5 | fixed |
| core-2 | P1 | Clearing a text box and deselecting deletes it outside history; Undo cannot bring it back | `src/core/cleanupService.ts` | 5/5 | fixed |
| core-3 | P1 | A saved session of a password-protected PDF can never be restored | `src/ui/documentLoader.ts` | 5/5 | fixed |
| core-4 | P1 | Close document / Reset session leaves typed form values and page text in the page, and saves them into the next session | `src/ui/documentLoader.ts` | 5/5 | fixed |
| evidence-1 | P1 | Typing in the DOCX editor drives the PDF editor behind it: Ctrl+V is cancelled, Backspace deletes a PDF annotation, Ctrl+Z also undoes the PDF | `src/ui/binders/keyboardBinder.ts` | 5/5 | fixed |
| export-1 | P1 | The page rotate buttons are swapped: "Rotate CCW" (↺) turns the page clockwise | `src/ui/pageThumbnailPanel.ts` | 5/5 | fixed |
| export-2 | P1 | The exported watermark is tilted the opposite way from the one shown in the editor | `src/export/exportPipeline.ts` | 5/5 | fixed |
| export-3 | P1 | Phone photos (JPEG with an EXIF orientation) export sideways and squashed | `src/export/pdfElementRenderer.ts` | 5/5 | fixed |
| export-4 | P1 | A long line in a text box is wrapped in the editor but exported as one line running off the page | `src/export/textLayout.ts` | 5/5 | fixed |
| export-5 | P1 | Non-Latin text is silently exported as question marks: comments, form values, watermark, signature caption, and non-Arabic text boxes | `src/export/exportService.ts` | 5/5 | fixed |
| export-6 | P1 | Arabic text boxes lose opacity, underline, strikethrough, bold and alignment in the export | `src/export/pdfElementRenderer.ts` | 5/5 | fixed |
| flowdocx-10 | P1 | Esc in the DOCX find bar, Esc in the editor, or a backdrop click discards all unsaved edits without asking | `src/docx/docxEditorController.ts` | 5/5 | fixed |
| flowdocx-11 | P1 | PDF to Word/Markdown/text renumbers numbered headings and list items to 1 | `src/utils/flowDoc.ts` | 5/5 | fixed |
| flowdocx-12 | P1 | Tagged PDF export silently drops table captions, tables nested in cells, and tagged text directly under TOC or Div | `src/utils/flowDoc.ts` | 5/5 | fixed |
| flowdocx-13 | P1 | XLSX export declares a wrong content type for the worksheet part | `src/export/xlsxWriter.ts` | 5/5 | fixed |
| flowdocx-14 | P1 | Pasted quotes and code blocks appear in the DOCX editor but are dropped on save and PDF export | `src/docx/docxProseMirror.ts` | 5/5 | fixed (kept as plain paragraphs; review) |
| flowdocx-5 | P1 | Inserting or deleting one paragraph in a .docx shifts alignment, styles and section breaks onto the wrong paragraphs | `src/docx/docModel.ts` | 5/5 | fixed |
| flowdocx-6 | P1 | Adding a paragraph to a .docx writes it after the body's final w:sectPr, producing schema-invalid WordprocessingML | `src/docx/docModel.ts` | 5/5 | fixed |
| flowdocx-7 | P1 | Saving a .docx with lists rewrites numbering: letter and roman lists become bullets, separate lists merge, sub-levels flatten, numbered headings lose their style | `src/docx/docModel.ts` | 5/5 | fixed |
| flowdocx-8 | P1 | Heading 4 to 6 (and any style id containing 'heading') loses its style on save when the document uses a Heading 1-3, a list or a link | `src/docx/docModel.ts` | 5/5 | fixed |
| flowdocx-9 | P1 | Delete an image, save, undo, save again: the second .docx has a broken picture | `src/docx/docxProseMirror.ts` | 5/5 | fixed |
| privacy-1 | P1 | Pages never render (blank page area) in any browser without Map.prototype.getOrInsertComputed: pdf.js 6.5 modern build is shipped with only Math.sumPrecise polyfilled | `src/utils/polyfills.ts` | 5/5 | fixed 22cd3f8 |
| privacy-2 | P1 | A password-protected or permission-restricted PDF opens and can be edited, but every export then fails and the work cannot be recovered | `src/ui/documentLoader.ts` | 5/5 | fixed |
| privacy-3 | P1 | Sanitize reports metadata removed but keeps a photo's EXIF (GPS position, owner name) in the output | `src/ui/documentLoader.ts` | 5/5 | fixed |
| redaction-2 | P1 | Word and Markdown exports keep the URL of a link that a redaction covers | `src/export/exportService.ts` | 5/5 | fixed |
| signing-1 | P1 | Generating a certificate for an Arabic, Polish or other non-Latin-1 name produces a corrupt .p12, and signing always fails | `src/signing/certGen.ts` | 5/5 | fixed |
| signing-2 | P1 | A reason, location or name with an unbalanced parenthesis or a trailing backslash writes a broken signature dictionary | `src/signing/pdfSigner.ts` | 5/5 | fixed |
| signing-3 | P1 | Signing fails on any document containing an annotation whose /Contents is a hex string | `src/signing/byteRange.ts` | 5/5 | fixed |
| signing-4 | P1 | A .p12 whose certificates are not leaf-first yields a cryptographically invalid signature, reported as success | `src/signing/p12.ts` | 5/5 | fixed |
| signing-5 | P1 | Non-Latin signer names, reasons and approval captions are printed as '????' on the signed or exported page | `src/export/pdfElementRenderer.ts` | 5/5 | fixed (a name no bundled font covers is a picture in the signature box; elsewhere a message names the characters) |
| signing-6 | P1 | The signature dialog keeps its old canvas size when a phone is rotated, so ink lands in the wrong place or nowhere | `src/utils/signaturePad.ts` | 5/5 | fixed |
| signing-7 | P1 | In the visible signature box a wrapped line prints on top of the lines below it | `src/signing/pdfSigner.ts` | 5/5 | fixed |
| trueedit-10 | P1 | Curly quotes, dashes, bullets and the euro sign are lost when editing non-embedded standard fonts | `src/utils/contentStreamEditor.ts` | 5/5 | fixed |
| trueedit-11 | P1 | 'Edit text -> delete' leaves the deleted words in the file when the PDF carries /ActualText | `src/utils/contentStreamEditor.ts` | 5/5 | fixed |
| trueedit-4 | P1 | Edit text picks the line whose centre is nearest, not the line under the pointer | `src/handlers/textEditHandler.ts` | 5/5 | fixed |
| trueedit-5 | P1 | When the clicked text cannot be matched, the editor opens on a different run up to 50 pt away | `src/handlers/textEditHandler.ts` | 5/5 | fixed |
| trueedit-6 | P1 | A Path-3 edit on a mixed-font line pulls the rest of the line on top of the new text | `src/utils/contentStreamEditor.ts` | 5/5 | fixed |
| trueedit-7 | P1 | The overlay fallback lands in the wrong place on rotated pages and on pages whose CropBox origin is not (0,0) | `src/handlers/textEditHandler.ts` | 5/5 | fixed |
| trueedit-8 | P1 | The formatting toolbar cannot be used during a true edit: touching any control commits and closes the editor | `src/handlers/textEditHandler.ts` | 5/5 | fixed |
| trueedit-9 | P1 | PDFs that space words with TJ kerning (LaTeX) lose their spaces in the editor and get gaps inside words after an edit | `src/utils/contentStreamEditor.ts` | 5/5 | fixed |
| core-10 | P2 | Arrow-key nudge is neither undoable nor saved | `src/ui/binders/keyboardBinder.ts` | 1/1 | fixed |
| core-11 | P2 | Deleting an earlier page changes the page being viewed | `src/core/documentModel.ts` | 1/1 | fixed |
| core-12 | P2 | 'Match current page' inserts an A4 page when the current page is a PDF page | `src/core/pageService.ts` | 1/1 | fixed |
| core-13 | P2 | Find searches the old text after a true text edit | `src/handlers/textSearchHandler.ts` | 1/1 | fixed |
| core-14 | P2 | A blank page can be painted over by the previous page's render still in flight | `src/infra/pdfRenderer.ts` | 1/1 | fixed |
| core-16 | P2 | The eraser deletes annotations, including redaction boxes, while the README says it does not | `src/handlers/eraserHandler.ts` | 1/1 | fixed |
| core-17 | P2 | Thumbnails do not refresh after an annotation or redaction is added | `src/ui/pageThumbnailPanel.ts` | 1/1 | fixed |
| core-18 | P2 | Export preview draws element outlines in the wrong place on a rotated page | `src/ui/exportPreviewPanel.ts` | 1/1 | fixed |
| core-19 | P2 | Two tabs share one session slot and overwrite or delete each other's recovery | `src/infra/storage.ts` | 1/1 | fixed |
| core-20 | P2 | Redo leaves ink unrotated on a rotated page after a clear | `src/core/pageService.ts` | 1/1 | fixed |
| core-5 | P2 | Ink of the previous document is carried into the next one opened | `src/ui/documentLoader.ts` | 1/1 | fixed |
| core-6 | P2 | OCR in visible mode that finishes after a document switch writes the old document's text into the new one | `src/handlers/ocrHandler.ts` | 1/1 | fixed |
| core-7 | P2 | History eviction destroys a pdf.js document that a later command still needs | `src/core/commands/sourcePdfCmds.ts` | 1/1 | fixed |
| core-8 | P2 | A rotated element jumps when a drag starts | `src/handlers/interactionHandler.ts` | 1/1 | fixed |
| core-9 | P2 | Dragging in the colour picker fills the undo stack and evicts earlier work | `src/ui/binders/formattingBinder.ts` | 1/1 | fixed |
| evidence-15 | P2 | What no automated check covers (named list) | `tests/ui/keyboardBinder.test.ts` | 1/1 | partial: all done but a pyHanko check in CI and the two table buttons (covered by browser tests) |
| evidence-3 | P2 | In Arabic, copying the page-range example into Extract pages selects no pages | `src/utils/pageRange.ts` | 1/1 | fixed |
| evidence-4 | P2 | Keyboard nudge is neither undoable nor saved | `src/ui/binders/keyboardBinder.ts` | 1/1 | fixed |
| evidence-5 | P2 | README says the eraser does not affect annotation elements; it deletes them, redactions included | `README.md` | 1/1 | fixed |
| evidence-6 | P2 | Forms with a button or signature field tell the user checkboxes and dropdowns are unsupported | `locales/en.json` | 1/1 | fixed |
| evidence-7 | P2 | 39 unit tests re-implement the code they claim to guard and cannot fail when the app breaks | `tests/core/pdfTurboApp.unit.test.ts` | 1/1 | fixed |
| evidence-8 | P2 | The published accessibility statement claims keyboard-only use; no annotation can be placed or selected by keyboard | `public/accessibility.html` | 1/1 | fixed |
| export-10 | P2 | XFDF export writes a highlight or box perpendicular to its text once the page has been rotated | `src/export/xfdfMapping.ts` | 1/1 | fixed |
| export-11 | P2 | Every PDF download drops the source's bookmarks and page labels without saying so | `src/export/exportService.ts` | 1/1 | ask |
| export-7 | P2 | Rotating a page strips the background, underline and strikethrough from its text boxes on export | `src/export/pdfElementRenderer.ts` | 1/1 | fixed |
| export-8 | P2 | "Download page" and Rotate do nothing on a blank page, and "Export as image" errors | `src/export/exportService.ts` | 1/1 | fixed |
| export-9 | P2 | A comment's text spills out of its box over the document; an imported small sticky note becomes a column of words down the page | `src/export/pdfElementRenderer.ts` | 1/1 | fixed |
| flowdocx-15 | P2 | DOCX find and replace edits the wrong characters after a line break inside a paragraph | `src/docx/findReplace.ts` | 1/1 | fixed |
| flowdocx-16 | P2 | Saving a .docx removes hyperlinks that are not http, https or mailto, even untouched ones | `src/docx/docxProseMirror.ts` | 1/1 | fixed |
| flowdocx-17 | P2 | DOCX to PDF cuts off a table row taller than one page | `src/docx/docxToPdf.ts` | 1/1 | fixed |
| flowdocx-18 | P2 | CSV formula guard turns every negative number into text with a visible apostrophe | `src/utils/tableExtract.ts` | 1/1 | fixed |
| privacy-10 | P2 | Both PWA manifest icons point at a file the build does not contain, so the app has no usable install icon | `vite.config.ts` | 1/1 | fixed 22cd3f8 |
| privacy-4 | P2 | Sanitize leaves JavaScript, Launch actions, remote-media URLs and embedded file bytes in positions its promises cover | `src/utils/pdfSanitizer.ts` | 1/1 | fixed |
| privacy-5 | P2 | A Lock PDF password stays armed after the document is closed and silently encrypts the next document | `src/ui/binders/modalBinder.ts` | 1/1 | fixed |
| privacy-6 | P2 | Signing ignores an active Lock PDF password and downloads the signed file unprotected, with no warning | `src/handlers/signingHandler.ts` | 1/1 | fixed |
| privacy-7 | P2 | DOCX export writes an unreadable file when the PDF's text contains U+FFFF or U+FFFE | `src/utils/flowDocWriters.ts` | 1/1 | fixed by the docx 9.19.0 upgrade; now pinned by a test |
| privacy-9 | P2 | The deploy-blocking audit gate is red at this commit: 1 critical and 3 high advisories | `package-lock.json` | 1/1 | fixed 2e333d0 / 00d209a |
| redaction-3 | P2 | An Ink, PolyLine, Polygon or Line annotation whose /Rect does not match its geometry is painted over the burn | `src/export/exportPipeline.ts` | 1/1 | fixed |
| signing-10 | P2 | The Sign button stays active while the document is assembled, so a second click signs twice | `src/handlers/signingHandler.ts` | 1/1 | fixed |
| signing-11 | P2 | A .p12 with a long certificate chain cannot sign, and the message says to try again | `src/signing/pdfSigner.ts` | 1/1 | fixed |
| signing-8 | P2 | On a rotated page the visible signature box is drawn sideways | `src/signing/pdfSigner.ts` | 1/1 | fixed |
| signing-9 | P2 | A phone signature stroke that runs off the pad comes back with a straight line along the edge | `src/utils/signatureStrokes.ts` | 1/1 | fixed |
| trueedit-12 | P2 | Latent: changing the size of a run with a scaled text matrix multiplies it (12 to 14 pt gives 168 pt) | `src/utils/contentStreamEditor.ts` | 0/1 | fixed |
| trueedit-13 | P2 | Latent: restyling one line's size or colour changes every line sharing the operator | `src/utils/contentStreamEditor.ts` | 0/1 | fixed |
| trueedit-14 | P2 | A redraw takes the colour of an earlier, already closed q...Q block | `src/utils/contentStreamEditor.ts` | 1/1 | fixed |
| trueedit-15 | P2 | Find keeps searching the old text after a true edit or after adding an OCR text layer | `src/core/pdfTurboApp.ts` | 1/1 | fixed |
| trueedit-16 | P2 | Find highlights the wrong place on rotated pages and for rotated text | `src/handlers/textSearchHandler.ts` | 1/1 | fixed |
| core-21 | P3 | Undoing a page delete can change the paint order of its elements | `src/core/commands/pageCmds.ts` | 1/1 | fixed |
| core-23 | P3 | A pasted line, arrow or freehand shape lands exactly over the original | `src/core/annotationService.ts` | 1/1 | fixed |
| core-24 | P3 | Rotate does nothing on a blank page, with no message | `src/core/pageService.ts` | 1/1 | fixed |
| core-25 | P3 | Undoing the first blank page leaves a page-less document on screen and in storage | `src/core/commands/pageCmds.ts` | 1/1 | fixed |
| evidence-10 | P3 | The DOCX editor dialog has no accessible name and keeps its first language after a language switch | `src/docx/docxEditorController.ts` | 1/1 | fixed |
| evidence-11 | P3 | Success messages state false facts: JPEG export says PNG, DOCX export says text only | `src/export/exportService.ts` | 1/1 | fixed |
| evidence-12 | P3 | Align button is announced as the raw identifier 'align-left' in every language | `src/ui/uiController.ts` | 1/1 | fixed |
| evidence-13 | P3 | 'Cached the first time they are used' is not true during the very first visit | `README.md` | 1/1 | fixed |
| evidence-14 | P3 | The deploy-blocking accessibility check passes when axe could not run | `scripts/qa-sweep.mjs` | 1/1 | fixed |
| evidence-9 | P3 | FEATURES.md advertises page duplication, which does not exist | `FEATURES.md` | 1/1 | fixed |
| export-13 | P3 | A hyperlink URL with an unbalanced parenthesis or a backslash is lost or truncated | `src/export/pdfElementRenderer.ts` | 1/1 | fixed |
| export-14 | P3 | Shape drawing differs between editor and export: arrow head, border position, and freehand fill | `src/export/pdfElementRenderer.ts` | 1/1 | fixed |
| export-15 | P3 | The underline of a justified line stops at the unjustified width | `src/export/pdfElementRenderer.ts` | 1/1 | fixed |
| export-16 | P3 | One control character in a comment makes the whole exported XFDF unreadable | `src/utils/xfdf.ts` | 1/1 | fixed |
| flowdocx-19 | P3 | Markdown export passes raw HTML and Markdown link syntax from the PDF text through unescaped | `src/utils/flowDocWriters.ts` | 1/1 | fixed |
| privacy-11 | P3 | File names, error text and screen-reader labels show HTML entities | `src/utils/i18n.ts` | 1/1 | fixed |
| privacy-12 | P3 | Importing an XFDF ink annotation with several strokes joins them with straight lines | `src/export/xfdfMapping.ts` | 1/1 | fixed |
| signing-12 | P3 | An unreadable .p12 file leaves the Sign button disabled and the spinner running | `src/handlers/signingHandler.ts` | 1/1 | fixed |
| signing-13 | P3 | An elliptic-curve .p12 is reported as having no private key | `src/signing/p12.ts` | 1/1 | fixed |
| signing-14 | P3 | Entering or leaving full screen recolours a signature drawn in several inks | `src/utils/signaturePad.ts` | 1/1 | fixed |
| trueedit-18 | P3 | Editing text set in the standard Symbol or ZapfDingbats font writes Greek letters or dingbats and reports success | `src/utils/contentStreamEditor.ts` | 1/1 | fixed |
