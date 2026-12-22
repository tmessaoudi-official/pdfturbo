# Changelog

All notable changes to PDFturbo are documented here. This project follows
[Semantic Versioning](https://semver.org/).

## [Unreleased]

### Added
- **A phone layout.** On a phone the page now gets over 80 % of the screen (it got 7 % with the browser's bars showing) and always fits
  it, upright, on its side and after a rotation. One bar at the top holds the menu, the file name, undo, redo and Save;
  one bar at the bottom holds the tools, with their names; everything else opens in a sheet. Page actions (rotate,
  move, save, delete) are a labelled list under each page's picture, no longer tiny buttons on top of it. Every control
  is at least 44 px, in the Word editor too, which now fills the screen and keeps its text above the keyboard. The
  desktop layout is unchanged. Large touch tablets keep the desktop layout with finger-sized
  buttons, in the dialogs and the Word editor too.
- **Installable.** The app now has real icons, so Chrome and Edge offer to install it, and an *Install the app* entry; an
  iPhone gets the steps, since Safari has no install button.
- **Sharp pages, and two fingers zoom the page.** On a high-density screen (every phone, most laptops) text and lines are
  drawn with the screen's full detail instead of being stretched. Pinching always zooms the document; while viewing it used
  to zoom the whole app, so the buttons left the screen.

### Changed
- **A downloaded PDF keeps the document's bookmarks and page labels.** Every download dropped them. Bookmarks to pages you left out go
  with their page, titles included, and labels such as "iv" or "A-7" stay with theirs. A document with a redaction in it is
  saved with neither, because a bookmark's title can repeat what the redaction hides; the app says so.
- **A long line in a text box wraps in the exported PDF, as it does in the editor.** It ran on in one line, past the box and off
  the page. Rows break at the same words, a list item's rows stand under its text with the marker once, and justified text
  stretches the rows the box ended, not the end of a paragraph. In the editor, list markers now stay beside their item when
  it wraps. A line replaced on the page and a recognised word stay on one line.
- **Annotations can be placed and edited with the keyboard.** With a tool on, Enter places its item in the middle of the visible page.
  Tab goes to an item, Enter selects it, the arrows move it, Enter again edits its text, Delete removes it. The
  accessibility page said the app worked with the keyboard alone, and nothing could be placed; it now says what does and what
  needs a pointer.
- **A PDF that was locked can be exported.** It opened and could be annotated, and then every export failed. The copy is saved
  without the password, and the app says so; Lock PDF gives it a new one. Its pages can be inserted into another document
  too. What the browser stores of it stays locked.
- **The eraser leaves redaction boxes alone.** A swipe that crossed one removed it, and what it hid was back in the export.
  Everything else it crosses is still erased, and one Undo takes a whole swipe back.
- **Two tabs no longer overwrite each other.** The first tab open keeps the saved session; another says that its work is
  not saved, and never replaces or clears the first one's.
- File names and messages show their real characters: "Relevé d'identité" instead of "Relevé d&#39;identité".
- The signature dialog's colour box has the editor's colour swatches beside it: the preset colours (white left
  out: it does not show on paper), your recent colours, and a custom colour. A swatch sets the colour of your next
  stroke and of the phone link, and the current colour is marked.
- The signature dialog has a **⛶ Full screen** button, as the phone pad does: the pad takes the whole screen with only
  Clear, Exit full screen and Save, and comes back to its normal size with the drawing unchanged (an imported image
  and the line width included). Esc leaves full screen without closing the dialog; Save leaves it first.
- Every library and build tool is at its newest version, Node 26.15.1 included; no known security advisory is left.

### Security
- **A redaction now covers its content on every page**, including pages whose own content is damaged: there the box could
  be drawn elsewhere or not at all, and the content was saved in clear. That includes form values and annotations
  flattened into the page, and a form field whose file names another page as its own: its typed value was printed there. If a redaction cannot be applied, nothing is saved and a message says so.
- Word and Markdown exports leave out a link that a redaction covers; the words around it used to keep the full address.
- An annotation made in another program no longer shows over a redaction in the exported page.
- *Sanitize* removes the position, owner, device and editing data stored inside photos without changing the picture,
  finds scripts, program launches and links to other files wherever they are in the document, and cuts the remote
  address of media clips and external images.
- A form field drawn with its own coordinates stays under the redaction that covers it; its value was printed beside the box.
- Text you delete while text recognition (OCR) is reading the page no longer comes back in the file.
- A form field the file marks as hidden, or puts on a layer that is off, stays unseen when the form is flattened into the
  page; typing in any other field used to print it.
- Text you edit or delete no longer survives in the hidden copy kept for screen readers.
- A document with a *Lock PDF* password stays locked when it is closed, or another is opened, while it is being saved;
  the password no longer applies to the next document. A locked document is not signed: the signed file used to be
  written without the password.
- *Export page* and *Export page as image* include what you typed or cleared in form fields instead of the original values,
  and an export keeps the values you had when you started it.
- Closing a document also forgets its typed form values, page text and watermark, and says when its lock is gone.

### Fixed
- **Saving a Word document changes only what you edited.** Tabs, breaks, footnotes, fields, equations, tracked changes,
  hidden text, highlight, list numbering, Heading 4 to 6, section breaks and links stay as they were; a file saved
  without edits is identical to the original. The objects that cannot be edited there are now visible. The editor asks
  before it closes on unsaved changes, keys typed in it no longer reach the PDF behind it, find and replace is exact after a
  line break, and its PDF export no longer cuts off a table row taller than a page. A table, picture or linked paragraph
  you delete, move, copy or paste is saved that way, in table cells and lists too; pasted quotations and code are saved as
  paragraphs, and PNG and JPEG pictures inside pasted web content are saved (others are left out and you are told). Text
  cut and pasted inside the editor keeps its colour and its phone or file links, and cells can be pasted next to
  merged ones. The PDF made from a Word file now has its table of contents and the pictures in table cells.
- After you edit text, the exported page keeps its pictures and fonts, also when the file stores them for all pages together.
  Page actions wait for an edit still being written, and all of them happen. A long note is exported whole when its box holds it.
- In the Word editor, undo no longer removes the wrong text after an edit in a table with a short row, find and replace is
  exact after a capital İ and finds Greek words ending in ς or Σ alike, and deleting a table row or column keeps fields, comments and bookmarks that go on elsewhere.
- **Editing text on the page** keeps the word in its place, at its size and colour, and the rest of its line and its
  columns too; a click opens the line you clicked; the text is shown with its real spaces, quotes and dashes; bold, italic,
  size, font and colour work during the edit, on a phone too; and the replacement box lands on the text on cropped and
  rotated pages. *Find* sees the new text and marks the right place on rotated pages. Clicking straight from one line to
  the next, saving or undoing right after typing no longer loses an edit.
- **Text on a rotated page** can be selected and copied where it is shown.
- A new comment is ready to type in; the first letters used to switch tools. The e-signature dialog shows the button that
  chooses your certificate file.
- **The exported PDF is closer to the editor**: watermark tilt and spacing, shape borders and arrow heads, underline and
  background of rotated text boxes, phone photos the way round you see them, long notes inside their box (what does not fit is cut,
  and a message says so), and what you add
  to a page with broken content. Links with a parenthesis or an accent open the right page.
- **Arabic in exports**: numbers and brackets are in the right order, text boxes keep their alignment and look, and notes,
  captions, watermarks, page stamps and form values are drawn instead of question marks. A character that cannot be drawn
  is named in a message.
- **Signing** works with names in any alphabet, with a .p12 that lists its authority first or a long chain, and with lone
  parentheses in the reason; the visible box wraps long text and reads upright on rotated pages. Cancelling the dialog stops
  a signature in progress and a second click no longer signs twice. The drawing stays in place when the phone is turned.
- **Undo** gives back the exact text of a text box or comment, counts a drag in a colour picker as one step, brings back an
  emptied box, covers moves made with the arrow keys, and no longer leaves a page that cannot be drawn. An empty text
  box leaves no step and no trace.
- **Pages**: *Rotate left* and *Rotate right* turn the way they say, blank pages can be rotated and exported alone, thumbnails
  follow everything you draw, write or redact, deleting an earlier page keeps you where you were, and a page you just left no longer covers a blank one.
- Resizing a turned box: the corner you drag stays under the pointer, the opposite one stays where it is, and the box stops
  at the page edge.
- *Extract pages* names the part of the list it cannot read, such as the "x" in "1, x, 3", and waits for you to correct it.
  It used to leave that part out without a word, and read "1 3" as page 13.
- On a phone, the box for editing text already on the page stays on the screen; on a long line or a zoomed page it ran
  past the right edge.
- Closing the document, or opening another, while a file is being saved no longer removes the watermark and page numbers
  from its last pages, and a Markdown, XFDF or signed file keeps the name of its own document.
- **Tightly spaced lists keep their items.** In a PDF without tags they came out of the Word, Markdown and text exports as
  one paragraph. Lists that are set in from the margin, and all Arabic ones, are no longer shown as code in Markdown, and a
  list inside a numbered item stays inside it.
- **Word, Markdown, CSV and Excel exports** keep printed list numbers, table captions, nested tables and lists; CSV leaves
  negative amounts and phone numbers as they are.
- Restoring a session with a password-protected PDF asks for the password instead of losing the work. The password is
  never stored.
- Text recognition that ends after you changed page or document no longer writes in the wrong place.
- XFDF keeps rotated annotations in place and pen strokes separate.
- A less important message no longer hides a warning, and the export messages say what was exported.
- **The page stayed completely blank on browsers that are not from the last few months.** pdf.js was shipped in its
  build for the newest browsers only; the one for older browsers is used now.
- A new text box in the English or French interface starts at the left, and a date or phone number typed in one is no
  longer shown right to left.
- In the Arabic interface the resize handle is on the corner that moves.
- Tab inside a dialog no longer counts controls hidden inside a hidden block, so focus wraps where it should.

## [1.1.0] — 2026-11-16

Everything since 1.0.0 (2026-06-27 → 2026-11-16). Each change shipped to GitHub Pages as it
landed; 1.1.0 is the first version bump since 1.0.0. This is a consolidated summary, not a
per-commit log — `git log` is the record. The theme of the period was **safety over surface**:
most of the work went into proving that what the product claims to remove is actually removed.

### 2026-10-09 → 2026-11-16 — the phone signature pad, accessible names, and dependency upgrades

#### Added
- **Sign on your phone** (checked on a real phone and webcam before it was turned on): the ✍ modal shows a QR code that opens a
  drawing page (`pad.html`) on the phone; *Done* shows the signature as one to four QR codes, which *Start camera*
  on the PC reads, or the phone saves a PNG that *Import image* brings in (paper keyed out — a transparent PNG keeps its own alpha, so any ink colour survives; one a messenger sent "as a photo", its transparency turned black, has a light ink brought back and a black one refused with "send it as a file" — metadata dropped). The
  signature waits in the modal for Save. The phone page opens on the PC's ink colour and width and can change them
  (the shared colour palette without white, a 1–10 width — the PC's ✍ Line Width box is clamped to 1–10 as you type
  too, where 50 or a non-number used to reach the pad; a tap on the PC's ✍ pad is no longer recorded as a stroke, which a colour change would have turned into a dot);
  after a scan the PC's colour and width boxes follow the
  scanned ink, and changing them repaints it. No server, no upload: the QR codes on the phone's screen, or the PNG you
  move yourself, are the only link. The scanner's decoder is self-hosted and cached on first use. Online, the phone
  page is fetched from the network first (the browser's own cache may answer for a few minutes after a deploy); on a
  phone where the app was opened, a copy stays usable offline for up to 30 days after it was last opened online, until
  the app updates there.

#### Fixed
- **A redaction leak through a malformed compressed page, live 2026-11-14 13:51 → 2026-11-15 ~18:30.** After the
  pdf.js 6.5 upgrade, the export could read a kept page's compressed content differently from the way pdf.js draws it
  when the page held a *stored* deflate block that declares more bytes than it holds: a page you deleted or redacted
  could then leave a form it shared with that page in the export, or a form the page draws could be dropped. Such a
  page now refuses the export with the existing "resources unreadable" message (*Compress → flatten to images* still
  works). No real file we hold has that shape (0 of 3,204 compressed streams in 55 files), so it needed a crafted or
  broken PDF; an export made in that window from such a file should be redone.
- **Full screen on the phone pad** (walked on an Android phone: ⛶, the landscape lock, Exit and Done; not yet the back gesture, an iPhone or an iPad): ⛶ hides the title, hint and colour controls and
  gives the pad the whole screen, keeping its shape — in landscape a bigger pad (850 × 340 instead of 600 × 240 on a
  915 × 412 phone); upright, a line suggests turning the phone. Android also goes browser-fullscreen and locks
  landscape; an iPhone, which has no page fullscreen, gets the same layout without it. *Exit full screen*, *Done* and
  the phone's back gesture leave it. After *Done* in landscape the QR now fits the screen — it used to run 100 px
  past the bottom of a 412 px-high screen, where it could not be scanned.
- **Accessible names start with the visible text** (WCAG 2.5.3, raised to serious by axe-core 4.14) — fourteen
  buttons across the toolbar, the flyouts and the text panel, in English, French and Arabic; the bullet and numbered
  list labels were hard-coded English in the French and Arabic UI.
- **The placement box no longer floats above an open dialog** (it followed the pointer over the signature pad).
- **Import image keeps a transparent PNG as drawn** when it has an opaque dark frame: it was refused as "sent as a
  photo", or a semi-transparent ink came back fully opaque. A refused import no longer clears "Signature scanned"
  while the scanned signature is still on the pad.
- **The phone pad keeps a drawn signature when its drawing area briefly has no room** (a screen too short for the
  buttons in full screen): the strokes stay as drawn and the pad returns at full size once there is room; before, every
  stroke collapsed to one point while Done stayed enabled.
- **The privacy page lists everything the app stores** (English, French and Arabic): the toolbar layout, the recent
  files list, the OCR library's copy of its language data, a per-tab notice flag and the offline copies of the site's
  own files were missing, and the IndexedDB entry said Reset Session clears "this", though it leaves the recent files
  list. It now says which button deletes what, and that the data is stored unencrypted. A test now fails when
  the code stores something the page does not name, in any of the three languages.
- **Exports freeze the document they started from** — an undo, a close or an edit landing mid-export can no longer
  change what is written (milestone-2 review rounds 3–5); true edit refuses to commit over bytes it was not built from.
- **The removed-page clean-up reads a page the way the viewer does** — an inline image's data, a shading pattern, an
  operand the viewer stops on, a stream body the viewer never reads, or a null resource entry could make the clean-up (SEC-1, below)
  misjudge what a kept page draws, so something only a removed page uses could stay in the file. Each case now
  follows pdf.js's own reading, and pages are read with a faster name-only scan.

#### Changed
- Dependencies upgraded: in range (vite 8.3, i18next 26.7, node-forge 1.4.3, which closed the last audit exemption),
  and two majors in their own changes (vite-plugin-pwa 2.0, jsdom 31, the dev-only test DOM). On 2026-11-14 the two held
  back followed: i18next 27 (a `/` in a file name in a message now shows as typed, not as `&#x2F;`) and `pdfjs-dist` 6.5,
  with the removed-page clean-up re-checked against how pdf.js 6.5 reads a page split over several content streams
  and an inline ASCII85 image, and font names in Word/Markdown exports kept.
- An internal import-graph ratchet and named coordinate frames for page rectangles (no behaviour change).

### 2026-09-25 → 2026-10-08 — the limits walkthrough and the review remediation

Two pieces of work: a walkthrough of the documented limits (the "limits rows"), each one fixed or kept as a
measured ceiling, and the fixes from a whole-repo review of 2026-10-07. Again, mostly safety.

#### Added
- **Internal links survive conversion** — a jump inside the PDF becomes a Word bookmark or a Markdown anchor, and a
  link tags only the words it covers.
- **Flatten draws the file's own annotations** (sticky notes, stamps, shapes, highlights) into the page, as the
  editor shows them.
- **XFDF** follows the page the viewer shows, keeps every highlight quad, and carries form field values.
- **Compress can shrink embedded JPEGs in place** and keep the text.
- **Borderless tables reach Word, Markdown and text**, behind a gate that refuses indexes and contents pages.
- **DOCX export keeps the PDF's real font names**, the East Asian slot included.
- **Arabic overlay text** — brackets mirrored, the characters the bundled Noto font lacks drawn, the list gutter on
  the right, and tashkeel placed where the font's GPOS puts it. The Arabic font is cached on first use, so export
  works offline (for up to 90 days after that download).
- **True edit** keeps an embedded font written as literal strings, and edits an embedded simple font with no
  ToUnicode through its `/Encoding`.
- **Clear recent files** in the File menu; OCR progress names its phase (loading the model, then recognizing).
- **PAdES-B-B** in the signing engine (`ETSI.CAdES.detached`); the app keeps signing `adbe.pkcs7.detached` until
  the profile is checked in Adobe Reader.

#### Fixed — redaction and export safety
- **A page left out of an export could ride back in on a reference** (SEC-1). Deleting or redacting a page, or
  extracting a range, removed the page from the list, but a link, a shared form field or a shared resource on a
  kept page could still copy it into the file. Kept pages now link to their real export pages, a link to a
  redacted page goes to its image page, a link to a removed page is dropped, and what only a removed page uses is
  pruned. The cases that remain are listed in `KNOWN_ISSUES.md` § "From SEC-1".
- **Closing the document during an export could ship a redacted page in clear** — the export read the live
  element list; it now works from a snapshot taken when it starts.
- **Redaction burns land on the secret** whatever the page's CropBox says, on `/UserUnit` pages, over
  vertical-writing text, and over a kerned Latin run inside an Arabic line; the drop test uses where typed text is
  drawn, not its stored box.
- A redacted page keeps its safe web links; a redacted page whose thumbnail fails shows "Preview unavailable",
  never the plain page.
- Text a form's `/BBox` hides no longer exports to Word, Markdown, text, CSV or XLSX.
- Lock PDF encrypts annotations written inline in a page.
- A form that cannot be flattened fails the export instead of shipping live fields.
- **Every signature's byte range was wrong**: it covered the `/Contents` delimiters, so an independent validator
  rejected every signature the app had produced. Fixed.

#### Fixed — rendering
- CJK text encoded with an Adobe CMap shows, selects and exports; JBIG2 and JPEG 2000 scans draw; CMYK and ICC
  colour is drawn colour-managed, as pdf.js's own viewer does; on a `/UserUnit` page the rasters keep the chosen
  physical DPI.

#### Fixed — conversion to Word, Markdown and text
- Arabic words are no longer written backwards, Arabic from a second producer and Arabic table cells come out in
  typed order, and brackets in an Arabic line copy and search as typed, with real spaces between words.
- Multi-column pages export column by column: narrow gutters, a central cut, a title or figure spanning both
  columns, a page number in the gutter, and a rotated margin stamp (its own paragraph, never a heading) are all
  handled.
- A paragraph set at uniform 1.6 leading stays one paragraph; a wrapped line whose box grew stays in its paragraph.

#### Fixed — editing and correctness
- Text, pictures, signatures and comments export upright on a rotated page, and OCR "visible" words land on their
  text there.
- Times New Roman in bold or italic exports instead of failing.
- True edit finds the run pdf.js draws under the click when a page nests transforms or draws text inside a form,
  falls back to the overlay for a form another page shares, and reports a failed form write instead of claiming
  the edit.
- The Arabic edit-text prefill reads in logical order with its word spaces; the signature prefill lands on the
  page being signed; Bates settings are checked, and a stamp too wide for the page shrinks to fit.
- Closing a document releases its pdf.js documents and workers; undoing an Insert pages and redoing it adds the
  pages again.

#### Fixed — supply chain
- RSA signatures are verified with WebCrypto, not node-forge (GHSA-86w9-cpqp-85rv has no patched forge release).
  The audit gate is now a script with one narrow, expiring exemption, and it fails closed. `source-map-js` is
  pinned past GHSA-68fv-2mgg-jv7q.

### 2026-06-27 → 2026-09-24

#### Added
- **Open from the native file picker, with a Recent-files list** (#54b) — the open side now mirrors
  the Save-dialog support that shipped in #54. Chromium offers the OS picker; Firefox and Safari keep
  the ordinary file input, unchanged. Recently-opened files are remembered so you can reopen one in a
  click. What is stored is the browser's own handle, never a filesystem path, and the browser asks
  you to re-grant access on the first open of a session — nothing about the file leaves the device.
- **Crop, completed** — numeric per-edge margins in points (#G23 v1b), eight resizable
  drag handles on the crop frame (#G23 v1c), and apply-to-all now scaling the crop to each page's
  own size rather than reusing one absolute rectangle (#G23 v1d), so "the top third of every page"
  means that on a mixed-size document. Margins convert per page; a page left with nothing to show is
  skipped rather than emptied.
- **XLSX table export** (#56b) — real numeric cells (a currency column stays summable), written
  as OPC with no new dependency, in its own lazy chunk.
- **Borderless table detection** (EH-E, closing ceiling C13) — tables with no ruled lines are
  inferred from text geometry and exported to CSV. Deliberately NOT wired into the DOCX path,
  where a false positive would silently mangle prose.
- **Whole-app QA sweep** as a deploy-blocking CI gate — boots the built artifact in real
  Chromium, exercises every reachable control, and fails on a console error, a failed request,
  or a critical/serious axe violation.

#### Fixed — redaction and export safety
- **Sanitize did not remove every script it promised to.** A JavaScript action survived when it was
  written as an indirect reference, when it was chained behind a legitimate link (`/Next`), when it
  was listed in an array, when it sat on a bookmark, and when it rode a `/Rendition` action — and in
  each case the confirmation said the document was clean. Hyperlinks chained alongside a removed
  script keep working, at every position of the chain.
- **Sanitize could freeze the tab.** The first fix for the chained-script case looped forever on a
  document whose action chain pointed back at itself, with no error and no way out but closing the
  tab. Fixed the same day; a chain that cycles now terminates and is cleaned like any other.
- **Sanitize could fail on a book-sized bookmark list** (around ten thousand entries) after that
  same fix, because bookmarks were walked recursively. They are walked iteratively now.
- **Sanitize now removes actions that reach outside the document without JavaScript** — form
  submission to a URL, launching an external program or file, opening another document, and
  importing form data — and **removes paperclip attachments together with their file**, not only
  files in the document's name tree, and associated files (`/AF`) hung on any annotation. Ordinary
  hyperlinks and in-document media actions are kept.
- **Sanitize now strips what a reader INHERITS, and cuts an attached file at its source.** A script
  hung on the page tree above a page, or on a form field's parent that the form never lists, was
  left alone by every walk and still ran in pdf.js after sanitize. An attached file that a kept media
  clip also pointed at kept its bytes. XMP metadata and associated files on an image or form
  XObject, private application data (`/PieceInfo`), a 3D artwork's start-up script, a paperclip
  hidden inside a form field, and a paperclip's own scripts all survived. Every one is now removed,
  by a pass over every dictionary in the file and by deleting the embedded stream on the file
  specification itself rather than only the reference to it (WS7 round 9, 2026-09-05).
- **A DOCX relationships part spelled `.RELS` was never scanned by the orphan-image collector**, so
  an image only it referenced was deleted on save. Part names are case-insensitive; the scan is now
  too.
- **Deleting an image in the DOCX editor now removes it from the file.** It used to drop the
  picture from the document while leaving its bytes in the package, recoverable by renaming the
  `.docx` to `.zip` — disclosed since 2026-08-05 and closed on 2026-09-04. The collector errs
  towards keeping: it walks every part's relationships, treats anything a `[Content_Types]`
  override names as live, and only ever removes files under `word/media/`.
- **Content hidden by a Form XObject's own boundary is no longer read as page geometry**, which
  could widen an inferred table region across ordinary prose and drop a whole paragraph from the
  Word/Markdown/text exports.
- **Redacted content reached every export path that does not rasterise the page.** Each was
  reproduced against shipping code before being fixed: table → CSV/XLSX; OCR "copy text" and
  "export to Word"; a redaction on a blank page; overlay text under a redaction in the
  DOCX/MD/TXT exports; the same in the XFDF export; and the OCR burn's own placement.
- **The redaction filter silently no-opped on rotated pages** (90°/270°), and on any page whose
  CropBox origin is not (0,0) — two coordinate-frame defects, each measured across all rotations.
- **A rotated redaction burned a rotated box while every filter tested the upright one**, so
  content under the parts that stick out was painted over yet stayed fully extractable in the
  Word/Markdown/text and CSV/Excel exports. Element rotation is now part of the test, on both
  sides of it.
- **Freehand ink was stamped over the burn**, so handwriting under a redaction stayed visible in
  the export. Ink is now clipped to the redactions on its own canvas — the covered pixels go and
  the rest of the same stroke is untouched.
- **A source annotation under a redaction was painted on top of the burn** and baked into the
  exported pixels — visibly. Annotations meeting a redaction are now stripped before rasterisation,
  on every path, at every rotation, with or without a crop.
- **An orphaned un-redacted page survived inside exported bytes** — absent from the page tree, so
  every viewer reported it gone, while the text sat in the file.
- Images inside a Form XObject escaped the redaction filter; the drag-placed signature rect used a
  crop-relative frame where PDF requires absolute user space.
- **Sanitize passed a script hidden inside a damaged object.** An object the PDF library cannot parse
  was carried through verbatim and invisible to every check, so a script inside it survived with a
  clean report. Such a file is now refused with an explanation instead of being passed as clean.
- **Lock PDF left link addresses and note text readable without the password** — and, for a reader
  who HAD the password, showed them blank, because the file claimed they were encrypted. A locked
  export now encrypts them. `SECURITY.md` § "Lock PDF" states what the format still leaves outside the
  encryption.
- **Sanitize & download ignored Lock PDF.** With a password set, the sanitized copy was written
  unencrypted and opened without one. It is now encrypted like every other export, without re-adding
  the document information sanitize removes.
- **Exporting, editing, signing, OCR, sanitizing or compressing a legal PDF could fail** — opening it
  never did — when a page's text happened to read like a PDF object header (for example `9 0 obj`), and the check behind that refusal slowed sharply on large files with many
  broken references — about 1.3 s on a 20 MB file with 300. Both came from the load check added the
  same day, which no longer reads the file's text at all (next entry).
- **A damaged PDF could still export with parts silently missing.** The load check that refuses a file
  the PDF library had quietly dropped part of could be fooled — by a truncated stream, by unusual but
  legal spacing or comments between objects, by an object stored inside a compressed object stream, or
  when an edited file's newest version of an object was the broken one — and the export then came out
  with that content missing. The check now asks the PDF library which objects it dropped, instead of
  searching the file for them. It also refuses a file whose dropped part is referenced only from inside a
  second damaged object, and no longer refuses one whose later revision simply restates the same value.
- **A crafted PDF could show one page and export or sign another.** The viewer finds objects through the
  file's cross-reference table; the library that builds exports and signatures reads objects in order and
  keeps the last copy. A file whose table pointed at an earlier copy, whose table marked the page's content
  as free or pointed it at the wrong bytes (the viewer then drew a blank page) — also when an update pointed
  at an older section the viewer could not read and skipped, or sat behind a cross-reference table the viewer
  could not finish, after which it reads no later table — or whose trailer the viewer follows named a different document
  from the later one the library keeps, was shown one way and exported — or signed — the other; so was a
  file whose document root the library quietly swapped for another, a page tree whose page counts made the
  viewer skip the page the library lists first, and a linearized ("fast web view") file whose first-page
  table the viewer starts from. Such a file is now refused, with a
  message that says why instead of asking you to try again;
  `SECURITY.md` § "One file, two readers" states what is still not checked.
- **A damaged PDF whose cross-reference table lists the wrong number of rows no longer refuses to export.**
  The viewer repairs such a file and reads the same content as the export library, so it now loads. A final
  audit of the viewer's reader against this check also found ten crafted shapes that still got past it, all
  from one cause: the check re-read the file the way it believed the viewer does.
- **The viewer check now runs the viewer.** Instead of modelling pdf.js, PDFturbo opens each document a second
  time in pdf.js in the background, builds the copy an export builds, and compares every page the viewer shows —
  its text and its drawing operations. None of the ten audit shapes loads any more (nine refused as a page mismatch; the tenth is a file pdf.js cannot
  open); no real file measured is refused. The check
  starts when the file opens, so an export usually finds it done. `SECURITY.md` § "One file, two readers" lists
  what it does not compare.
- **A layer the source switches off no longer appears in the export.** The PDF downloads, a page as an image,
  the thumbnails and a redacted page used to lose the file's layer settings, so every viewer drew every layer.
  They now keep them. Combining two documents that both carry layers, where one hides a layer, is refused with a
  message saying why, rather than publishing the hidden layer.

#### Fixed — accessibility, correctness, supply chain
- Three serious and one critical WCAG 2.1 AA rules cleared; 24 controls given explicit
  programmatic names. The live gate now carries **zero accepted exceptions**.
- **Desktop click-to-select was dead for two months** — destroying a node on `pointerup`
  suppresses the mouse `click`; pdf.js's text layer and the grey margin around the page each
  swallowed the deselect click.
- A failed autosave reported success (`saveState` read the wrong error property), and a leaked
  IndexedDB connection made the storage suite hang rather than fail.
- Custom-font subsetting broke on a `@cantoo/pdf-lib` minor bump — adapted at the fontkit seam
  rather than pinning back or embedding whole fonts.
- Transitive `npm audit` advisories pinned via `overrides` (`brace-expansion`, `fast-uri`).

#### Changed
- **Every dependency and CI action upgraded to its latest release** (2026-09-13). Two behaviour
  changes it brought were caught before release and handled: the PDF library became stricter about
  damaged PNG images (DOCX→PDF would have dropped them silently and opening one would have failed —
  they are now re-encoded through the browser, and an image that still cannot be decoded is reported),
  and it began silently DROPPING a PDF object it cannot parse (a file affected that way is now refused
  with an error rather than exported without the object).
- **CI and the local gate moved to Node 26** (2026-09-24; `.nvmrc`, `engines` and the workflow together).

#### Fixed — cropped-page export
- **Word/Markdown/text export on a cropped page** (closing ceiling **C22**) — on a PDF whose
  CropBox has a non-zero origin, every position in the reconstructed document was offset by that
  origin: wrong page margins, misplaced images, and typed notes interleaved at the wrong point in
  the reading order. The export now normalises text, rules, images, links and colours into one
  frame before reconstructing, so a cropped source exports like any other. Pages with an ordinary
  CropBox are byte-identical.

#### Documented
- **`SECURITY.md` § "Hiding is not removing"** — every surface graded: six genuinely remove
  content, the rest hide it. Crop, a filled shape over text, and form flattening are each called
  out, because each reads as removal and is not.
- **In-document media is not inert.** `SECURITY.md` said no browser reader plays the media actions
  sanitize keeps; pdf.js does, on a click. They are still kept — they stay inside the document — and
  the claim is corrected.
- `KNOWN_ISSUES.md` grew ceiling **C22** (flow layout on a non-zero CropBox origin), pinned by a
  confirming blocker test so it cannot rot unnoticed — and **C22 is now CLOSED** (see Fixed).
- `SECURITY.md` § "Lock PDF" listed what encryption cannot reach as though the list were complete, and
  missed the dictionaries of stream objects (a form XObject's, an embedded file's parameters). Added,
  and the list is no longer presented as exhaustive.
- Ceiling **C16** (Lock PDF limited to encryption revision 5) is **CLOSED**: the pdf-lib 2.11.0
  upgrade writes revision 6, now pinned by a test.

## [1.0.0] — 2026-06-26

First complete release. A client-side PDF editor that runs 100% in the browser — no backend,
nothing uploaded. See [`FEATURES.md`](FEATURES.md) for the full capability list and
[`KNOWN_ISSUES.md`](KNOWN_ISSUES.md) for the honest structural limits.

### Editing & annotation
- Rich overlay **text** (font, weight, underline/strike, colour, alignment/justify, line height,
  opacity, background, spacing, scale, super/subscript, outline, lists, links, RTL, format painter)
- **True in-place PDF text editing** via content-stream surgery, with editable-overlay fallback
- Shapes (arrow/rect/ellipse/line/freehand), highlight, eraser, ink fill-bucket
- Image overlay, comments / sticky notes, barcode / QR generator
- Undo / redo (50-command history)

### Documents, forms & pages
- Merge / delete / reorder / rotate pages; extract page ranges; **per-page crop**
- **Watermark** (live + export) and **Bates / page numbering**
- AcroForm fill (undoable) and **form flattening** on export

### Privacy & security
- **True redaction** (rasterised burn — text unextractable)
- **Sanitize** (strip metadata / document JavaScript / embedded files)
- **AES-256** password encryption on export

### OCR & signing
- OCR (tesseract.js, 8 languages, self-hosted assets) → searchable layer / text boxes / text / DOCX
- Visible **PKCS#12 / CMS digital signature**; in-browser self-signed certificate generation
- Approval signatures with caption + guided multi-signer panel

### Conversion & export
- **PDF → DOCX / Markdown / TXT** (structure-tag aware; headings, lists, tables, images, links, RTL)
- **DOCX editor** — rich text, tables (rows/cols + merge/split), images (insert/move/resize/cut-paste/drag),
  hyperlinks, find & replace, paste-from-Word; export to `.docx` or PDF
- **Table → CSV**, **PDF compress** (lossless / flatten-to-images), **XFDF** import/export
- Native OS "Save As" on Chromium; PNG/JPEG page export; export preview

### Platform
- Installable **PWA**; offline app shell; IndexedDB session persistence
- Full **EN / FR / AR** localisation with RTL and a shared UAX#9 bidi engine
- Keyboard shortcuts; ARIA roles/labels; skip-nav; mobile pointer & pinch-zoom support

### Engineering
- TypeScript + Vite 8 build; oxlint; Vitest (jsdom + real-Chrome browser harness)
- CI gate: `npm audit` → type-check → lint → tests (jsdom + browser) → export-coverage → build,
  auto-deployed to GitHub Pages
- All dependencies permissive-licensed (MIT / Apache-2.0 / BSD-3-Clause / OFL) — see
  [`THIRD-PARTY-NOTICES.md`](THIRD-PARTY-NOTICES.md)
