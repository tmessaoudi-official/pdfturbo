---
paths:
  - "src/export/exportPipeline.ts"
  - "src/export/exportService.ts"
  - "src/export/opStreamWalker.ts"
  - "src/export/pdfElementRenderer.ts"
  - "src/export/formHiddenText.ts"
  - "src/export/copySourcePages.ts"
  - "tests/export/copySourcePages.test.ts"
  - "src/utils/geometry.ts"
  - "src/shared-kernel/geometry/frames.ts"
  - "src/utils/flowDoc.ts"
  - "tests/browser/*redaction*"
  - "tests/browser/hide-vs-remove*"
  - "tests/browser/form-bbox*"
  - "tests/browser/raster-text*"
  - "tests/browser/_redactedAnnotationFixture*"
---

# pdfturbo gotchas — redaction

Moved verbatim from CLAUDE.md § Gotchas on 2026-09-28 (review-remediation 5.3, /rules-split). Scope: redaction burns, the hide-vs-remove audit, coordinate frames, Form XObjects, annotations under a burn, references to removed pages. These entries are this project's decision register (the design docs they came from were removed in `ac4ef68`). New entries for this area go HERE, not into CLAUDE.md. A § "…" reference names a heading in CLAUDE.md or in another `.claude/rules/` file — CLAUDE.md § Gotchas lists every moved heading; a § that names a bold paragraph (e.g. "MD/TXT parity") or paraphrases a heading resolves by grepping the phrase in `.claude/rules/`.

### A removed page rode back in on a reference — SEC-1 (review 2026-10-07, fixed 2026-10-08)

The index filter in `_assemblePdfDoc` ("do NOT remove this filter") stops a redacted page from being COPIED, but
pdf-lib's `PDFObjectCopier` deep-copies everything a copied page reaches. A GoTo `/Dest` or `/A /GoTo` link to a
removed page (redacted, deleted, outside an extracted range), or a form field whose `/Kids` holds that page's widget
(→ its `/P`), carried the page in whole: absent from `/Pages`, text in the bytes. Transitive — a chain of links
carries every page on it. A nested page goes through `copyPDFPage`, which drops `/Parent`, so it is never the whole
page tree [Verified: read `PDFObjectCopier.js`]. Every SECURITY.md "removed" row relied on documents with no
cross-page reference, which is all the pins used.

**The same root cause broke every internal link in every PDF export.** `copyPDFPage` memoises on a CLONE of the page,
so a page reached first through a reference and then copied as a kept page was copied twice; links pointed at the
orphan copy, and pdf.js's `getPageIndex` resolves a page outside the tree to **0** — every contents link opened page
1, and an annotation whose `/P` names its own page stored the page twice [Verified: pdf.js probe, 2026-10-08].

**Fix (`copySourcePages`):** the copier's `copyPDFIndirectObject` is wrapped (it is private in the typings, but `copy`
reaches it through the property at call time), so every reference to a source page is answered, never copied — a
kept page → its own destination object, allocated LAZILY so a document without page references keeps its exact object
numbering (byte-identical, pinned against the old four-line copy); a redacted page → a stand-in that
`resolveStandIns` points at its image page after `rasterizePageWithRedactions`; anything else, and any annotation
listed only on an excluded page → one cut marker that `rewritePageRefs` removes by meaning (a link to it leaves the
page and the file, a `/Kids` entry is removed, an array element becomes null, a key is deleted). Ruled by the
developer 2026-10-08: retarget redacted, drop removed, prune `/Kids`.

**Round 2 — the milestone panel found five more routes to the same leak (2026-10-08):**
- **Shared resources** (FPDF/FPDI): a resources dictionary lists every page's forms, images, fonts and graphics
  states. Ruled: keep only what the kept content DRAWS; refuse when it cannot be read. The first version pruned
  only the PAGE's dictionary and only `/XObject`, `/Pattern`, `/Shading` — and the round-2 panel leaked past it
  five ways, the decisive one from real producer source: FPDI's templates are forms whose own `/Resources` IS the
  shared dictionary (`FpdfTplTrait` writes `/Resources 2 0 R`), so the copier reached the unpruned original through
  the form. Also an appearance stream or tiling pattern carrying it, one shared `/XObject` SUB-dictionary under
  separate page dictionaries, and a removed page's ExtGState soft-mask group or Type3 glyph procedure. **The fix is
  per OWNER and per ENTRY, not per dictionary:** `ResourcePruner` replaces the resources of every owner the copy
  reaches — the page (before the copy) and, inside the copier hook, any form, pattern, appearance or Type3 font
  with resources of its own — with a clone that drops an entry of `/XObject`, `/Pattern`, `/Shading`,
  `/ExtGState`, `/Font` or `/Properties` (`/ColorSpace` too until round 3) only when the owner does not draw it AND a left-out page
  reaches it (`reachableFromPages`, which never crosses into another page or up its tree). So an owner that shares
  nothing with a left-out page is copied exactly as before and is never even read, and the refusal fires only
  where pruning matters. "Draws" follows pdf.js: `Do`, `Tf`, `gs`, `scn`/`SCN`, `sh`, `BDC`/`DP`, recursing into a form, Type3 font or soft-mask group whose own `/Resources` is
  not a dictionary, and into a tiling pattern ALWAYS (pdf.js merges a pattern's resources with its parent's). A
  stream pdf-lib built after the load (a typed value's flatten) is read unencoded, not refused. Unreadable →
  `ExportResourcesUnreadableError` (`toast.exportResourcesUnreadable`). Opt-in (`pruneSharedResources`) for the PDF
  outputs only — `_assemblePdfDoc` and `downloadPage`; a render shows only what a page draws. **Compress → flatten
  to images** assembles with `assemblePdfBytes({ rasterOnly: true })`, which skips the prune, so the refusal's way
  out cannot itself refuse — it was going to, because Compress assembles first.
- **Fields named by an action** (`/ResetForm /Fields`, `/Hide /T`): any dictionary with its own `/FT` that is not on
  a kept widget's chain is cut in the copier hook — only when some page is left out, so a full copy keeps a loose
  field's value as pdf-lib's own copy does (R2-7).
- **The catalog and the page tree**: a signature's `/Reference /Data` names the catalog; a reference to it or to a
  `/Pages` node is cut, since copying either carries every page, field, outline and inherited resource (R2-3).
- **A stray delimiter froze the tab**: `tokenizeContentStream` looped forever on a top-level `)` `]` `>` `{` `}`;
  the prune put it on every PDF export. It throws now, and every caller already fails closed on a throw (R2-5).
- **`/Type` and `/Subtype` are read with `lookup`**, so an indirect name is recognised (R2-8).
- **Sibling fields**: a kept widget's `/Parent` chain brings its ancestors, whose `/Kids` name a sibling field
  holding the removed page's typed `/V`. Every child of a chain field that is neither on a kept chain nor a kept
  widget is cut.
- **Orphan page dictionaries** (what a pre-fix export left behind, outside `/Pages`): any `/Type /Page` reached by a
  reference is cut, not only those in the source page tree.
- **Step 1 removed every annotation whose GoTo pointed at a cut page**, not only links — a button with a GoTo action
  vanished. It is `/Subtype /Link` only now; other annotations keep their place and lose the key.
- **Housekeeping**: an indirect `/Kids` array is recognised as one (it held a null); dropped links are deleted
  after every page has dropped them, and a reference to one (an `/IRT` reply, a `/Popup` `/Parent`) is cut too.

**Round 3 (2026-10-08) — four more, and one reversal:**
- **Colour spaces are no longer pruned.** pdf.js resolves a colour-space NAME outside `cs`/`CS` — a shading's own
  `/ColorSpace`, an Indexed or Separation base, an alias — so dropping an entry the kept content "did not draw"
  recoloured kept pages. A colour space draws no content, so it is copied whole; disclosed in `SECURITY.md`.
- **An inline owner** — a Type3 font or form written as a direct dictionary inside a shared `/Font` or `/XObject`
  sub-dictionary — was copied with its own resources unpruned. `pruned()` now prunes an inline owner in place. A
  Type3 glyph that draws with the font itself would recurse forever, so the guard is per OWNER (`inProgress` in
  `prunedOwner`) and it REFUSES; a guard keyed on the resources dictionary falsely refused a legal font whose own
  resources sit inside the shared dictionary.
- **A field whose `/FT` is inherited** from its parent slipped the action-named cut (`isField` walks `/Parent`,
  bounded at 64), and an **inline widget** on a kept page lost its field value when another page was left out
  (`keptFieldChain` now counts inline annotations).
- **InDesign's `/Span<</ActualText<FEFF…>>> BDC` refused the export.** `readUntilBalanced` read the hex string's
  `>` as a dictionary close; it skips `<hex>` now. Found on the census report: 51 of its 67 pages refused.
- **`reachableFromPages` is iterative** (a 20 000-object chain overflowed the stack) and stops at the catalog and
  the page-tree nodes. (The catalog / page-tree cut itself was already ungated before round 3 — this line said round 3
  made it so, corrected at round 4.)
- Measured cost: deleting the last of Publication 17's 142 pages took 3706 ms pruned vs 150 ms (load ~19, round-3
  code); the round-4 re-measure (6510 vs 1278 ms) was an order artefact; round 5's warm median is 11061 vs 127 ms at load ~24 — the plan's § Fragile and `KNOWN_ISSUES.md`
  carry the current figures.
- **Row 10's first step: a name-only scan instead of the full tokenizer (plan row 10, `daa298a`, 2026-10-17) —
  `scanNamedOps`'s DEFAULT mode, which the prune no longer uses (next item).** It reports the eight drawing operators
  (`Do`, `Tf`, `gs`, `scn`, `SCN`, `sh`, `BDC`, `DP`) with their name operands and operand count, lexing exactly as
  `tokenizeContentStream` does — strings, comments, `<<…>>` with hex and comments inside,
  arrays up to the first `]`, inline images, the throw on a stray delimiter — so **a lexing change goes into both**:
  `tests/utils/scanNamedOps.test.ts` compares them on edge cases, 4000 seeded random streams (`Math.imul`: the first
  generator repeated after 179, S10-2) and every stream of the 40 tracked fixture PDFs (`git ls-files`, 196 streams,
  both counts pinned). Separately, and not a test: a probe found 0 mismatches on the 5,974 streams of the 15-file
  corpus. A divergence is a leak in one
  direction (a name in a string counted as drawn keeps the removed page's resource) and a missing resource in the
  other. Sabotage on `scanNamedOps.test.ts` + the five `copySourcePages*.test.ts` files (329 cases then), each restored with
  `cmp`: strings not skipped → 210 red; comments → 5; hex inside a dictionary →
  exactly the InDesign `/ActualText` cases + its edge case; inline images → its edge case + the fuzz; stray delimiter
  not thrown → 7; `Tf` reading its last operand → 14; `scn` dropped → 7; a one-operand `BDC` naming properties → the
  case added for it in `copySourcePagesScan.test.ts` (that rule predates row 10 and had no test).
  Since S10-1 the prune passes `{ pdfjs: true }`, so this mode has no production caller; it stays tokenizer-equal for
  the true-edit migration (plan row 31), and the fuzz and fixture tests above run it only — the pdf.js mode has its
  own oracle and differential (next item).
- **The prune reads a page the way pdf.js's parser and preprocessor do, every operand of its specification type —
  `scanNamedOps(…, { pdfjs: true })` (S10-1, row-10 panel rounds 1–5, 2026-10-17).** Round 1: the tokenizer ends an inline image at the first `EI` between
  whitespace; pdf.js (`Parser.makeInlineImage`) ends it by its FIRST filter (`/F` before `/Filter`, an array's first
  entry) — DCT at the JPEG end marker, ASCII85 at `~>`, ASCIIHex at `>` — and an unfiltered one at an `EI` whose next
  15 bytes are printable (a lone NUL allowed) and lex, within 75 bytes, as a known operator with its operand count,
  else the last such `EI` at the end of the stream. So `BI /F /DCT ID <jpeg> EI /Fm2 Do <jpeg end> EI` was a P0: the
  prune counted `/Fm2` as drawn and kept the removed page's form, which pdf.js never draws. pdf.js also splits a word
  into known operators (`qBI` is `q` then `BI`, `DoQ` is `Do` then `Q`), and a control byte before a printable one is
  an operator of its own. **Round 2 found the same class one level up**: round 1 had ported pdf.js's inline-image and
  word rules onto the TOKENIZER's syntax, and the syntax still differed. A `%` inside an array is a comment to pdf.js
  (`/Fm1 Do [ % ] /Fm2 Do` draws `Fm1` only — the `]` is commented out — and the scan counted `Fm2`, R2S-1, P0); a
  dictionary is key/value pairs, so a `>>` where a value goes is that value and a `<<` where a key goes is skipped
  (R2S-2); a `null` operand is dropped (R2C-3); an unknown operator keeps its operands for the next known one, and a
  fixed-arity operator sets surplus leading operands aside and takes them back when short. And a page's streams are
  joined BACK TO BACK (`StreamsSequenceStream.readBlock`), while `contentOf` put a newline between them, so a name or
  an inline image split across two streams, or a comment running into the next one, read differently (R2C-1, P0). So
  the mode became a structural mirror rather than a set of ported rules: `pdfjsParser` follows `Parser.getObj`
  (arrays to their `]`, dictionaries as pairs, `int int R` as a reference, its two-token look-ahead) and `scanPdfjs`
  follows `EvaluatorPreprocessor.read` — the operator table `PDFJS_OPERATORS` (re-derived from the installed
  `pdf.worker.mjs` by a test), arity, the set-aside operands, the limit of 10 invalid path operators and of 33
  operands. **Round 3 found the class one layer further up, in pdf.js's evaluator** (R3S-1, P0): `TJ` iterates its
  operand, so `5 TJ` throws, the evaluator's outer catch drops the rest of the page under `ignoreErrors`, and a
  `/Fm2 Do` after it — counted by the scan — is never drawn; `[(a)] Tj`, a bare `5 EI` and a dictionary `Tf` size
  stop the drawing path the same way (the last one empties the whole operator list), and `handleColorN` throws on a
  pattern name it cannot resolve under a Pattern colour space (R3S-2). A mirror of the evaluator would be one more
  layer for the next round to find, so the fix is a RULE: every operand must be of the type PDF 32000 gives its
  operator (`PDFJS_OPERAND_TYPES`: numbers, strings, names, `TJ`'s array of numbers and strings, `d`'s array of
  numbers, `BDC`/`DP` properties as a name or dictionary, `EI`'s image; a variable-count colour operator takes
  numbers and, for `scn`/`SCN`, a final name), and `collect` refuses an `scn`/`SCN` name that is not a tiling pattern
  (a stream) or a shading pattern. pdf.js stops on some wrong types and tolerates others; the scan refuses them all,
  the safe side, and that costs nothing measurable: 0 refusals on the 3,604 joined pages and forms of the corpus
  (`var/claude/row10/refusals-r3.jsonl`). The pattern check refuses under any colour space, because the scan does not
  track it (row 33). Round 4 refuted this entry's claim that the evaluator's other
  resource reads cannot stop the page: `Do`, `sh`, `cs` and a tiling pattern's own content are caught under
  `ignoreErrors`, but `Tf`'s font (`loadFont` on a `/Font` that is not a dictionary), an inline image's `/OC`
  (`parseMarkedContentProps`) and a filtered mask that fails to decode (`createMask`) throw past it, and a `BDC`
  `/MCID` or ExtGState value that is a dictionary puts a pdf.js `Dict` into the operator list, whose `structuredClone`
  fails and empties the whole page (R4S-2, R4S-3, R4C-1, R4C-2). So it THROWS —
  the export refuses — where pdf.js's lexer, parser or preprocessor stop reading the page (a lexer error such as `-x`
  or `.x`, a stray `)`, an array or dictionary cut off by the end of the stream, an 11th path operator short of
  operands, a 34th operand, an operator past 128 bytes), on an operand of the wrong type, and where the scan cannot
  follow pdf.js: a filter given by reference, `ID` or
  `BI` inside an array or dictionary, a byte after `ID` that is not whitespace (pdf.js lexes it twice), a DCT marker
  as the last byte of the page (pdf.js loops for ever; reachable since the join fix). pdf.js loses up to two tokens
  before a stop — the scan refuses the whole page, the fail-closed side. Without the option the scan stays equal to
  the tokenizer (previous item), which the true-edit engine still uses (plan row 31). Corpus: the pruned bytes are
  identical to the code before S10-1 on all 15 files (39 runs, `var/claude/row10/bytes-r2.jsonl`, re-run on the
  round-3 code as `r3`: 0 of 45 exports refused). Cost, the three
  scans alternating in one process at load ~2.5 (`var/claude/row10/scancost.jsonl`, `r2-final`), plain / pdf.js
  mode / tokenizer: Publication 17's 1,001 streams 184 / 426 / 499 ms, the census report 78 / 123 / 218, the GPT-3
  paper 8 / 20 / 23 — the mirror still reads faster than the tokenizer did, at about 2.3× the plain scan (round 3's
  type check: Publication 17 439 ms, `r3`). **Bounds, stated:** pdf.js's evaluator was audited, not mirrored, and the
  evaluator-recovery class round 4 found is a stated bound (developer ruling 2026-10-17, plan row 35): where pdf.js
  stops, or empties the page, on what a well-typed operand RESOLVES to — the four reads above, and a `Do` name equal to
  pdf.js's per-page inline-image cache key (`inline_img_N`, R4C-3) — a removed page's form the kept page names after
  that point is kept, though pdf.js never paints it there. Everything after such a stop is the kept page's own content
  stream, exported as written whatever the prune decides; each shape needs a malformed or built file, and all seven
  leaked identically at `fffe15f`, before row 10 (probe). The same class inside a Type3 glyph is wider: pdf.js runs a
  glyph with no error recovery, so any error there (a name the resources lack is enough) empties the whole glyph,
  a form drawn BEFORE the error included, while the prune keeps it (round 5, R5C-3). These are the stops the audits
  found; a stop they missed is read past the same way. A numbers-only `scn`/`SCN` under a Pattern colour
  space stops pdf.js too (`handleColorN` pops a name that is not there), and the scan, which does not track the colour
  space, keeps reading (row 33); a `scn`/`SCN` name counts as a drawn pattern under any colour space, while pdf.js draws one only under a
  Pattern colour space — an over-keep of the removed page's pattern, which no viewer draws but the bytes carry
  (R2S-3, plan row 33); the DCT and ASCII85 end searches start again after every rejected candidate, so a stream of
  many unterminated images costs quadratic time on the main thread (248 KB took 3.6 s; R2C-2, plan row 34); and the
  mirror follows pdf.js 6.5.438 (6.3.289 until 2026-11-14; next item) — only the operator table is re-derived by a test, so a pdf.js upgrade that changes
  `Parser` or the preprocessor diverges silently until the oracle tests below catch it. Two more bounds from round 5:
  a removed page's form drawn only through a shading pattern's `/ExtGState` soft mask is KEPT — PDF 32000 draws it
  there, pdf.js does not (developer ruling 2026-10-17, R5S-2: follow the specification, the over-keep side); and a
  stream's own `/Resources` is read as drawn through only for a form, a tiling pattern, a page's content and an
  appearance, so a soft-mask group written without `/Subtype /Form` loses the shared entries it draws — a drawing
  lost, never a leak (`KNOWN_ISSUES.md` bounds 5 and 6). Guards:
  `tests/export/inlineImagePdfjs.test.ts` (74 since 2026-11-15 — 73 at 6.5.438, plus a DCT marker ending a one-member array, pdf.js the oracle on the kept page, read BOTH ways — its text layer and
  its operator list, the forms told apart by their BBox width, the list walked into a tiling pattern's own (R4C-5) and
  into every Type3 glyph's (`charProcOperatorList`, a `Map`; R5C-4) — because the two part where the evaluator stops on one
  path only (R3C-2: the text-only oracle passed shapes pdf.js never paints); each case checks what pdf.js reads, what
  the scan reports and whether the export carries the removed page's form — leak shapes, controls, two-stream joins,
  the parser and evaluator stops, a DCT marker ending the page through `contentOf` (R2C-4, R3K-2), the
  pattern-name refusal with its control, and round 4's pattern shapes: a shading pattern written as a stream whose body
  draws the removed page's form, a shading dictionary accepted, a tiling dictionary refused, and a tiling pattern
  drawing that form as the control that the oracle sees inside a pattern), `tests/utils/scanNamedOpsPdfjs.test.ts` (100: the table, every operator run
  into letters with exactly its operand count and types — the types written out independently of the scan's table —
  the word rules, the type refusals and the refusals the oracle cannot drive) and
  `tests/export/prunePdfjsDifferential.test.ts` (3000 seeded streams built from the shapes that have diverged, half
  split into two streams; the scan must equal both what pdf.js paints and what its text layer reads: 695 read and
  equal, 2305 refused, 188 painting a form on 6.5.438 with the `~` piece (715 / 2285 / 232 on 6.3.289) — all pinned; 1000 seeds before round 3's refusals took most of them, and
  on the round-2 code the new oracle reds on the type shapes). The differential calls the scan directly, so it cannot
  see `contentOf` or the pattern check in `collect`: the stream join and the pattern name are pinned by the oracle's
  cases alone. Sabotage, predicted first, each landed and restored with `cmp`, re-measured on the round-3
  code (oracle file, unit file; [red] marks a mutant the differential also caught). Round 3's five: the operand types
  unchecked → 7 + 13 [red]; an unresolved pattern name accepted in `collect` → 1 + 0 (the differential calls the scan
  directly and cannot see it); `TJ`'s array elements unchecked → 0 + 1 [red]; a dictionary passing as a number → 1 + 1
  [red] (its first version also let a number pass as properties and reded 34 + 2 — the mutant was wrong, not the guard;
  corrected and re-run); `EI` taking any operand → 1 + 1 [red]. The round-2 mutants, re-measured: `collect` without the
  option → 44 + 0 (36 in round 2, plus the seven evaluator stops and the pattern case); the DCT finder off → 3 + 2 [red]
  (plus the DCT-marker-ending-the-page case); ASCII85 off → 1 + 0 [red]; ASCIIHex off → 3 + 0 [red]; the binary check
  off → 4 + 0 [red]; the look-ahead always true → 2 + 0 [red] (predicted 3 in round 2: `-x` after an `EI` is refused by the parser before
  the look-ahead); the NUL rule removed → 1 + 0; the greedy split off →
  3 + 75 [red] (76 in round 2: `EI` left the per-operator case, which now needs an image operand); the 128-byte throw
  removed → 0 + 1; `BD` dropped from the table → 0 + 2; the DCT hang guard answering the end → 1 + 1 (plus the
  DCT-marker-ending-the-page case); the whitespace-after-`ID` check removed → 0 + 1 [red]; the reference refusal
  removed → 0 + 2; `/Filter` read before `/F` → 1 + 0; an array's last filter → 1 + 0; a value-position `>>` closing
  the dictionary → 1 + 0; a key-position `<<` nesting → 2 + 0 (predicted 1 in round 2: the value-position case also holds one); `null` kept as an operand → 2 + 0 [red]; an unknown
  operator dropping the operands → 1 + 1 [red]; set-aside operands never taken back → 2 + 0 [red]; no invalid-path
  limit → 1 + 0; no 33-operand limit → 1 + 0; the end of the stream inside an array tolerated → 1 + 0 [red]; the
  streams joined with a newline again → 5 + 0 (3 in round 2, plus the two DCT-marker cases, one stream and split);
  references not read → 0 + 2 [red]. Record: `var/claude/row10/sabotage-r3.json` (round 2's: `sabotage-r2.json`;
  round 1's, on the ported rules: `sabotage.json`). **Round 4** (on `ef14117`) found one more
  defect in round 3's own check: a shading pattern written as a STREAM passed it and then fell into the tiling branch,
  so `collect` read its body as drawing and kept the removed page's form; pdf.js reads only `/Shading` (R4S-1/R4C-4,
  pre-existing). A type-2 pattern now draws nothing of its own in `collect`'s recursion — and, since round 5, in the
  owner prune either (below). The differential cannot see it — it calls the scan,
  and the leak was `collect`'s recursion — and its resources are fixed and well-formed, so it covers content syntax only
  (R4C-5). Sabotage, predicted first, each landed, red on exactly its case, restored with `cmp`
  (`var/claude/row10/sabotage-r4.json`): round 3's line back → the stream case; shading not accepted → the stream and
  dictionary cases; a tiling dictionary accepted → its refusal case; the oracle not walking nested lists → the tiling
  control. **Round 5** (on `e7fe819`, the 5-round cap; developer ruling 2026-10-17: fix every finding, no round 6,
  close row 10 without a clean round): the owner prune (`prunedOwner`) read ANY stream's body as drawing through its
  own `/Resources`, so a shading pattern, a shading or an image carrying the shared dictionary kept the removed page's
  form (R5S-1/R5K-1/R5C-1, P0); it reads a body only for a form or a tiling pattern now, and an appearance without
  `/DA` is registered too (pdf.js draws it whatever its `/Subtype`). A `null` resources entry is present to pdf.js
  (`Dict.has` is `map.has`) and hides the parent's, which pdf-lib's `has` calls absent — so a tiling pattern's
  `/XObject null` and a content stream's `/Fm2 null` kept the page's `Fm2` (R5C-2, P0); both hosts test
  `get(key, true)`. A Type3 font whose own `/Resources` is there, pdf.js-truthy and not a dictionary draws nothing
  (pdf.js runs the glyph with `get("Resources") || resources` and no recovery), so it refuses; a falsy one (`0`)
  inherits like a form (R5C-3, `pdfjsFalsy`). Every round-5 leak case fails at `fffe15f` and its control passes
  (`var/claude/row10/pre-existence-r5-fffe15f.out`): pre-existing. Sabotage, predicted first, each landed, red on
  exactly its cases, restored with `cmp` (`var/claude/row10/sabotage-r5.json`): every stream body read → the 4
  stream cases; the tiling `has` back → the tiling-null case; the merge `has` back → the content-stream-null case;
  the Type3 refusal off → its case; the falsy test reduced → the `/Resources 0` control; the DA-less appearance
  unregistered → the appearance control; the oracle not walking glyphs → the two Type3 controls.
- **pdfjs-dist 6.5.438 — the mirror re-derived (dependency-upgrade-2026-11, 2026-11-14).** Two of pdf.js 6.5's changes
  reach the scan, each found red by the oracle or written red first. **P2:** `StreamsSequenceStream.readBlock` now writes
  a line feed after every member of an ARRAY `/Contents` (a single stream, which `Page.getContentStream` returns as it
  is, gets none), so `contentOf` appends one per array member and R2C-1's back-to-back join is history: an inline image,
  a comment or a name ends with its stream. The R2C-1 shapes read the other way now (image and comment: `Fm1`+`Fm2`
  drawn); a name split as `/Fm` | `2 Do` leaves `Do` a NUMBER, which pdf.js tolerates and the scan refuses (a STOPS
  case); `5 T` | `J` is two words (a control), and the TJ stop is `5` | `TJ`. **P3:** an inline image's ASCII85 data ends
  at its FIRST `~` (`findASCII85DecodeInlineStreamEnd`; 6.3 also wanted whitespace and `>` or `EI`) — no test reached
  the old rule, so two oracle cases (a draw before the `~` is image data; a draw after its `EI` is read) and a `~x EI`
  piece in the differential came first. **P5:** a DCT marker ending an array member is no longer the page's last byte, and
  pdf.js 6.5 reads it (~23 ms) — two oracle cases with forms present; the single-stream marker still hangs pdf.js (killed
  at 45 s) and still refuses. Sabotage, each landed and restored with `cmp` (`var/claude/deps-upgrade/sabotage-p2p3.txt`):
  the line feed dropped → exactly the 5 join cases (the differential calls the scan and cannot see `contentOf`); the 6.3
  ASCII85 rule back → the 2 P3 cases + the differential. Read and unchanged: `EvaluatorPreprocessor`, `ObjectLoader`, and
  the evaluator's `Do`/`Tf`/`gs`/`scn`/`sh`/`BDC` handling and error stops.
- **The DECODER changed too, and the oracle could not see it — a stored deflate block cut short (dependency-upgrade-2026-11,
  panel round 1 safety F1, P0, live from `bc1ecd6` until the fix; 2026-11-15).** pdf.js 6.5's `FlateStream.#readBlock`
  appends only the bytes a stored block actually holds; pdf-lib 2.11's `FlateStream` (a port of pdf.js 6.3) sets
  `bufferLength = end` before reading, so a block that declares more than the stream holds decodes with up to 65,535
  trailing NULs. `contentOf` decodes with pdf-lib, so the mirror read NULs pdf.js never draws: an inline image's DCT or
  `EI` end moved, and a removed page's form shipped in the export (the safety lens's A and C shapes) or a drawn form was
  dropped (B). The load guard passes it — the copy carries the same bytes. Every oracle and differential fixture was an
  UNFILTERED stream, so no test compared the two decoders. **Fix, fail-closed like `/Predictor` and `/F`/`/DP`:**
  `decodeFlateStrict` decodes each FlateDecode stage's input (the filters before it, decrypted the same way), and the
  stage must inflate with `fflate.inflateSync` after the 2-byte header to exactly pdf-lib's bytes, else the stream is
  unreadable and the prune refuses. The last stage's lenient decode IS the stream's decode, taken once. The inflate
  writes into a buffer of pdf-lib's length + 1, which fflate never grows: a longer output clamps to that length (and a
  stored block that overflows it throws), so a longer output still mismatches, and fflate never reallocates. Raw inflate, not `unzlibSync`, which cuts 4 bytes off for an Adler trailer most
  producers' streams may lack. Measured on the 15-file corpus plus the 40 tracked fixtures: 3,204 Flate streams, 0 that
  pdf-lib decodes and the strict inflate rejects or reads differently (`var/claude/depup-p0/strict-corpus.jsonl`) — no
  new refusal on a known file. pdf.js 6.5 also turns a Huffman-block `FormatError` into partial output; pdf-lib throws
  there, so that shape already refused. Guard: `tests/export/pruneFlateTruncated.test.ts` (15 at the fix, 20 since the native-path block — five refusals incl. one
  behind ASCII85 and one past the 1024-byte `DecompressionStream` threshold; nine controls read exactly as pdf.js paints,
  stored, Huffman with and without the trailer, behind ASCII85; and a differential: four members cut at every length and
  three stored blocks declared 1–48 bytes long, refused or exported as pdf.js paints — 337 refused / 12 read, pinned).
  **The cut-only differential was GREEN on the unfixed code**: cutting removes content, and the padding only bites when
  the content is all there and the block claims more. Sabotage, each landed and restored with `cmp`: the check off →
  the 5 refusals + the differential; only a first-position stage checked → exactly the ASCII85 case. Three mutations
  stay GREEN and are OUTCOME-ONLY, not weak guards: the byte compare never failing, the buffer without its + 1, and the
  length check off — fflate throws `unexpected EOF` on every divergent shape known, so the catch refuses before the
  compare runs; the compare is the backstop for a shape that inflates cleanly to other bytes, which no fixture has.
  **The native path:** pdf.js reads page content through `asyncGetBytes`, which tries the native
  `DecompressionStream` when the COMPRESSED stream is at least 1024 bytes (`FlateStream.#MIN_NATIVE_COMPRESSED_LENGTH`)
  and falls back to its own decoder when that rejects. The file's `BIG` padding is spaces, which deflate shrinks to a
  few bytes, so its Huffman controls never reached that path; a second block (5 cases) pads with 2000 incompressible
  characters in a `%` comment and SPIES on the global — pdf.js runs in the test's thread under jsdom, so the native
  reader is observed, not inferred (a control under 1024 bytes reads zero calls; what Node's reader does with each
  member — rejects the stored and the trailer-less ones, inflates the one with its trailer — was probed directly,
  `var/claude/depup-b2/native-probe.txt`): a complete stored block and a Huffman stream without its trailer (native rejects
  both) and one with its trailer (native inflates it) each export exactly what pdf.js paints, and the block declared
  40 bytes long refuses (the check off → that case + the original 6). **A real-Chrome twin was tried and dropped:**
  with `prune-flate.browser.test.ts` in the suite, OTHER browser files failed to import (`Failed to fetch dynamically
  imported module`, a test file or `src/export/exportService.ts`) — in four full runs on 2026-11-15: one 30 s timeout,
  then 2, 2 and 5 files plus one file's dynamic import, a different set each time, each green alone, no assertion
  failure; a cold A/B gave those 5 + 1 with it and 0 without (763 tests, the P0 gate's count), and a trivial 135th file
  in its place gave 0 (`var/claude/depup-b2/{ab,dummy}.log`). The mechanism was not found. Measured once alone, the
  padded twin passed 4/4 in Chrome and the check off failed exactly its refusal case (2026-11-15, a one-off, not in the
  suite). **Residual:** no test in the suite exercises Chrome's own inflate; Node's is the native reader exercised. **Cost**, on a probe that
  mirrors the committed check (`var/claude/depup-p0/checkcost-v3.mts`, two runs at load ~5.6): Publication 17's 1,007
  Flate streams (2,774 KB compressed) take 144–201 ms to decode alone and 308–487 ms with the check, about 2.1–2.4×;
  the census report's 527 streams 63–78 → 116–137 ms. A NUL-tail fast path that skipped the check was rejected:
  always-strict keeps one rule. Not covered: LZW,
  ASCII85, ASCIIHex and RunLength parity rests on the safety lens's read that their 6.3 → 6.5 diff is empty;
  `formHiddenText.ts` writes pdf-lib's decode into its throwaway copy, a fidelity bound that errs towards keeping text.

**Round 4 (2026-10-08) — what a kept owner draws through, the way pdf.js resolves it:**
- **An ExtGState `/Font [font size]`** sets the font like `Tf`; a Type3 font set that way with no resources of its own
  draws from the current ones (`handleSetFont` passes them), so its glyphs' forms were dropped from a kept page. The
  `gs` case now recurses into it.
- **A content stream's own `/Resources`** (a PDF 1.1 shape) is merged over the page's by pdf.js
  (`#getMergedResources`, `Dict.merge` with `mergeSubDicts`: the stream wins, and only two DIRECT sub-dictionaries
  merge) — for a single stream only: an array `/Contents` becomes a `StreamsSequenceStream`, which has no dict. The
  page's drawing is collected in that merged view (`mergeResources`), the stream's own dictionary is pruned against
  the same drawing (`pageContent`), and a page entry counts as drawn only when the merged view resolves the name to
  THAT entry — a stream's `/Fm1` shadows the page's, and keeping the page's by name leaked it.
- **Inline owners anywhere**, not one level deep: `pruneNested` prunes every owner written inline inside a resources
  entry (a Type3 font in an inline ExtGState's `/Font` array) and, in the copier hook, inside any object copied. And
  an inline owner is pruned even when nothing else in the dictionary is shared — the early exit skipped an inline
  Type3 font whose INDIRECT `/Resources` only the kept page reached but which listed the removed page's form.
- **A field's or widget's `/DR`** names a resources dictionary (FPDF-style, the shared one) and was copied whole. It is
  an owner now: it keeps what the `/DA` strings it serves name — its own (inherited through `/Parent`, then the
  form's) and every descendant's. ASSUMED, not ruled.
- What a direct dictionary with a `/Resources` key can be, besides a Type3 font: a page or a page-tree node (both cut
  before the pruner runs). Anything else that shares resources with a left-out page cannot be read, and refuses.
- The sign-rect box (`assembledPageBox`) assembles without the prune: it only reads the crop box (R4-K-3).

**Round 5 (2026-10-08, the cap round) — "is this owner drawn", not only "what does it draw":**
- **`touches` is transitive** (memoised, stopping at pages, the catalog and the page tree). An entry only the kept
  page reaches but never draws — a wrapper form, pattern or soft-mask group whose own resources name the removed
  page's form — was kept (shallow `touches` said "not shared") and then pruned against its OWN content, which draws
  that form. It is dropped now, being undrawn.
- **A tiling pattern's own categories hide the parent's whole** (pdf.js merges without `mergeSubDicts`): its content
  is collected in that overlay, and only names in the categories it lacks count as drawn from the parent.
- **An array `/Contents` member's own `/Resources` draws nothing** (pdf.js never reads it): pruned against no content
  — unless the same stream is ALSO a page's single `/Contents` or a form, which round 6 registers first (below).
- **Owners inside a stream's dictionary and in the page node's other entries** (an inline widget's `/DR`) are pruned:
  `pruneNested` walks stream dictionaries, and the page loop runs it over every page entry but `/Resources`,
  `/Parent` and `/Contents`.
- **A self-listing inline Type3 font refuses only where its resources are shared**; unshared, it is kept as it is —
  round 4 had made a legal, unshared font refuse every export that left a page out.
- (Round 5 left one shape "not fixed, inferred only": a stream that is one page's single `/Contents` and another's
  array member, pruned by whichever page was copied first. Round 6 measured it red in both orders and fixed it.)

**Round 6 (2026-10-08, by inventory, not by hunt):** the developer ruled the sixth round a different method — two
tables, every pdf.js 6.3.289 site that resolves a resource name or picks a resources dictionary (A, 32 rows), and
every PDF 32000-2 key that leads to resources or to something drawn (B, 68 rows); an unmatched row is a finding.
`var/claude/raw/m1r6-table{A,B}.md` (gitignored) hold only the unmatched rows and a one-line "clean/modelled" range —
the matched rows exist only in the round-6 reviewers' transcripts, and Table A rows 21, 25, 27 and 29–32 are accounted
for nowhere on disk (R7-K-2, corrected here by R8-K-6); the unmatched rows and what now matches them are the matrix in
`docs/plans/review-remediation.plan.md` § "SEC-1 inventory". Fifteen findings, fourteen fixed:
- **A page's resources are merged with EVERY ancestor's** (`reachableFromPages` walks `/Parent`): a form named only by
  the page-tree node and drawn by the kept page was not reached, and its shared resources went unpruned.
- **The structure tree is cut whenever a page is left out** (`isStructure`: a StructElem or StructTreeRoot, or the S + P shape, that is a
  member of the catalog's tree): a PDF 2.0 structure destination (`/SD`, or an element as `/Dest`) names an element
  whose `/P` chain is the whole tree. A link keeps its `/D` and loses `/SD`; a link whose only target is an element goes.
  With every page kept the tree carries nothing the export lacks and is copied as before (the 6C review found the
  first version cut it always, changing clean exports; pinned by two every-page-kept cases).
- **A field-tree node is a field by membership**, not by `/FT`: an intermediate node without `/FT` still holds `/V`.
- **Data no viewer draws for the kept object** — `/PieceInfo`, `/Thumb`, `/DPart`, `/Alternates` — is dropped from a
  kept object when it reaches a removed page (`dropsUndrawn`), kept byte-identical otherwise.
- **A resources category outside the standard eight** is dropped when it reaches a removed page.
- **An XObject's `/OC` given as a NAME** resolves in the caller's `/Properties`, which therefore counts as drawn.
- **A tiling pattern is collected with its own copy of `seen`**: a form drawn first by the pattern and then by the
  page was skipped the second time, and the page's draw was missed (and the reverse order).
- **A widget appearance pdf.js regenerates** (merge of `/DR`, the appearance's `/Resources`, the AcroForm `/DR`)
  draws the `/DA` font: every `/DA` seen for an appearance is accumulated (`appearanceDA`), whether the widget is
  inline, indirect, or shares its appearance with another.
- **Every kept page's content is registered before any object is copied**, so the copy order no longer decides how
  a shared stream is pruned; an array member is "draws nothing" only when it is neither a single `/Contents` nor a form.
- Disclosed, not fixed: a widget's `/MK` icon is kept with the widget even when the removed page draws the same form
  (`SECURITY.md`). The cost was re-profiled (`KNOWN_ISSUES.md`; tokenizing is half of it).

**Round 7 (2026-10-08, full panel, then "bound the hunt"):** 17 code-shaped findings in the raw files (R7-C-1..7,
R7-S-1..8, -10, -12), 15 fixed and 2 disclosed (S-7, C-7) — the "11 code defects" this line and the developer's
question carried was a de-duplicated count no file records (R8-K-7); the developer ruled to fix them by CLASS,
disclose what needs a broken file, and run one focused round. The classes, each a rule rather than a shape:
- **A cut that only catches what its walk found fails open.** The structure cut now takes membership OR shape — typed
  `StructElem`/`StructTreeRoot`, or an `/S` name whose `/P` chain reaches the tree or a typed node — and the walk
  follows an indirect `/K` array and keeps walking below a non-name `/S`. The field cut also looks DOWN `/Kids`: a
  node above a field is a field whether or not `/AcroForm /Fields` lists it.
- **A direct value has no reference to test.** Inside an object a removed page reaches (by reference), every direct
  value is that page's too: an undrawn direct entry of a shared resources category, an unknown category, and a direct
  `UNDRAWN` key in a shared form are dropped, and a reached `/Resources` counts as shared though nothing in it touches.
  "Reached" is carried DOWN into an owner written inside a reached object — a shared form's direct `/Resources`, an
  inline Type3 in a shared dictionary (found by the 6C check after the round-7 commit, one level below the first fix).
- **The annotation's own `/P`, and what `/Annots` listed before Flatten.** An annotation whose `/P` is a page left out
  is cut unless a kept page lists it; `_assemblePdfDoc` records every page's `/Annots` before any in-place flatten and
  passes them as `annotsBefore`, so a note Flatten removed (with or without `/P`) is still its page's.
- **A field value only a removed box shows** (`/V`, `/DV` on a kept-chain field no kept widget inherits it from) is
  dropped from the copy; `/Metadata`, `/AF` and `/PtData` joined `UNDRAWN`.
- **Read what pdf.js reads, or refuse:** a `/Predictor` stream is unreadable (pdf-lib ignores it, so the old reading
  dropped what the page drew), a non-dictionary `/Resources` is empty (it threw), a `%` comment inside an inline
  dictionary is skipped (it refused); a stream that is two kept pages' single `/Contents` keeps what EITHER draws; two
  kept widgets sharing one appearance are both noted before any copy; a tiling pattern's own categories keep what the
  forms it draws from the parent read in its merged view.
- Disclosed, not fixed: other display-state carriers (`/AP /D`, `/RO`, a movie poster, a screen icon, a media clip's
  form, trap-network fonts) like `/MK`; an array `/Contents` member marked `/Subtype /Form` but drawn by no page; a
  link to a deleted page loses its visible appearance (the ruling's consequence, in PDF and raster paths alike).

**Round 8 (2026-10-08, the focused round, then "fix round 8, then ship"):** 14 code defects, three of them
regressions of round 7's own fixes, and 8 doc items; fixed by class, then M1 certified without another round. The rules:
- **A value that is not the dictionary the prune expects is refused or dropped, never copied whole.** Round 7 read a
  non-dictionary `/Resources` as empty (pdf.js does) — and the copy then carried an array `[R]` or a stream whose
  dictionary is `R` whole, with the removed page's forms: a refusal had become a leak (R8-S-9). Now a page's, a form's
  or a field's `/Resources`/`/DR` that is not a dictionary but `touches` what a removed page reaches refuses
  (`refuseIfNotADict`); `5` and `[1]` still export (R7-C-2). A pruned category that is not a dictionary is dropped like
  an unknown one (R8-S-11).
- **A DIRECT dictionary a removed page draws from is reached.** `reachableFromPages` returns the direct `/Resources`
  it starts from — the page's own and every `/Pages` ancestor's — and `isReached` counts them, so an inherited direct
  dictionary's undrawn direct entries are dropped like a shared one's (R8-S-1).
- **Read only when a read can decide.** `pruned` reads its owner the first time an entry is the removed page's: a
  reached dictionary holding only colour spaces refused a predicted page it never needed to read (R8-C-4, a round-7
  regression). Laziness is not leniency — the predictor refusal (R7-C-1) still reds when read.
- **Read what pdf.js reads:** a raw stream carrying `/F` or `/DP` — pdf.js reads them before `/Filter` and
  `/DecodeParms`, pdf-lib not at all — is unreadable (R8-C-1).
- **Every kept page is pruned before any page is copied**, so a pattern two kept pages draw carries both pages'
  records (R8-C-2). A pattern drawn by a form with its own resources or by an appearance is read during the copy and
  stays disclosed (`KNOWN_ISSUES.md`).
- **The class-1 cuts:** kept annotations and the kept field chain are exempt from the structure cut (R8-C-3, a round-7
  regression: a kept Link written directly in a structure `/K` was nulled out of its own page in both modes); a
  structure element written INLINE (the first element of an `/SD` or `/Dest`) is answered with the cut marker by an
  override of the copier's `copyPDFDict` — pdf-lib's `copy` reaches it through the property, like the reference hook —
  so `rewritePageRefs` removes it as it removes a referenced one (R8-S-4); `/RV` joins `/V` and `/DV` (R8-S-2); every
  `/Parent` ancestor of a field or widget in the file is a field-tree node (R8-S-3); a kept chain field's inline
  `/Kids` are dropped unless their `/P` is a kept page (R8-S-5); `leftOutAnnot` needs no `/Subtype` and counts a `/P`
  page outside the tree (R8-S-7/8).
- Stated, not fixed: a radio group's `/V` names the state chosen on a removed page (N-3); `/OCProperties` carries every
  layer name (N-1). The class-2 claim in `SECURITY.md` is now the drop list, not the headline (N-2).
The 6C check after the round-8 commit found one regression of round 8's own: the upward field walk ran first and
marked every `/Fields` root, so the walk down skipped their kids and an FT-less branch holding a value under a typed
sibling was copied (the round-7 class again). The ancestors are now a SEPARATE set, built LAZILY — only when a
dictionary carrying a field key (Tables 220/222: `/T`, `/TU`, `/TM`, `/Ff`, `/V`, `/DV`, `/RV`, `/DA`, `/DS`, `/Q`,
`/Opt`, `/TI`, `/I`, `/MaxLen`, `/AA`, `/DR`, `/Lock`, `/SV`) and no `/Subtype` is copied and is no field otherwise (`foreignField` runs last in the hook, so
the catalog's `/AA` never triggers it) —
because reading every object cost 350 ms and more on Publication 17 (71 413 objects, no fields), on every single-page
copy. The same check widened the `rasterOnly: true` guard to all of `src/` (the app's delegator to the signer can pass
it too) and renamed a control to what it tests.

Guards: `tests/export/copySourcePagesRound8.test.ts` (50 — 8 cut shapes ×3 modes, a nameless `/Parent`-only node named by a kept `/ResetForm`, the prune OFF included, since a
class-1 cut does not depend on it; 4 prune shapes ×2 modes; 4 refusals with 3 controls; 2 structure-`/K` keeps, a kept
unlisted note, an every-page-kept control; the lazy read, the two aliases, the pattern in both orders; and a source guard
that `rasterOnly: true` is passed by lossy Compress alone). Red first: 39 of the first 46 against the round-7 code, each for
its stated reason (the FT-less branch, ×3, red against the round-8 commit) — the `/DR` refusal was added after its fix and is proven by its sabotage instead. Sabotage, 17
mutants over the four SEC-1 files (293 cases), each landed, red on exactly its cases, restored with `cmp`: `/Subtype`
required again → the no-`/Subtype` note ×3; an orphan `/P` page not left out → the orphan note ×3; the structure cut
without the kept exemption → both structure-`/K` keeps; the inline structure element not intercepted → its 6; inline
kids kept → 3; `/RV` not dropped → 3; no upward field walk → 3; direct `/Resources` not reached → the 6 inherited
shapes; the page / form / `/DR` refusal skipped → 2 / 1 / 1; a non-dictionary category kept → 2; an eager read when
reached or shared → exactly the lazy-read case; `/F` and `/DP` not refused → 2, `/DP` alone → 1; each page copied as
soon as it is pruned → the pattern case in both orders, plus round 1's every-page-kept byte-identity case (the mutant's
extra copy writes an extra page object); Sanitize assembling raster-only → exactly the source guard. After 6C, 4 more:
the ancestors seeded into the walk down → exactly the FT-less branch ×3; the value gate never true → exactly the
`/Parent`-only node ×3; the app delegator passing `rasterOnly: true` → exactly the widened guard; and the walk order
swapped back (written before the sets were split) → exactly the FT-less branch ×3; `/Ff` dropped from the field keys
→ exactly the nameless-node case (the gate first read only `/T` `/V` `/DV` `/RV`, which left that node copied — 6C round 2).

**Fixture traps, found by sabotage:** a test asserting a link opens output page index **0** cannot fail — pdf.js
sends an orphan link there too; aim every link assertion at a page other than the first. A "page outside the tree"
built with `removePage` is not the reviewer's shape (it keeps `/Parent`) and passed against the unfixed code; the
raw page dictionary with no `/Parent` fails it. And a drop-the-dropped-link mutation stayed green until a reply
(`/IRT`) pointed at the link — a page's `/Annots` alone never shows the difference.

Guards: `tests/export/copySourcePagesRound8.test.ts` (see the round-8 paragraph),
`tests/export/copySourcePagesRound7.test.ts` (95 = 74 + 2 + 2 + 5 + 11 + 1 — round 7: 37 leak shapes ×2 modes with a
source control each, among them the structure shapes typed and untyped and one only the walk can find; two Flatten
orders; the `annotsBefore` option and Flatten & download through `_assemblePdfDoc`; five keep controls; eleven reading
cases (C-2 alone is four); and a source guard that only the raster-only assembly and the sign-rect box opt out of the
prune — recounted by R8-K-1, the earlier "36 … four … six" summed to 87),
`tests/export/copySourcePagesInventory.test.ts` (35 — round 6: nine leak shapes ×2 modes with a source control
each, the `/SD` keep, a structure destination copied when every page is kept (`/SD` and `/Dest`), an unshared `/PieceInfo`/`/Thumb` kept byte-identical, a form drawn by a pattern and by the page
in both orders, a form's and an image's `/OC` name, the widget `/DA` font indirect, inline and through a shared
appearance, a stream that is an array member AND a form or a single `/Contents` in both orders, and a deep unshared
chain kept byte-identical with its control), `tests/export/copySourcePages.test.ts` (117 — round 5 adds seven route shapes ×2 modes (three undrawn
wrappers, a shadowing pattern, an array-member `/Resources`, an owner in a stream dictionary, an inline widget's
`/DR`) and three cases (the unshared self-listing Type3 exports, and two controls the scan can see: a DRAWN wrapper and
a pattern without its own `/XObject` keep the removed page's form); round 4 adds six route shapes ×2 modes (an inline Type3 with an
indirect `/Resources`, one in an inline and one in an indirect ExtGState `/Font`, a shadowing content-stream
`/Fm1`, a widget's and a field's `/DR`) and five cases (the ExtGState Type3 keep, the content-stream merge keep, the
`/DR` keep for a widget and for a field whose `/DA` sits on its widget, and the sign-rect box); round 3 adds the inline Type3 shapes, the inherited-`/FT`
action field and the InDesign ActualText page to the route table, plus five cases: colour spaces kept, a 20 000-chain,
the catalog cut with every page kept, an inline widget's value kept, a self-drawing Type3 font refused; round 1: GoTo `/Dest`, `/A /GoTo`, shared field, chain, kept
links through real pdf.js, self-`/P`, stand-in resolved and unresolved, byte-identity ×3, two through
`_assemblePdfDoc`; round 2: shared and inherited resources, the refusal, every page kept byte-identical, a form drawn
through a form kept, the sibling-field `/V`, `/IRT` to a removed note, an orphan page dictionary, a non-link GoTo
kept, a link on two kept pages, an indirect `/Kids`, an extract range, a reply to a dropped link, and the entry-point
wiring — Download, its refusal, the raster-only assembly, Compress ×3 modes, single-page download and its toast;
round 2b: the safety lens's eleven probe shapes verbatim ×2 modes (the control plus ten leaks: form, appearance and
pattern owners, a shared sub-dictionary, ExtGState soft mask, Type3 font, inherited plus partial, and two action-named
fields), a kept page drawing through a shared Type3 font, ExtGState and soft-mask group, an unreadable form owner
refused, the catalog and page-tree cut, a page drawn on after load, a pattern's merged and a form's non-dictionary
resources, a loose field kept when nothing is left out, an indirect `/Type`/`/Subtype`, unshared resources left
byte-identical, and two extract-range shapes; plus the scan's own control and "no stand-in for an unreferenced
page"), `tests/utils/contentStreamEditor.test.ts` (6 stray-delimiter cases + 3 hex strings inside a dictionary) and
the SEC-1 block in `tests/browser/redaction-orphan-leak.browser.test.ts` (5: control, link to the redacted page opens
its image page, shared field, shared-resources control, shared resources under a real redaction). The signer's
`signErrorKey` maps the new error like the layers conflict and, like it, is not pinned by a test. Sabotage, each landed, red on exactly its cases, restored with `cmp`: excluded page
followed → the 4 link/chain/assembled cases; excluded annotations followed → exactly the field case; kept page
re-copied → the 4 kept-link and self-`/P` cases; stand-ins never resolved → exactly the browser link case; redacted
pages not passed as stand-ins → exactly the browser link case (link dropped instead of retargeted). Round 2: prune
off → 8 jsdom + exactly the browser shared case; no recursion into drawn forms → exactly the form-through-a-form
case; no refusal → the 3 refusal cases; sharing never detected → the same 8 as prune off; no field cut → exactly the
sibling case; orphan page dictionaries copied → exactly that case (`tsc` rejects the unused helper, vitest runs it);
step 1 on any subtype → exactly the button case; indirect `/Kids` unrecognised → exactly that case; dropped links
not cut → exactly the `/IRT` reply case (green until that case existed); `_assemblePdfDoc` unwired, or always raster-
only → the 2 Download cases; `downloadPage` unwired → its 2 cases; lossy Compress not raster-only → exactly its case;
the toast mapping removed → exactly the single-page refusal case. (Those round-2 figures were measured on the
first, page-only prune; the round-2b rewrite superseded "prune off" and "sharing never detected".) Round 2b, on the
final code: owner prune off → the 6 owner-shape cases + the unreadable-owner refusal; categories cut back to three →
exactly the 4 ExtGState/Type3 cases; `touches` never true → 28; `touches` always true → exactly the
unshared-byte-identical case; pattern not merged → exactly its case; a non-dictionary `/Resources` treated as own →
exactly its case; no catalog cut → the R2-3 case; no page-tree cut → the same case (`PAGESROOTSECRET`); field cut
ungated → exactly the R2-7 case; no action-named field cut → the 4 reset/hide cases; built streams unread → exactly
the R2-4 case; `get` for `/Type` or `/Subtype` → the R2-8 case each; no refusal → the 4 refusal cases; Type3 and
soft-mask recursion removed → the keep case each (both GREEN until that case checked what the glyph procedure and
the mask group draw); the tokenizer skipping instead of throwing → the 5 delimiter cases. Round 3: hex skip removed → 4 (2 of the 3
hex-in-dictionary cases — the one with a space before `>>` balances either way — and the InDesign route ×2); inline owners not pruned → 5; `/FT` not inherited → 2; colour spaces
pruned again → exactly the colour-space case; inline widgets ignored → exactly that case; the cycle guard removed →
GREEN, and explained: the recursion's RangeError is caught by `collect`'s tokenizer `try`, which already refuses, so
the guard is pinned by OUTCOME only (the self-drawing font refuses either way). Round 4, each landed, red on exactly
its cases, restored with `cmp`: the ExtGState `/Font` recursion off → exactly the R4-C-1 keep case; the merge
bypassed → the shadowing shape ×2 + the merge keep case; `/DR` not an owner → the 2 `/DR` shapes ×2 + both `/DR`
keep cases; the early exit restored → exactly the indirect-`/Resources` Type3 shape ×2; the hook's `pruneNested` off →
exactly the indirect-ExtGState shape ×2; the shadowing guard off → exactly the shadowing shape ×2; descendants' `/DA`
not read → exactly the field keep case; arrays not walked → both ExtGState shapes ×2. The `assembledPageBox` opt-out
reds its case when removed (the box call refuses). Round 5, each landed, red on exactly its cases, restored with
`cmp`: `touches` shallow again → the 3 wrapper shapes ×2; re-entry always refusing → exactly the unshared Type3
case; re-entry never refusing → exactly the round-3 self-drawing refusal; the page-node walk off → the inline-widget
shape ×2; array members unregistered → the array shape ×2; the pattern filter off → the shadowing-pattern shape ×2;
stream dictionaries not walked → the stream-dictionary shape ×2. Round 6, each landed, red on exactly its cases, restored
with `cmp`: ancestors' resources not reached → the ancestor shape ×2; the structure cut off → its 4 shapes + the `/SD`
keep; the field-tree membership off → the FT-less shape ×2; `UNDRAWN` emptied → its 8 shapes; unknown categories
kept → that shape ×2; the `/OC` name ignored → the 2 `/OC` cases; the pattern sharing `seen` → exactly the
pattern-first case; the appearance `/DA` not read → the 3 widget cases; an array member that is a form registered as
drawing nothing → both orders; an array member overwriting a single `/Contents` → both orders; `/SD` kept → exactly the
`/SD` keep case; the every-page-kept gate removed (the fix found at 6C) → exactly the two every-page-kept
cases, the measured red before the gate went in. Round 7, 21 mutants, each landed, red on exactly its cases, restored
with `cmp`: the predictor check off → the C-1 case; `Resources()` again for the kept page / the removed page → its 2
cases each; structure by membership only → 12 (no-root and orphan, typed and untyped); the indirect `/K` not followed →
GREEN at first, because the `/P` chain catches every element whose chain reaches the typed root — the walk-only shape
(untyped, `/P` broken, under an indirect `/K`) was added and reds exactly its 2; a non-name `/S` skipped → the untyped
`docSString` 2; no `/P` chain → the untyped no-root and orphan 4; `isField` not downward → `nodeNotInFields` 2; field
values kept → the 4 parent-`/V` cases + the `/DV` keep control; the `/P` rule off → 4; `annotsBefore` ignored → its 2;
direct entries not theirs → 7 at the round-7 commit, 11 once the 6C cases joined (R8-K-2 re-ran it); `isShared`
ignoring reach → exactly the only-direct case ×2 at the round-7 commit, GREEN since the 6C follow-up made `pruned`
decide reach itself — its one remaining use, the self-drawing inline owner, sees the same reach through the owner's
own reference back to the dictionary, so the term is kept as a statement, not pinned (R8-K-3); `UNDRAWN` back to four →
14; direct `UNDRAWN` off → the shared-form `/PieceInfo` 2; the pattern record unused → the C-5 case; last writer wins →
the C-4 order it breaks; no `/DA` pre-noting → both C-3 orders; cut widgets' `/DA` read → the `/DR` shape 2; comments not
skipped → the C-6 case; `annotsBefore` not wired → exactly the Flatten & download case; an opt-out added to Flatten &
download → exactly the source guard (for that literal spelling only; the second spelling,
`assemblePdfBytes({ rasterOnly: true })`, was green over 730 tests until the round-8 guard, R8-K-4). The 6C follow-up, 4 more: `inReached` ignored → the two shared-form shapes ×2;
the inline owner not threaded → the inline Type3 ×2; a reached `/Resources` not counted as shared → the direct-only
form ×2; the stream owner not threaded → the two shared-form shapes ×2.

### Links on the redaction raster — re-created, never copied (A4, 2026-09-25)

A redaction-bearing page is exported as ONE image, so every `/Link` on it used to vanish.
`rasterizePageWithRedactions` now re-creates the safe ones. Three decisions, each pinned:

- **Collect ONCE, after `buildPageOverlays`, from the temp page's `/Annots`.** By then the page holds
  both the source links that survived `stripRedactedAnnotations` and the overlay links `renderText`
  just added. The redaction test is RE-RUN on every link: an overlay text box stacked under a
  redaction still renders on this path and still carries its link, so trusting the strip would
  bring a covered link back.
- **Rebuild, never copy.** `collectSafeUriLinks` returns only a rect and a URL — `/S /URI` only,
  through `sanitizeLinkUrl` — and `addUriLinkAnnotation` makes a fresh dict. Copying the source dict
  would carry `/AA`, `/PA` or a `/Next` chain into an output that until now had none. `GoTo` links
  are skipped: their destination page does not exist in the image page. Unreadable → not re-added.
- **One frame.** `mapLinkRectToRaster` maps all four corners through the render viewport's own
  `convertToViewportPoint`, minus the SAME `clipX/clipY` the crop clip uses (hoisted out of the crop
  branch for exactly this), then clips to the image page. A second mapping is the frame bug this
  repo keeps finding.

Guards: `tests/export/rasterLinks.test.ts` (19) and `tests/browser/redaction-raster-links.browser.test.ts`
(10), which samples the rendered pixel under every re-added `/Rect` — each link sits on its own colour
on a non-square page, far from both centre lines. Sabotage, each landing where predicted: filter
dropped → 2 unit + 9 browser (every survivor case, since covered links come back); sanitiser skipped
→ 1 unit + 8 browser (the `javascript:` link comes back); clip offset omitted → exactly the 3 crop
cases; raw user coordinates instead of the viewport → exactly the 5 rotated cases; re-add removed →
9 browser. One run printed `Tests no tests` at load 20 and was re-run — harness noise, not a result.
One more, found by review: `/Subtype` and `/S` are read with `lookupMaybe(…, PDFName)`, not `get` — a
legal indirect name reads as `12 0 R` through `get` and the link was silently skipped (the case that
pins it was red before the change). The sanitizer had the same defect once; see § PDF sanitizer.

### A redaction filter that read pdf.js's item box backwards — twice (2026-09-04)

`isItemRedacted` extended a source run `+x` by `|item.width|` from `transform[4]`. pdf.js's TextItem
box is **`width` along the transform's FIRST column and `height` along its SECOND**
(`pdf.worker.mjs:36021-36030` in pdfjs-dist 6.5.438), so a run drawn with a rotated Tm was tested in a box DISJOINT from
its glyphs and was never dropped — through DOCX, Markdown, TXT, CSV and XLSX, at every page rotation
**including 0**, and orthogonal to the CropBox origin. One predicate feeds the heuristic flow, the
struct-tree flow and the table extractor, which is why one bug reached five exports.

**The first fix was wrong in the opposite direction, and that is the part worth remembering.** It
took `max(|width|, |height|)` as the advance, on a reading of those lines that had the branches
INVERTED: I read 35814-35819 (pdfjs-dist 6.2.108 line numbers — the same lines are 35906-35911 in 6.3.289 and 36023-36028 in 6.5.438)
without the `if (!font.vertical)` immediately above them. For horizontal
text pdf.js sets `width = 0` and `height = hypot(trm[2],trm[3])` — the glyph size — and then
accumulates the advance into `totalWidth`. **`height` is therefore the font size for horizontal text,
never 0**, measured: `{str:"1", width:6.672, height:12, transform:[12,0,0,12,100,300]}`. So `max()`
inflated every SHORT run to a full em and silently deleted text that was clear of the burn — the
over-drop direction this file grades as harmful ("innocent cells deleted").

**And the control could not see it.** The guard hardcoded `height: 0` for horizontal text, a shape
pdf.js never emits, so the case named "the byte-identity control" was vacuous by construction. Same
family as the flate-compressed sanitizer marker and the load-dependent ordering test caught the same
day: **a fixture that does not carry a MEASURED shape cannot certify a claim about that shape.**
The HORIZONTAL fixtures in `tests/utils/flowDocRedaction.test.ts` carry probe output; the rotated
and vertical ones use plausible advances, because the probe cannot produce a rotated Tm or a
vertical font from this repo's fonts. Two earlier versions of this sentence overclaimed — first
"every fixture", then "every fixture in the WS5/WS7 block" — and the file's own docstring says it
correctly, which is where to read it.

The footprint is now `width` along column one and `height` along column two, transformed — which
reduced EXACTLY to the old `[x0, x0+width] × [baseline, baseline+size]` for unrotated horizontal text
— **until the same round extended it downward by a quarter em to cover the DESCENDER**, because a
redaction covering only below the baseline had left the run extractable. So it is the old box plus
that band, NOT byte-identical, and this sentence said otherwise for one commit. Sabotage-verified both ways:
re-introducing `max()` fails only the short-run case; extending `+x` again fails only the two
sideways cases.

**Vertical-writing runs — CERTIFIED 2026-09-25 (limits walkthrough A1), and the reading was half right.**
pdf.js marks a vertical run `dir: 'ttb'` (`pdf.worker.mjs:32469`) and reports `width` = glyph size,
`height` = `Math.abs(totalHeight)` (`:36075`) — so the downward sign survives ONLY in `dir`. Measured
against rendered ink on two genuinely vertical fixtures (pdf.js's own `test/pdfs/vertical.pdf`, now
`tests/fixtures/vertical/`, and a synthetic `Identity-V` run): the ink is CENTRED across the origin and
runs DOWN by the advance; the horizontal footprint sat right of it and ABOVE it, wrong on both axes, so
it leaked AND dropped text a redaction above the column never touched. `verticalItemRedacted` tests
±0.6 em across and 0.1 em past each end — margin, not measurement: pdf.js places a default-metrics
glyph from −DW/2 rather than centring it on its own width (a narrow digit's ink measured −0.48…+0.05),
so "centred" is not a safe assumption for every font, and custom `/W2` metrics stay unmeasured. **Three
traps found on the way:** LibreOffice's vertical Japanese is NOT a vertical font (one horizontal glyph per
position, `dir: 'ltr'`), so a vertical fixture must be checked vertical to pdf.js before it counts; pdf.js's
`vertical.pdf` renders NO text without `cMapUrl`, which `src/` did not pass until row 32 (see § "pdf.js's
CMap files are served by the app"); and an item's `dir` survives `translateItemsToCropOrigin` only because it spreads the item.
Guards: `tests/browser/redaction-vertical.browser.test.ts` (14: ink containment both ways, flow and table
at every user rotation, `/Rotate 90`, a crop origin, the data-loss mirror, both real files). Sabotage:
branch disabled → 12 of 14; sign flipped along the column → 12; centring dropped → 11 — non-vacuity and
LibreOffice stay green every time. The 0.1 em end padding is NOT pinned by any measurement, by design.

### Clipping is not removing, for anything vector — WS4-C refuted (2026-09-04)

> **[Re-checked 2026-09-28]** the `pdfElementRenderer.ts` / `exportService.ts` line citations below have drifted again — cite by symbol (`drawArabicLine`, `drawStyledTextLine`, `dropElementsUnderRedactions`). Since A5 the line layout IS shared (`layoutTextLines`, `src/export/textLayout.ts`), which weakens the "second implementation" argument; the whole-drop conclusion stands.

The blank-page redaction filter drops a partly-covered element WHOLE. WS4-C asked whether it could
clip the element to its un-redacted region instead. **Refuted, and the reason is measured rather
than argued:** a PDF clip is an instruction to the RENDERER, not a deletion. Drawing the secret
inside a clip path that excludes it leaves the page visually blank at that point (patch darkness
47.7 unclipped → under 10 clipped) while `getTextContent` still returns the string in full.

**The tempting precedent is WS4-A, and the difference is the medium.** Ink IS clipped to the
redactions and it works stroke-exact — because the ink layer is rasterised to its own canvas, where
a `destination-out` fill genuinely deletes pixels. A blank page's text, shapes and images are drawn
as vector content. Same word, opposite mechanism; the next reader will reach for the ink fix here,
which is why the pin carries both halves in one test.

**The second avenue — omitting the covered glyphs at the MODEL level, so nothing is emitted rather
than merely hidden — is refused for a structural reason, not a lazy one.** To know which glyphs a
box covers you must reproduce `renderText`'s layout exactly: list-marker prefixing
(`pdfElementRenderer.ts:200`), three different drawing paths per line — `drawArabicLine` (:211,
which reorders glyphs bidirectionally), `drawStyledTextLine` (:239) and plain `drawText` — four
alignment modes including justify's distributed word spacing (:227-234), and the `effectiveLineWidth`
model under `charSpacing`/`horizontalScale` (:222). A leak filter whose safety depends on a SECOND
implementation of that agreeing with the first is this repo's most-repeated defect shape, and it
errs by under-dropping.

**And the filter is model-level on purpose:** `dropElementsUnderRedactions` feeds THREE channels —
XFDF (`exportService.ts:538`), the blank-page PDF assembly (:841) and the DOCX/MD/TXT flow (:1304).
Whole-drop satisfies "never emit covered content in any channel" once; a partial render would have
to re-establish it in each, and express partiality in the persisted element model. **What it tests a
TEXT element against is its drawn extent, not its box** — see § "Typed text overflows its box".
(Line numbers re-read 2026-09-26; they drift.)

Images are unaffected by any of this and stay blunt regardless — there is no way to remove part of
an embedded image without re-encoding it, which `SECURITY.md` already disclosed.

Guard: the WS4-C case in `tests/browser/hide-vs-remove.browser.test.ts`. It asserts BOTH halves, so
it cannot pass on a document where the text simply never drew — removing the clip fails the
visibility half at 47.7, which is also what proves the darkness probe is aimed at real ink.

### A rule the reader never sees deleted a paragraph — the Form `/BBox` clip (2026-09-04)

> **[Re-checked 2026-09-28]** the `flowDoc.ts` line citation below has drifted — search the file for the redaction-region filter rather than the line.

WS4-F, and the first of the six PoCs to land as a fidelity fix rather than a leak fix. pdf.js clips
a Form XObject to its `/BBox` — `pdf.mjs:11586-11597` (6.5.438) does `save()`, then `transform(...matrix)`,
then `ctx.clip(rect(bbox))` — so anything a form draws outside that box is invisible on screen and
in every rasterised export. `walkPageOps` had **zero `BBox` reads**, so it reported that invisible
content as page geometry.

**That is data loss, not a cosmetic drift, and the chain is short.** `_detectLatticeRegions` derives
a table region from the clustered CENTRES of the rules, and `reconstructPage` then REMOVES every
word whose origin falls inside that region from the paragraph flow (`flowDoc.ts:1636`). One vertical
rule nobody can see therefore widens the region across ordinary prose, and the paragraph vanishes
from DOCX / Markdown / TXT with no warning. Measured on shipping code with a form whose `/BBox` is
100×60 and whose content draws one extra rule 300pt out: `vRules` came back with **3** entries and
the reconstructed flow was the **empty string** — the paragraph gone in its entirety.

**pdf.js does NOT cull the out-of-clip path from the operator list, and that had to be measured
rather than assumed.** Clipping happens at paint time in the canvas backend; the worker's evaluator
emits `constructPath` for the phantom rect regardless. Had it culled, the whole fix would be
unnecessary and the guard vacuous — which is exactly the shape that produced this file's earlier
"a synthetic operator table can only confirm what you already believe" lesson. The pre-fix count of
3 is the non-vacuity evidence and is asserted in the guard.

**The clip is applied AFTER the form `/Matrix`, because the `/BBox` numbers are in FORM space.** The
backend issues its clip once the matrix is on the canvas CTM. Building it from the pre-matrix ctm
puts the clip at the form's placement offset instead of over the form — for a form at (150,500) the
clip lands at page x 0..100 and drops the form's own content. Read out of `pdf.mjs`, not inferred.

**Classification runs on the UNCLIPPED rect, and that ordering is the direction guard.** The thin /
line-like predicate is applied first, then the accepted rule is intersected with the clip, so the
clip may only shrink a rule or remove it and can never admit one. Classify the clipped sliver
instead and a 40×40 shading block whose form exposes a 40×2 strip becomes a phantom underline —
the direction that INVENTS rules, which is how prose gets eaten in the first place. This is the
mirror image of `rotatedElementFootprint`'s "may only grow" rule (WS4-B): for a LEAK filter the
footprint may only grow, for a PROSE-DELETING filter the geometry may only shrink.

**So the image channel is deliberately left UNCLIPPED** — it feeds `imagePlacementRedacted`, which
is a leak filter, where over-approximating a footprint is the safe direction. Clipping all four
channels would be symmetric and wrong. Sabotage S3 (clipping images too) fails exactly one case.

**C22 is preserved by construction, not by discipline:** the clip is derived from `ctm`, which
already carries the CropBox `base`, so under an origin it lands in the crop frame in lockstep with
the four channels it filters. A clip built from the raw args would be a mixed frame — the exact
failure C22 exists to make unexpressible — and the guard pins the crop-frame width (80, not 50).

**Two smaller things worth carrying forward.** A REVERSED `/BBox` (`x1 < x0`) is legal to the canvas
backend, which issues `rect(x0, y0, x1 - x0, y1 - y0)` with a negative extent; the clip is therefore
built from all four transformed corners, the same normalisation the negative-height `re` case needed
in `locateDecorationRects`. And **pdf.js's own `getTextContent` TRUNCATES a text item at the page
edge** — a 51-character fixture line at x=200 on a 400pt page came back as `"…restated after t"`
with width 201.75, which reads exactly like a flow-reconstruction bug and is not one. The fixture
line is short on purpose.

**The bound was NOT disclosed in `SECURITY.md`, contrary to the plan that scheduled the PoC** — a
`git grep` for `BBox` / `Form XObject` there returns nothing. It does not belong there either: this
is an export-fidelity bound, not a leak, so this section is its home. Same class of plan-vs-reality
drift WS4-B found for its own bound; check where a bound actually lives before writing "updated".

Guards: `tests/browser/form-bbox-clip.browser.test.ts` (3 — real pdf.js: the phantom rule dropped
with the pre-fix count of 3 pinned as non-vacuity, the prose kept, and a CONTROL that the real
table is still detected and its text still excluded from the flow, which fails if the clip
over-reaches) and `tests/export/opStreamWalker.test.ts` (+11 pure). **The fixture is SYNTHETIC** —
the mechanism is real and pinned, no real-world file exhibiting it was found, and the field
frequency is unmeasured. Sabotage-verified five ways, each landing where predicted: dropping the
intersection fails 8 leak cases (6 pure + 2 browser, MEASURED 2026-09-05 — this read "the 7 leak cases" from the day it was written and was never run); classifying after the clip fails exactly the sliver case;
clipping images too fails exactly the image case; computing the clip before the `/Matrix` fails
exactly the offset case; never popping at the form End fails exactly the End case. A SIXTH
mutation pins the control rather than the fix — making `clipRuleRect` drop every rule inside a form
(the over-reaching clip) fails the phantom-rule case and the real-table case while the prose case
stays GREEN, which is what makes "the prose survived" evidence of a correct clip rather than of no
clip at all.

**The clip is for GEOMETRY, and applying it to the colour channel was a regression [WS7 round 7].**
WS4-F also clipped the `colorMap`, reasoning that "a colour dropped costs a black run, never a missing
word". True, and still wrong: colour is matched to a word BY POSITION, and the words come from
`getTextContent`, which no `/BBox` clips — so the run exported anyway and silently came out BLACK.
That is precisely the partial normalisation the C22 lockstep comment above says must be
unexpressible, committed by the very change that quotes it. Reverted for colour; the clip earns its
place on rules and vRules, where a phantom line widens a table region and `reconstructPage` then
DELETES the prose inside it. **Clip what invents geometry; never clip an attribute of a word that
exports regardless.** The guard case now asserts the opposite of what it asserted when it landed.

**And that exposed a pre-existing bound nobody had written down:** a run drawn past its form's
`/BBox` is invisible on screen and in every raster export, yet exported verbatim into DOCX/MD/TXT and
the CSV/XLSX tables (0 red pixels rendered, control 565). **Fixed by A2 (2026-09-26)**, and the reason
it once read "cannot be fixed" is worth keeping: `getTextContent` recurses into a form with only its
`/Matrix` — no `/BBox`, no marker (`pdf.worker.mjs:36581-36608`) — so its items carry no form identity,
and matching them by POSITION (the colour-map way) is inexact. But pdf.js DOES emit a marker for every
marked-content sequence and flushes the current item at each one (`:36661-36693`). So
`src/export/formHiddenText.ts` copies the page into a throwaway document, wraps every reachable form's
stream in a unique `/PDFTurboFormN BMC … EMC`, and reads the copy's text content: every item arrives
bracketed by its exact form chain. The copy's operator list carries the same tags right after each
`paintFormXObjectBegin`, so the k-th occurrence pairs with that placement's clip (`walkPageOps`'
`markedClips`). An item leaves only when its footprint — advance along its direction, height plus a
quarter-em descender, as an AABB — is wholly outside that clip.

Three things make it safe, and each is a sabotage case. **Trigger first:** the walk that already runs
sets `formTextOutsideClip` when a show op's origin is outside its form's clip; only then is the copy
paid for. Measured on the 15-file corpus: 3 pages trigger (all in one paper), 5 items drop — exactly the
5 render-confirmed invisible labels — and the other 357 pages pay nothing. The same paper driven
through the real `_extractFlowDoc` and `_extractPageTableData` (throwaway probe, not committed): the label
appears 5 times in each with the finder stubbed to return nothing, and 0 times with it live, with the
page's other text present. Those pages are untagged, so the struct-tree path is wired but no real file
drives it. **Pairing by occurrence:** a
shared inner form placed once inside a narrow outer form (hidden) and once on the page (visible) must
keep exactly one copy; pairing every placement to the first occurrence over-drops the visible one.
**Fail-open everywhere:** a different item count, string or origin between the copy and the page, a tag
counted differently in the text and the operator list, an undecodable form, a vertical-writing run, a
thrown error — each keeps every item. Markers inside annotation appearances are not counted, because
`getTextContent` never reads annotations. `/Subtype` is read with `lookup`: `get` returns a PDFRef for an
indirect one, and that form's hidden text would silently stay. The copy is loaded through
`loadPdfDocument(…, 'source')`, a pinned site; the verdict is a cache hit because every source prewarms.
Cost on the triggered file: 9.6 s for the first page (parsing a 2.1 MB file with 2,565 forms), then
about 4 s a page, at load 28. Bounds: a run crossing the box edge is one item and exports whole (pdf.js
gives no per-glyph advances); a run that starts after a `TJ` gap or an unpositioned second show op may
not trip the trigger; and the editor's own text layer still exposes such text. Guards:
`tests/browser/form-hidden-text.browser.test.ts` (8) and `tests/export/formHiddenText.test.ts` (18).
Sabotage, each landing where predicted: trigger off → the 4 export cases + indirect + fail-open + the
walker case; first-occurrence pairing → 3 pure + the 4 export cases; clip ignored → the 4 export cases
+ indirect + the walker case, control green; straddlers dropped → 4 pure + 4 export; `get` for
`/Subtype` → exactly the indirect case; annotation markers counted → exactly that case; each of the
three parity checks and the descender removed → exactly its own pure case. The parity checks are pinned
only at the pure level: no real corpus page diverged, so nothing honest drives them end to end.

**UNCERTIFIED-BY-EXECUTION, named rather than omitted:** the clip reset inside an annotation's
appearance stream. Both clipped channels (rules and vRules) gate on `annotationDepth === 0`, so no assertion can
distinguish resetting the clip there from leaving the page's in place; it stays to keep the stack
paired with the ctm, and the code says so. Content-stream `W n` clips are still not modelled at all.

### A rotated redaction burned a rotated box while every filter tested the upright one (2026-09-02)

WS4-B, and it turned out to be a live leak rather than the bluntness bound the plan described. A
redaction element renders a rotation handle like any other, the editor shows it rotated
(`elementLayerRenderer` sets `transform: rotate()`) and the export burns it rotated (`renderRedaction`
passes `rotate: pdfRotVal`) — but every filter tested the element's **stored, upright** box. A rotated
rectangle protrudes from that box along its long axis, so content under the protruding parts was
painted over by an opaque burn and left **fully extractable** in the DOCX / MD / TXT / CSV / XLSX
exports. Measured on shipping code: `SECRETWORD` present in both the flow model and the table items.

**The plan scoped B as the rotated ELEMENT's footprint; the rotated REDACTION is the same geometry with
the bigger blast radius**, because it reaches the SOURCE-text channels rather than only the blank-page
overlay drop. Both are fixed by one predicate.

**UNION, not replacement — and this is the part that looks wrong until you check it.** The obvious
"true footprint" implementation is the AABB of the rotated corners. At 90° a 120×20 box becomes 20×120,
i.e. **narrower on x**, so substituting it would stop dropping things that are dropped today. For a leak
filter the tested footprint may only ever GROW, so `rotatedElementFootprint` returns the union of the
stored box and the rotated AABB. That also makes the change additive by construction: every existing
drop survives. Sabotage S1 (seeding the AABB without the upright corners) fails 4 pure cases.

**A one-seam normalisation is only structural if callers pass the object through.** The fix went into
`redactionRectToContent`, which all five conversion sites reach — and the table path STILL leaked,
because four sites rebuilt a stripped `{x, y, width, height}` literal and dropped `rotation` on the
floor before the call. Hand-copying exactly the fields you need today is how a future field silently
fails to propagate; those sites now pass `el`.

**And the A fix, landed 40 minutes earlier, shipped the same bug.** `renderInkForExport` mapped the
stored rect, so under a rotated redaction the ink clip covered only the upright box and handwriting
under the protruding parts rode over the burn — the exact leak B closes, on the one path B's own
rect-building sites do not reach. **When a fix introduces a new consumer of a shape, that consumer
joins the class the next fix has to sweep.**

**The struct-tree (tagged-PDF) path was checked and is NOT a second leak.** `reconstructPage` hands
`structTreeToFlow` the already-mapped `contentRedactions`, not the raw display rects, so the ~15% of
files that are tagged inherit this fix — and inherited the C22 and rotation fixes before it — without a
second call site to keep in step. Worth stating because it is exactly where a sibling path would hide.

**One site is UNCERTIFIED-BY-EXECUTION and is named rather than omitted:** the OCR burn
(`ocrHandler.ts`) takes the footprint now, but no test drives it — sabotage S4 re-stripped `rotation`
there and the suite stayed green. Pinning it needs the OCR engine. The rasterizer/annotation-strip site
was in the same position and IS now pinned, by a case whose redaction is a tall thin bar that misses the
annotation upright and crosses it rotated.

Also worth knowing: this bound was listed in the plan as one of six "currently DISCLOSED in
`SECURITY.md`" and **was not in `SECURITY.md` at all** — only in the § "hide-vs-remove" bounds paragraph
here. It is disclosed there now, as closed.

Guards: `tests/browser/redaction-rotated-footprint.browser.test.ts` (8 — flow, table, blank-page drop
for both a rotated redaction and a rotated element, the rasterizer/annotation-strip path, plus an
unrotated regression control asserting the secret is still exported when nothing is rotated, which is
what makes the others rotation findings rather than filter-strength ones) and
`tests/utils/rotatedFootprint.test.ts` (8 pure, including "never shrinks on either axis" swept every 15°
and the negative-extent normalisation). Sabotage-verified five ways: replacement instead of union → 4;
rotation ignored → 4 browser + 3 pure; the CSV site re-stripping → exactly the table case; the
rasterizer site re-stripping → exactly that case; the ink clip back to the stored box → exactly the
rotated-ink case.

### Ink was stamped OVER the burn, and the fixture that "proved" the clip could not see a rotation (2026-09-02)

WS4-A, the first of the six disclosed bounds. `buildPageOverlays` draws the redaction burn inside its
element loop and stamps the ink layer **after** it, so a freehand stroke crossing a redaction was
composited on top of the opaque box and baked into the exported pixels — **visibly readable**, the same
grade as the 2026-08-29 annotation leak rather than the merely-extractable grade of the 2026-08-05 round.
Measured before touching anything: alpha 255 at the covered point.

**The clip is stroke-exact, and that came free from where the fix was placed.** Ink is rasterised to its
own canvas before being stamped, so a `destination-out` fill of the redaction rects removes exactly the
covered pixels and leaves the rest of the same stroke. The plan's floor was "drop (or clip) strokes whose
bbox intersects" — dropping whole strokes at the CALL SITE would have been the obvious reading and is
strictly worse. **Where you put a filter decides how blunt it has to be.**

**The lockstep is structural, again.** Strokes and clip rects both go through one local `toCanvas`, so the
clip cannot end up in a different frame from the ink it clips. Sabotage S4 (rects bypass `toCanvas`) fails
6 cases at 90/180/270 and passes at rotation 0, where the two mappings coincide by construction.

**And S4 is why the fixture is non-square AND off-centre.** The first version used a 200×200 page with the
redaction centred on it, and S4 left **every case green** — under central symmetry the right and wrong
AABBs are the same rect, so the fixture could not detect a rotation error at all. Only the end-to-end
cases, whose geometry is asymmetric, went red. This is CLAUDE.md's own "a square fixture cannot detect a
dimension swap" one step further in: **a CENTRED fixture cannot detect a rotation.** Both properties are
now load-bearing and commented as such.

**The end-to-end half is not optional.** Every helper case still passes if `buildPageOverlays` never passes
the redactions in — the exact shape that left the sign-rect prefill uncertified until 2026-09-02. Sabotage
S1 reverts only the call site and fails exactly the 4 e2e cases and nothing else.

`renderInkForExport`'s new `redactions` parameter is OPTIONAL, so the ~85% of pages with no redaction bake a
**byte-identical** PNG — pinned as a string compare, not asserted in prose. A redaction that covers every
stroke makes the function return `null` and stamp no image at all; that early-out predates this change.

Guard: `tests/browser/redaction-ink-clip.browser.test.ts` — **17, measured as 12 + 5**: twelve in the
clip block (4 rotations x erased/over-reach-control, plus byte-identity, non-vacuity, a far-away
redaction and one more) and five end-to-end through `renderThumbnailWithOverlays`. The breakdown read
"4 rotations x …, 4 standalone, and 5 end-to-end CASES, …, plus 4 end-to-end", which listed both
groups twice and summed past 17 — the same over-counting this file already had to correct for the
env-update suite's per-section tallies. Read the split off the runner
(`--reporter=verbose`, group by describe), never off the prose.
It shares `_redactedAnnotationFixture.ts` with the two annotation-strip files, which gained an optional
`strokes` field; a copied fixture is how a frame fix lands on one caller and not the other. Sabotage-verified
four ways — **RE-MEASURED 2026-09-04 against shipping code, because `347fa63` added a 5th
end-to-end case and neither figure had been updated**: call site reverted → 5 of 17; clip disabled
→ 11 of 17; clip the whole canvas → 13 (including all four
over-reach controls, because an all-transparent canvas makes the helper return `null`); wrong frame → 6.

### The `redaction-orphan-leak` flake did NOT reproduce in 9 file runs — and the obvious cause is refuted (2026-09-02)

`tests/browser/redaction-orphan-leak.browser.test.ts` was recorded as flaky after **one** observed
red (1 failed / 2 passed, 2026-08-29, inside a full-suite run; it passed on an immediate re-run and
in that same day's full run). No failure output was ever captured, so this round set out to
reproduce it before touching anything. **It did not reproduce: 9 runs of the FILE, 0 failures** — 6
isolated (load ~16 on 8 cores) and 3 in-suite (full browser runs at load 16.7–19.6), i.e. 27
`it`-block executions.

**Count the FILE runs, not the `it` blocks — and treat 3 as thin.** The original observation was
"1 failed / 2 passed", which is one file run, so file runs are the comparable unit; quoting 27
inflates the sample fourfold in exactly the way this repo already had to correct for the
env-update suite's `✓` marks. Only 3 samples exist under the condition the flake was actually seen
in, and **3 clean full-suite runs are what you would expect 73% of the time even at a 1-in-10 rate**.
So this is "not reproduced", never "fixed" — and nothing here licenses deleting the flake note.

**The timeout hypothesis is REFUTED, not merely unconfirmed, and the measurement inverts the
intuition.** The natural theory is "slow under full-suite contention, exceeds `testTimeout`". In
fact the test is **FASTER in the suite than alone** — 2689 / 3014 / 3653 ms in-suite versus
4124–13221 ms isolated — because by the time the file runs, pdf.js's worker is already warm. The
budget is 30s and the slowest test anywhere in the browser suite is 10076 ms. So contention makes
this file *cheaper*, and a timeout bump would have been a bandaid aimed at the wrong mechanism.

**Where the time actually goes** (probe, one run): `getDocument` worker spin-up **1797 ms**,
`assemblePdfBytes` 356 ms, verify `getTextContent` 194 ms, the byte scan **24 ms**, the
`includes` + `toUpperCase` 13 ms. So the dominant cost is not the test's subject at all, and the
component CLAUDE.md's § "A flaky gate" rule trains you to suspect — scanning bytes for a string —
is 1% of the runtime, decodes 1.44 MB, and looks for a **42-character** token. A coincidental match
is not a quantitatively plausible mechanism here; that rule's warning is about SHORT sequences.

**Still open, and deliberately unpatched:** Chromium canvas/resource exhaustion surfacing as a
transient export failure, or a browser crash. Both are consistent with a single red inside a long
run and neither is proven. **One data point arrived unbidden during this round's own deploy gate**:
`npm run test:browser` failed at load ~16 with `Failed to connect to the browser session … within
the timeout`, reporting `Test Files (84) / Tests no tests / Errors 1` and exit 1 after 60s; the
identical command passed at load ~6 minutes later. That is not this flake's shape — it kills the
whole run rather than one test — but it establishes that **the browser harness has load-dependent
failure modes that surface as a red with no product defect behind them**, which is the family the
single 2026-08-29 observation most likely belongs to. Re-run before believing a lone browser red,
and record the load. **No retry, no timeout bump, no `2>/dev/null`** — under the anti-bandaid
gate, a fix for a failure mode with no captured evidence is itself the defect.

**What DID change is diagnosability, so the next occurrence is legible.** The ctx's error hooks
threw away everything but the i18n key. Two corrections, applied at all three sites across both
files that use the pattern rather than only the flaky one:

- `IErrorReporter` is `warn(msgKey, params?)` but `error(msgKey, err?, params?)` — the second
  argument means *different things*. The first version of this fix typed `warn`'s as a cause, which
  would have stringified a params object as though it were an exception. **Check the interface
  before writing a handler for it**; `hide-vs-remove` already had `warn` right and `error` wrong.
- `error` now carries the cause (`err.stack ?? err.message`) instead of dropping it.

**UNCERTIFIED-BY-EXECUTION, and worth stating plainly: no current fixture in that file can reach
either hook.** Sabotaging `renderElementToPdfLib` to throw on a text element left the suite green —
the only text element there is dropped under the redaction before rendering, and a redaction render
failure fails CLOSED and rethrows raw (correctly: a swallowed redaction render would ship an
un-redacted page). So this is a defensive diagnostic that has never fired, said out loud rather
than sold as a proven improvement.

### A source annotation under a redaction was painted OVER the burn (2026-08-29)

The burn is written into the page CONTENT STREAM; pdf.js paints annotation appearance streams
**after** it. So a FreeText note, a stamp or an un-flattened form widget sitting over a redaction was
repainted on top of the opaque burn and baked into the exported pixels — **visibly**, which is a worse
grade than every leak found in the 2026-08-05 round, where content was merely extractable. Measured:
the covered annotation's centre sampled `(255,0,0)` through the burn, with a burn-only control sampling
black in the same image.

**This refuted a claim in this very file** — #62b's "the redaction-rasterize path + PNG export already
cover that nuclear case". That sentence had never been driven; it was reasoning about a path nobody had
run. The lesson is the one the 2026-08-05 entry already recorded and this round proves again: **a
documented ceiling is a hypothesis until a test drives it.** Prefer deleting such a claim over
softening it.

Fixed at the shared collaborator: `stripRedactedAnnotations` (exportPipeline) drops any annotation whose
`/Rect` meets a redaction, called from `rasterizePageWithRedactions` AND from `_applyOverlaysToPage` —
the latter because `downloadPageAsImage` and `renderThumbnailWithOverlays` both rasterize what it
produces and carried the identical leak. A per-site fix would have left the next rasterizing caller on
the same cliff. `annotationRectRedacted` is pure and exported, normalises reversed `/Rect` corners (the
spec does not require lower-left-first, and a reversed pair fails OPEN), and fails CLOSED on an
unreadable rect.

**The guard's CONTROL is the load-bearing half.** `annotationMode: DISABLE` would satisfy the leak
assertion while silently deleting every annotation on a redacted page, so the guard asserts that an
annotation clear of every redaction still renders green. **A leak guard needs a case that fails when the
fix over-reaches, not only one that fails when it under-reaches.**

**AND THE FIX ITSELF SHIPPED THE SAME BUG — caught by the review panel, not by the suite.**
`buildPageOverlays` MUTATES the page it is handed: `page.setRotation(totalRot)` and
`page.setCropBox(effBox)`. The strip was placed AFTER that call in `_applyOverlaysToPage`, so it
read a DOUBLED rotation (`srcRot + 2·userRot`) and the NARROWED crop box, while the redaction
elements are still in source-box display coords. On any rotated or cropped page the covered
annotation therefore survived — on exactly the two callers the strip was added for
(`downloadPageAsImage`, `renderThumbnailWithOverlays`), since every other caller routes a
redaction-bearing page to the rasterizer instead. The rasterizer escaped it only by accident of
capturing `srcRot` early and passing `skipCropBox`. **Both call sites now take the frame from
pristine state, before `buildPageOverlays` runs.**

Three things to carry forward. **A collaborator that mutates its argument turns "read it again"
into a different value** — check for `set*` calls before reading page state around one. **The
guards were written at rotation 0 with no crop**, which is the same "a rotation bug shipped inside
a rotation fix" shape recorded for the 2026-08-05 round, two entries down; a fix for a frame bug
must be pinned at every frame. And **the element coords are DISPLAY space**, so a guard that holds
a redaction rect fixed while rotating the page is measuring nothing — the burn genuinely moves off
the target, and the test asserts a leak that is not one. `redaction-annotation-frames` derives the
rect per rotation via `contentRectToDisplay` for that reason.

Guards: `tests/browser/redaction-annotation-frames.browser.test.ts` (6 — every rotation and a
crop, driving `renderThumbnailWithOverlays` end-to-end; asserts NO red pixel survives anywhere
rather than sampling a computed point, so no coordinate arithmetic of the test's own can mask the
leak), **`tests/browser/redaction-annotation-image-export.browser.test.ts` (6, added 2026-09-02 —
the SAME six cases driving the other rasterizing caller, `downloadPageAsImage`)**,
`tests/browser/redaction-annotation-burn.browser.test.ts` (8, real pdf.js pixels — 3 at rotation 0
plus 5 covering all four rotations and a crop) and
`tests/export/redactedAnnotations.test.ts` (17). Sabotage-verified three ways: removing the strip fails
every leak case and no control (6 of 8 in the burn file), a forward loop fails the
adjacent-annotations case and the wrong-typed-entry case (`PDFArray.remove` shifts later indices
down, and the catch re-uses the same removal), and dropping the CropBox origin fails exactly the
origin case. Restoring the PRE-FIX ORDERING (reading rotation and crop box AFTER
`buildPageOverlays` mutates them) fails **5 of 6 in EACH** browser file — every case except the
rotation-0-no-crop regression control, which the pre-fix code got right — with the covered
annotation repainted whole (24000 red pixels at scale 2) rather than partially [measured
2026-09-02]. **Those counts are the measured ones** — an earlier version of this sentence said
"exactly the leak case" and "exactly the adjacent-annotations case", which stopped being true the
moment cases were added to the same files without re-running the sabotage.

The two browser files share `tests/browser/_redactedAnnotationFixture.ts` deliberately. A copied
fixture is how a frame fix gets pinned on one caller and not the other — which is precisely the
defect these guards exist to catch, transposed from the source onto the test surface. Until
2026-09-02 the image export was covered only by `tests/export/imageExportOptions.test.ts`, which
stubs pdf.js at the module seam: it drives `downloadPageAsImage` six times and still went green
against the reverted fix, because what it pins is the option → viewport/format/save-name wiring,
not the pixels. **A test that drives the right entry point can still be blind to the whole
mechanism underneath it.**

### `walkPageOps` ignored Form XObject boundaries, and the fixture that "proved" the fix was vacuous (2026-08-29)

A form XObject is an implicit `q`/`cm`: pdf.js's canvas backend saves the state and applies the form's
`/Matrix` on `paintFormXObjectBegin`, restoring at `End`. The walker handled neither, so an image inside
a form reported the form-LOCAL ctm — `imagePlacementRedacted` placed its footprint wrongly and a redacted
picture exported into DOCX/MD/TXT intact — and the form's inner `cm` **leaked out and compounded
MULTIPLICATIVELY**: a page-level `[100,0,0,50,20,20]` placement after a form containing
`100 0 0 50 0 0 cm` was reported as `[10000,0,0,2500,2000,1000]`.

**Two traps, and both are about fixtures rather than about forms.**

First, the throwaway probe that started this thread asserted, from a HAND-BUILT OPS table, that pdf.js
reports the form-local ctm *and* re-emits the form matrix as a `transform`. It was wrong about real
pdf.js. Dumping the actual operator list settled it in one look:

```
paintFormXObjectBegin[[1,0,0,1,150,500],[0,0,200,200]]   ← the /Matrix is THIS op's first arg
transform[...]                                            ← only the form's INTERNAL cm arrives so
paintImageXObject[...]
paintFormXObjectEnd[]
```

**A synthetic operator table can only confirm what you already believe.** When the question is what a
library emits, dump it.

Second, the first version of the browser guard placed the form with a page-level
`q 1 0 0 1 150 500 cm /Fm0 Do Q` and gave it no `/Matrix` — and **PASSED against the unfixed walker**,
because the placement rode an ordinary `transform` that already worked. A Form XObject fixture MUST
carry its own `/Matrix` or it tests nothing about `Begin`.

Blast radius, stated because nothing pinned the old values: rules and text origins inside forms also move
from form-local to page space. That is the desired direction — a coloured run or an underline inside a
form previously keyed at a position `getTextContent` never reports, so it silently failed to match.

**The same class had a THIRD member, found by the panel: `beginAnnotation`.** An annotation's
appearance stream is placed by ops the page content stream never shows — pdf.js does `save()` then
composes `transform` and `matrix` (its args[2] and args[3]) and restores at `endAnnotation`. Without
them an image painted by a Stamp or FreeText appearance reported its ctm at the PAGE ORIGIN, so
`imagePlacementRedacted` **missed** a redaction over a stamped image *and* **falsely dropped** one
whenever a redaction happened to sit at (0,0) — a filter erring in both directions at once. Note the
annotation strip above does NOT cover this: `_extractFlowDoc` walks the ORIGINAL source page, not the
stripped export copy. `beginAnnotation` RESETS the ctm rather than composing onto it, which is why
the matching `endAnnotation` pop is unobservable in current pdf.js output and is kept as defensive,
**explicitly unpinned** — sabotaging it leaves the suite green, and the code says so.

**Checked and deliberately NOT changed:** `paintInlineImageXObject` and `paintImageMaskXObject` are not
recorded by the walker. That is not a leak — images reach the DOCX export only via named
`paintImageXObject` placements resolved through `page.objs`/`commonObjs`, so an inline image or stencil
mask never enters that export at all. Recorded so nobody adds the recording without the filtering, which
is the one change that WOULD open a leak here.

Guard: `tests/browser/redaction-form-xobject.browser.test.ts` (10, real pdf.js). Sabotage-verified in both
halves independently: removing the `End` pop fails exactly the two leak-out cases; removing the `Begin`
composition fails exactly the placement and redaction cases.

### The redaction filter compared two coordinate frames — a non-zero CropBox origin defeated it, and images were never filtered at all (2026-08-28)

> **[Re-checked 2026-09-28]** the call-site count below is stale — re-count as this section itself says; do not quote it.

Three live leaks, each reproduced against shipping code with a passing control before any fix.

**1. The CropBox origin.** pdf.js reports text items in **absolute** PDF user space
(`item.transform[4]/[5]`); a redaction element's rect is relative to the **rendered** page box, i.e.
the CropBox. They differ by exactly `(viewBox[0], viewBox[1])`, which is `(0,0)` on almost every
page — so the two frames coincide, every fixture agrees, and the mismatch is invisible. Measured on
`/CropBox [50 50 350 350]` with the secret at absolute `100,300`: the flow model returned the
secret's paragraph verbatim and `_extractPageTableData` returned `SECRETWORD|PUBLICWORD`.

**The inventory is the lesson.** The repo already knew about this: `pdfElementRenderer`
(`cropOriginX/Y`) and the OCR burn (`unrot.viewBox[0]/[1]`) both add the origin, and the OCR one
even carries a comment naming the renderer as its precedent. **Both paths that BAKE pixels handled
it; both paths that EXTRACT text did not.** A concern known and solved in half the places it applies
is the repo's recurring shape — same as the `/Rotate` leak, same as the three-of-four `hookTimeout`.
`grep -rn "cropOrigin\|viewBox\[0\]" src/` is the one-line check.

**Fixed at the origin, not per call site:** `redactionRectToPageSpace` (geometry.ts) maps a display
rect into the items' frame, handling rotation and origin together; `isItemRedacted`'s third argument
is now `pageTopY` (`= viewBox[3]`), not `pageHeight` — those two numbers are equal only when the
origin is zero, which is why passing the height was right until it wasn't. `reconstructPage` takes an
optional trailing `viewBox`, defaulting to `[0,0,pageWidth,pageHeight]` so every existing caller and
every existing call site is byte-identical. Precise counts, since a wrong one here would be exactly
the kind of claim this file exists to prevent — and the correction below was itself wrong on its
first attempt, which is the joke this paragraph keeps making: **58 call sites in all, of which one is
production (`exportService.ts`) and 57 are tests** (plus the definition itself, which `git grep`
counts and this sentence does not). It read "58 … one … and 56", which does not add up. RE-COUNT with
`git grep -h 'reconstructPage(' -- src/ tests/` rather than citing any of these numbers. The
production site is `exportService.ts`, the only one that passes the viewBox argument.

**A useful side effect, verified rather than assumed: the redaction filter is now structurally
independent of `getViewport`'s `rotation: 0`.** `viewBox` is rotation-invariant (only `width`/
`height` swap), so the filter no longer reads either. Mutating `{scale:1,rotation:0}` → `{scale:1}`
leaves the new guard 27/27 green. Note the honest negative that goes with it: **that mutation did not
produce a leak on the PRE-fix code either** — at 90° the wrong un-rotation dims and the wrong flip
base cancel for this geometry (14 failed either way, square or non-square crop). So do not record it
as "the rotation guard was vacuous and is now closed"; record it as "that argument is no longer
load-bearing for redaction" (it still is for layout dims — margins, column detection).

**2. Source IMAGES under a redaction were never filtered.** Four text channels were filtered and the
image channel was not, so a redaction over a picture removed the words on top and embedded the
picture whole. On a scan the whole page is one image XObject — the canonical redaction case, exactly
inverted. `imagePlacementRedacted` (exportService) now tests the placement, computing the footprint
from **all four corners of the unit square under the CTM**, not `|a|`/`|d|`: for a rotated placement
the `|a|/|d|` box is too SMALL, and under-dropping is the one direction a leak filter must never err
in. Drop-whole is deliberate and disclosed in `SECURITY.md` — one redaction now removes a scan from
these exports; burning the box into the bitmap (as the OCR path already does) is the follow-up.

**3. A square fixture cannot detect a dimension swap.** The first version of the guard used a 300×300
crop box. Sabotage found it: the rotation mutation changed nothing. Made it 300×240. The origin was
already asymmetric `(30,70)` for the same reason on the other axis — **apply that rule to BOTH axes,
and to the page box as well as the origin.**

Guards: `tests/browser/redaction-crop-origin.browser.test.ts` (27 — origin × 6 rotations × flow and
table, plus the image channel, plus a contract pin asserting pdf.js still reports absolute
coordinates so a future upgrade says so in one line) and `tests/utils/redactionPageSpace.test.ts` (12
pure, including an identity check against the mapping it replaced at every rotation). Sabotage-
verified: dropping the `viewBox` argument fails exactly the 6 flow rows, reverting the table path
exactly the 6 table rows, removing the image guard exactly the 2 image rows.

### The hide-vs-remove audit — every surface graded, and two more traps found (2026-08-05)

> **[Re-checked 2026-09-28]** two `contentStreamEditor.ts` line citations below have drifted — cite the font gates by symbol (`isType3Font`); the "fourth leak … DISCLOSED rather than fixed" paragraph is marked superseded in place.

Crop's disclosure gap begged the obvious question: **what else claims, or merely implies, removal?** So
every surface a user could believe deletes content was graded — building a file, performing the operation,
and trying to recover the content with pdf.js. `tests/browser/hide-vs-remove.browser.test.ts` (7 tests)
pins six of them; **two of those drive the real export bake** (shape, redaction) and the rest exercise the
underlying operation directly, so they pin the MECHANISM, not that every export path invokes it. The
remaining rows come from code reading. The grades are a user-facing table in `SECURITY.md` § *"Hiding is
not removing"* (which absorbed and kept the crop § rather than replacing it). **Say which is which** —
the first draft of that table claimed every row was test-pinned, and a reviewer refuted it.

**Verdict: six surfaces genuinely REMOVE** — redaction (rasterises), page delete (never copied — and, since SEC-1
on 2026-10-08, not carried back by a kept page's reference through any shape the SEC-1 entry pins — a carrier
reached some other way is not ruled out; until then it was, see that entry),
extract-page-range (same mechanism), compress→**flatten-to-images** (rasterises; the *lossless* setting
does not), export-page-as-image (rasterises), and **true-edit delete**, which is the only one that removes
surgically: it blanks the show op, so the string leaves the content stream while *the rest of the page
stays real text*. Worth knowing precisely because someone who has internalised "removal means
rasterisation" will expect the neighbouring text to die with it, and it does not.

**Two NEW traps, both undisclosed until now, neither a code defect:**
1. **A filled shape over text hides nothing at all.** Not "recoverable with effort" like crop — the text
   is plainly extractable, untouched. This is the single most famous PDF mistake in the world and the
   product ships a black-rectangle tool in the same toolbar row as redaction, rendering an identical
   result on screen. Nothing claimed otherwise, and that was exactly the crop failure mode: the *absence*
   of a qualifier next to qualified neighbours reads as an equal promise.
2. **Form flatten makes a value MORE exposed, not less.** "Flatten" sounds concealing; it converts an
   editable field into permanent selectable page text. Correct behaviour, opposite connotation.

**Method note worth reusing: pin the traps as tests, not just as prose.** Two of the six assertions
encode behaviour that is *correct* — `expect(text).toContain(SECRET)` after drawing a black box over it.
An assertion that a defect-shaped thing is intended is the only artifact that stops a future reader
"fixing" it, or quietly describing shapes as hiding content. Each carries a comment saying so.

Also confirmed by measurement rather than assumption: sanitize touches metadata only (page content
survives, and it does not claim otherwise), and redaction takes the WHOLE page's text with it — the
documented cost of "text unextractable", and the reason it is not the default.

**The audit's own first draft was the best illustration of its thesis — a reviewer refuted THREE of its
pins, and the redaction one was serious.** All are fixed; the lessons are the point:

1. **A pin made only of NEGATIVE assertions cannot detect the leak it exists to catch.** The redaction
   test asserted `not.toContain(SECRET)` and `not.toContain(PUBLIC)` — but rasterisation alone satisfies
   both, so it could not distinguish *"the burn destroyed the secret"* from *"the page became an image"*.
   Demonstrated, not argued: with the burn moved off-target (the `#QA-2026-06-23` misplaced-burn shape a
   crop offset really produced here) **the assertions still passed** while the secret's glyphs stayed
   inked — i.e. plainly readable. Now gated on `patchDarkness(...) > 200`, sampling a 6×6 patch at the
   cover's centre; that reads **9.3** (near-white) on the off-target simulation and passes on a correct
   burn. **Any redaction guard needs positive evidence the burn landed.** To re-measure, move the
   `RedactionElement`'s `y` off the secret and re-run — the simulation is deliberately not committed, so
   the figure above is the only record; treat it as a one-off measurement, not a ceiling to cite.
2. **"Each row is pinned by a test" was false for 3 of 9 rows** (compress→flatten, crop, highlight). An
   overstated *provenance* claim in a security document is the same defect the audit exists to fix, so
   rows now carry an explicit `[pinned]` marker and the rest say they were established by code reading.
3. **The `/Names` assertion was both vacuous AND wrong.** The fixture never carried `/Names`, so
   `expect(...).toBeUndefined()` held before `sanitizePdf` ran. Adding it to the fixture revealed the
   assertion was also semantically wrong: the sanitizer **keeps** the `/Names` dict on purpose (so
   `/Dests` survives) and deletes only its `/JavaScript` and `/EmbeddedFiles` sub-trees.

Two factual corrections to the prose fell out of the same review: **crop is destructive in at least
three paths, not one** (a redaction-bearing page, compress→flatten-to-images, and export-page-as-image —
pdf.js's viewport *is* the CropBox, so any rasterising export discards the cropped region), and
**export-page-as-image** was missing from a table that claimed to list every surface.

**THREE locale strings contradicted the new table; all are fixed in all three locales — and the one I
missed first was the one that matters most.** `toolbar.cropTitle` still said *"drag to keep only that
area"*, the original finding's exact wording, fixed in the docs but not in the UI. I then wrote that this
tooltip was "the highest-traffic surface of all" and a reviewer refuted it: **`toast.modeHint.crop` is
*pushed* at the user** by `toolModeService`'s `MODE_HINT_KEYS` the instant crop mode is entered, and it
still said *"drag to mark the area to keep"* — a toast you cannot avoid reading beats a tooltip you must
hover for. **When auditing a user-facing claim, grep the locale files for the CLAIM, not for the one key
you already know about.** Third: `toast.redactionPlaced` said content is *"hidden"* on export, which
under the new taxonomy means *recoverable* — the wrong word for the tool that genuinely removes.

The three Arabic edits are single-verb substitutions (`للإبقاء على` → `لإظهار`, `الإبقاء عليها` →
`إظهارها`, `يُخفى` → `يُزال`). **They are the FIRST changes to Arabic values since the 2026-07-30 native
sign-off**, so § i18n's "no Arabic value was changed" no longer holds unqualified. **The pending set is
CLOSED as of 2026-09-13 by developer ruling** ("consider the arabic review done") — accepted by ruling, not
by a second native read — **and the pending count is 72**: the 41 phone-signature-pad keys (`pad.*` 19, `modal.signature.*` 22 — the pad page f251f30, Sign on phone + Import image 16906ff, Scan 3cd3054, the pad's ink controls (7b, `pad.color`/`width`/`widthDown`/`widthUp`), the full-screen controls (row 11, `pad.fullscreen`/`exitFullscreen`/`rotateHint`), the flattened-image refusal (7b W22-F, `modal.signature.importError.flattened`); 2026-11-10/12, all new, session-written), then `toolbar.addTextTitle`, `toolbar.signersTitle`, `formatting.fontSizeDownTitle`, `toolbar.ocrTitle`, `toolbar.signCertTitle`, `formatting.fontSizeUpTitle`, `toolbar.editTextTitle`, `toolbar.exportDocxTitle`, `toolbar.exportMdTitle`, `formatting.superscript`, `formatting.subscript`, `formatting.bulletList` and `formatting.numberedList` (re-worded so the accessible name starts with the visible text, WCAG 2.5.3, axe-core 4.14 on 2026-11-10) and `toolbar.langAria` (new, same change), `toast.trueEditDecorationSkipped` and `toast.trueEditFontSubstitutedDecorationSkipped` (new, milestone-2 panel rounds 1–2 on 2026-10-08), `toast.exportResourcesUnreadable` (new, SEC-1 round 2 on 2026-10-08), `toolbar.compressTitle` and `toast.ocrRotatedUnsupported` (re-worded, limits row 30 on 2026-09-27), `modal.compress.modeImages` and `modal.compress.hintImages` (new, limits row 27 on 2026-09-27), `toast.flattenAnnotationsSkipped` and the re-worded `toast.flattenDone` (limits row 23, 2026-09-27), `progress.ocrLoadingModel` (row 12) and `toolbar.clearRecentFiles` (row 11), added by the limits walkthrough on 2026-09-26, `thumbnail.previewUnavailable`, added by the limits walkthrough (A6) on 2026-09-26, `toast.exportLayersConflict`, added by WS8 on 2026-09-24, `toast.pdfLoadRefused`, added by WS7 round 15 on 2026-09-14, plus `toolbar.sanitizeTitle`, re-worded on the closure day to
en/fr parity by the session, which makes it a new value, and the two keys WS7 round 10 added the same day
(`docxEditor.pdfImagesSkipped`, `toast.sanitizeRefusedInvalidObject`), both session-written. Before the closure the set had grown to **15**: these 3, plus `toolbar.exportXlsxTitle`, `badge.signRect`, the 6 `toolbar.cropMargin*`
keys, `toast.cropMarginsTooLarge`, the two #54b keys added 2026-09-04 (`toolbar.recentFiles`,
`toast.recentFileUnavailable`), and `toolbar.sanitizeTitle` — a word DELETION made by `8ae525c` on
2026-09-04 that every copy of this list missed until WS7 round 9 found it in the range diff, and which
now UNDER-claims: the English and French tooltips were re-worded for the 2026-09-05 scope, the Arabic
one deliberately was not, so it needs a re-wording as well as a review. **This count read 11 here and 12 in the two sections below** — the
home had dropped `badge.signRect` while they kept it, which is the very drift this paragraph warns
about, found again on 2026-09-04. Reconciled at 14. A reviewer found this tracking gap because the two other sections that
enumerate the pending set were not updated — **when the pending list lives in prose in three places, a
change to one is a change to all three.**

**A "defect" I fixed and then had to UNFIX — worth the space, because the reasoning generalises.** The
delete branch reads `if (!ok) return;` with no toast and no fallback, while the replace path 50 lines
below falls back to an overlay and says so. That asymmetry looks exactly like a silent failure on a
removal operation, so I added a warning toast, a test, a doc caveat saying the delete "refuses on Type3 /
invisible / vertical fonts and tells you so" — and a reviewer refuted all three at once. **The branch is
unreachable and the caveat was invented:**

- `deleteTextAt` carries **none** of `replaceTextAt`'s font gates (`isType3Font` / renderMode 3,7 /
  `isVerticalWritingFont` are at `contentStreamEditor.ts:1961-1963`, inside `replaceTextAt` only). It
  needs none: blanking a show op **draws nothing**, so it is font-agnostic. Replace needs the gates
  precisely because Path 3 must RENDER new glyphs. So delete is *unconditionally* removal-grade.
- Its only `false` is `findTarget` missing — and `findTextOpAt` **is** `findTarget(...)?.target`
  (`:1248`), which had to succeed on the same `libDoc`/`pageIndex`/`origin`/tolerance for the editor to
  open. Nothing mutates `libDoc` in between (the delete branch is the first mutating branch in
  `commit`), so a deterministic function cannot now miss.
- [superseded 2026-10-08, TEST-2: a target inside a Form XObject is written by `setFormXObjectContent`,
  which now reports a failed write as `false` instead of swallowing it, so `deleteTextAt` has a second
  `false`. The branch warns `toast.trueEditFailed` on it — still no overlay, which would hide text that
  is still in the file — see `true-edit.md` § "A failed form write was reported as a successful edit"]

Reverted; the branch keeps a comment stating the proof. **The lesson: an asymmetry between two sibling
code paths is not evidence of a bug** — the sibling may need the guard for a reason that does not apply.
Under the anti-bandaid gate, adding a fallback for a failure mode with no observed instance is itself the
defect, and the test I wrote for it could only be reached by mocking the impossible return.

**THE AUDIT'S REAL PAYLOAD: three redaction leaks in SHIPPED code, found only once the reviewer panel
attacked the claim rather than the tests (2026-08-05).** Redaction rasterises the page, which is what
makes it removal-grade — but **three export paths do not go through that path**, and every one of them
handed the redacted text straight back. Each fix is pinned by a test proven to fail without it:

1. **Table → CSV / XLSX.** `_extractPageTableData` read the raw `getTextContent()`. Meanwhile
   `_extractFlowDoc`, 500 lines away, filtered redactions and carried a comment saying
   `CORE-P0-1 — without this, redacted text leaked on rotated pages`. **This repo had already graded
   this exact class P0 for the sibling path and fixed only that one.** Reverting the new filter puts
   `Wolgast` back in the CSV. The fix reuses `isItemRedacted` + `redactionRectToContent` with the same
   viewport and `totalRot`, so rotated pages cannot diverge between the two extractors.
2. **OCR → "Copy text" / "Export to Word".** `_recognize` rasterises the RAW source page, so tesseract
   read the text under the box. Fixed by painting the redactions onto the OCR canvas **before**
   recognition — the engine then cannot see the glyphs at all, which beats filtering recognised words
   because there is no partial-overlap word left to reason about.
3. **A redaction on a BLANK page was never rasterised at all** — `sourcePdfId === 'blank'` is checked
   *before* `hasRedaction`, so the box was baked as an opaque vector rect over live overlay text.
   Reverting the fix extracts the secret verbatim. There is no source document to rasterise here, so
   removal is achieved the only other way available: `dropElementsUnderRedactions` omits the covered
   elements. Deliberately blunt — a partially covered element is dropped whole, because leaving it
   would leak the covered part.

**Round 3 then refuted my own fix, and this is the most instructive part.** Fix 1 above was written by
mirroring `_extractFlowDoc`'s call shape — including `page.getViewport({ scale: 1 })`. But
`redactionRectToContent`'s docstring says its `W`/`H` are the **UNROTATED** dims, and `getViewport`
defaults `rotation` to `page.rotate`, so on `/Rotate 90|270` the dims arrive **swapped** and the filter
**silently no-ops**. Measured across all `(pageRot, userRot)` pairs: 6 of 16 leaked, and two of those
*also dropped the wrong region* — innocent cells deleted while the secret survived. The repo's canonical
accessor had it right all along (`PageService._pageGeom` uses `{ scale: 1, rotation: 0 }`).

**And the path I copied had the same bug**, so `CORE-P0-1`'s comment — *"without this, redacted text
leaked on rotated pages"* — was only ever true at 0/180, where the error cancels. DOCX/MD/TXT leaked at
90/270 for as long as that comment has existed. **Mirroring a sibling call site is not verification of
it; check the contract.** Both call sites now pass `{ scale: 1, rotation: 0 }`, pinned across six
rotation combinations — and the fixture's `getViewport` deliberately *mimics pdf.js's swap*, because a
stub returning fixed `W×H` would make those tests pass while the bug stayed.

Two more leaks fell out of the same question: **overlay text under a redaction** had no filter at all in
the DOCX/MD/TXT and XFDF exports (the PDF export removed it; "Export to Word" handed it back, promoted to
a heading if styled as one), and the **OCR burn** was mapped with a plain `el.x * scale` even though that
canvas is rendered at the page's intrinsic `/Rotate` with **no** user rotation — so with a user rotation
applied the fill landed off-target and, for some combinations, *entirely off-canvas*. Now composed from
two proven mappings (`redactionRectToContent`, then the viewport's own `convertToViewportPoint`).

**The lesson is about where to point a safety audit.** The first two rounds hardened the *tests* and the
*wording* and found nothing in the product. What found real leaks was asking "does this claim hold for
every path a user can reach, at every rotation?" — and the answer was no for five of them, each invisible
to a green suite because no test existed on those paths at all. **A sibling path that shares a promise but
not the filter is this repo's recurring leak shape**, and rotation is where it hides: every test written
for the first fix was at rotation 0, which is exactly why a rotation bug shipped inside a rotation fix.

**A fourth leak — DISCLOSED on 2026-08-05, and CLOSED on 2026-09-04. The paragraph below is kept for
its reasoning, but its verdict is SUPERSEDED: `src/docx/opcGc.ts` now collects the orphan, `grep -rn
"delete opc.files" src/docx/` finds it, and `SECURITY.md` reads "now removes it from the file
(fixed 2026-09-04)". See § "Deleting a DOCX image left its bytes in the package — WS4-D".** Leaving a
retracted security grade live in the decision register is the same defect this file recorded for #62b
and C10; found by the WS5 audit the same day the fix landed.

[superseded 2026-09-28: `opcGc.ts` removes the orphan now — § "Deleting a DOCX image left its bytes in the package — WS4-D"] **A fourth leak, verified and DISCLOSED rather than fixed: deleting an image in the DOCX editor leaves
its bytes in the saved file.** `reconcileImageAnchors` does `el.remove()` on the anchor `w:p` and nothing
else; `grep -rn "delete opc.files" src/docx/` returns **nothing**, and `packOpc` re-zips every part
verbatim — so `word/media/imageN.png` survives as an unreferenced part, recoverable by renaming to
`.zip`. The picture disappears in the editor AND in Word, which is what makes it convincing.
`CLAUDE.md` already noted "no part GC in v1" for the **cut/paste** slice only; the ✕-delete ceiling list
did not mention it and no user-facing doc did. Now in `SECURITY.md` § *"Deleting an image in the DOCX
editor does not remove it from the file"*. **Not fixed on purpose:** removing a package part safely means
proving nothing else references it (headers, footers, unmodelled parts), and getting that wrong destroys
images — a worse outcome than a disclosed orphan. The `SECURITY.md` table is otherwise PDF-scoped, which
is exactly how a whole feature went ungraded under a heading that says "every surface".

**Known bounds, deliberately not "fixed" (they are disclosed in `SECURITY.md` instead):** the drop is
blunt — a partially-covered element goes entirely, and so does one the user deliberately stacked *above*
a redaction (the raster path draws that one above the burn, so the two paths differ by design). Two of
the bounds listed here are now **CLOSED as of 2026-09-02**: the stored-AABB intersection test (see § "A
rotated redaction burned a rotated box") and ink composited above the burn (see § "Ink was stamped OVER
the burn").

**A FOURTH leak, and the way I nearly buried it is the most useful lesson in this whole entry.**
`_assemblePdfDoc` pre-copied every needed page, **including redaction-bearing ones** whose copy is never
`addPage`d. pdf-lib does not garbage-collect, so `save()` still serialised the intact page: the
un-redacted content stream shipped inside the exported file as an orphan — absent from `/Pages`, so
`getTextContent()` reported the secret gone, while the text sat there in the raw bytes. Reverting the
`pageHasRedaction` filter makes `tests/browser/redaction-orphan-leak.browser.test.ts` fail with the source
text present.

**I first recorded this as "could not reproduce end-to-end" — and that was wrong, because MY OWN TEST
could not fail.** `pdfjsLib.getDocument({ data })` **TRANSFERS the buffer** to the worker, so the same
`Uint8Array` is left with `byteLength === 0`. The scan ran over zero bytes and answered "clean" every
time, on every variant I tried, which is exactly why the wrong conclusion felt so well-measured. Fixed
with `.slice(0)` at every `getDocument` and a hard throw in `leaks()` on an empty buffer.

**Three rules fall out of it, and they are the transferable part:**
1. **A safety scan that cannot fail is worse than no scan** — it launders a live leak into a documented
   non-finding, and the next reader inherits the false conclusion plus a comment saying the fix is
   removable. The call site now says *do NOT remove this filter*, with the measurement.
2. **Always verify a NEGATIVE result the same way you verify a positive one.** I proved every *fix* in
   this entry non-vacuous by reverting it; I did not apply that discipline to a *non-finding*. A "no
   leak here" needs a control proving the probe can detect the leak at all — which the file now has.
3. **pdf.js detaching its input is a silent, general trap.** Anything that reads bytes after handing them
   to `getDocument` reads nothing. Pass `.slice(0)` whenever the buffer is still needed.

**Two API traps found while writing it:** `PDFDict.lookup(key, PDFDict)` **throws**
`Expected instance of PDFDict, but got instance of undefined` when the key is absent — so asserting a key
was stripped must use `.get(key)`. And a fixture built with `page.drawText` needs a save→load round-trip
before `findTarget` can see it: `drawText` buffers operators and only flushes them at save.

### A close mid-export shipped a redacted page in clear — the export read the element list live (M2 review, fixed 2026-10-08)

`_assemblePdfDoc` destructured `elements` from the context and read it after its awaits (the source loads, the
copies). That array is the app's LIVE list: `closeDocument` empties it in place (`elements.splice(0)`) and an undo
splices it. A close landing while the sources loaded left the export seeing no redaction, so `pageIsRasterised`
was false, the page was copied as vector text and the file shipped with the secret — under `toast.pdfDownloaded`.
Pre-existing (not QUAL-1: PDF exports read the bytes, not pdf.js), found by the milestone-2 safety reviewer's probe
(`{ rasterCalls: 0, secretInBytes: true }`). Reachable by keyboard: the progress overlay blocks the pointer only
[Inferred: `keyboardBinder.ts` has no busy gate; not driven in a browser].

Fix: every export takes the list once, at its start, and the page list with it. Applied to every entry that read the
list: `_assemblePdfDoc`, `downloadPage`, `downloadPageAsImage`, `exportXfdf`, `_extractFlowDoc`,
`renderThumbnailWithOverlays`.

**Round 3 refuted half of that fix (raw `m2r3-*.md`, 2026-10-08; recorded and fixed 2026-10-17, review-remediation
rows 29–30).** Copying ONE list is the same leak by another route. `exportXfdf` and `_extractFlowDoc` copied the
elements but walked the LIVE `documentModel.pages`, so undoing a page delete mid-export put back a page whose redaction
the copy never held, and its source text (Word/Markdown/text) or form field value (XFDF `<fields>`) exported (M2R3-1).
The table export read the elements live after `getPage`/`getTextContent`, so undoing a redaction there exported the
cell (M2R3-2) — the "left live, a close fails it" reasoning this entry gave covered a close, not an undo. And both
copies were SHALLOW: `MoveResizeCmd`, `RotateElementCmd`, `TransformAnnotationsCmd`, `RotatePageCmd` and
`SetPageCropCmd` write the live object, and `rasterizePageWithRedactions` reads the page's rotation before the
`stripRedactedAnnotations` await and the boxes after it, so an undo of a page turn landing there would pair one state's
rotation with the other's boxes [Inferred: the read order, not driven in pixels].

`ExportService._snapshotNow()` now copies the page list, each page (its `crop` too) and each element (prototype kept,
`Object.create` + `Object.assign`) in ONE synchronous step, and every export reads only that: the six entries above
plus the CSV/XLSX path, which re-finds its page in the snapshot by id after the save dialog. One level is enough
because every command REPLACES a nested value (`crop`, `points`) rather than editing it. A page subset (an extract
range, the sign-rect box) is swapped for its snapshot pages by id, so a page deleted while the dialog is open drops out
instead of the indices retargeting, and the Bates page number comes from the snapshot (an `indexOf` on the live list
would find no clone and write page 0). `_resolveTableGrid` / `_extractPageTableData` default their `elements` to a
snapshot taken at the call, for the browser harnesses that call them alone. The ink, the form values and the Lock PDF
password are taken in the same step since 2026-12-22; the watermark and the Bates stamp too, since the same day (`DrawnSnapshot.marks`). `InsertBlankPageCmd`'s redo now restores the same
page object (M2R3-3, the AddPagesCmd shape — `ui.md` § "Undoing an Insert pages").

Guards: `tests/export/exportSnapshot.test.ts` (9 — the probe can see the secret in the plain source; Download and
Download page each with and without a close during the source load; an in-place undo of the page rotation and the box
during the load does not reach the rasteriser, for Download, Download page and the extract range, which also pins the
Bates page number; a page added mid-export is not exported) and the M2R3 block in `tests/export/redactionLeaks.test.ts`
(11 — Markdown and XFDF: a deleted page restored by an undo inside the first `getPage`, with both controls; CSV and
XLSX: a redaction undone while the text loads, with controls; CSV: the redaction moved off the secret in place). Red
first: the secret in Markdown, in XFDF `<fields>`, in CSV and in the XLSX sheet; rotation 90 reaching the rasteriser;
`pages: 2` for the added page (round 2). **The first version of the M2R3 block passed vacuously** — the fake pdf.js page
lacked `styles` and the viewport converters, the export failed into its catch, and `not.toContain(SECRET)` held on an
empty file; `run()` now throws on any reported error and on no file. Sabotage, each landed, red on exactly its cases,
restored with `cmp`: the flow walk back on the live pages → exactly M2R3-1 Markdown; XFDF fields on the live pages →
exactly M2R3-1 XFDF; the XLSX / CSV table path on the live elements → exactly its M2R3-2 case (CSV also its in-place
case); elements copied as an array only → the CSV in-place case + the 3 rasteriser cases; pages copied as an array only
→ the 3 rasteriser cases; the page number by `indexOf` → the Download and range cases; the subset not swapped → exactly
the range case; the blank-page redo minting a new page → exactly its case.

**Round 4 (raw `m2r4-*.md`, 2026-10-17, frozen `d8db555`) found the snapshot one layer short, twice.** (R4-1, P1) The
source PDFs were read live: `ReplaceSourcePdfBytesCmd` writes `bytes` and `doc` on the live `SourcePdf`, and
`_extractFlowDoc` (per page), `exportXfdf` (the frame and `collectFormWidgets`) and `_assemblePdfDoc` (one source load
after another) read `documentModel.sourcePdfs` after their awaits. Redact a word, true-edit delete it, remove the box,
export, then Ctrl+Z twice mid-export: the deleted word came back in clear with no redaction — a state no undo step ever
had (the correctness lens's probe: `"Public page\n\nWolgast"`; two sources: `secretInBytes: true`). The snapshot now
carries `sources` (each `SourcePdf` copied — shallow holds, the command REPLACES both fields) and every export reads it;
`documentModel.sourcePdfs` appears in `exportService.ts` only inside `_snapshotNow`. The CSV/XLSX path is safe by
construction rather than by a test: its source is read in the same tick as the snapshot. A source garbage-collected
mid-export is now still in the copy, so its page is exported rather than silently omitted. (R4-2, P2) The OCR burn
(`ocrHandler.ts` `_recognize`) read `app.elements` and the page's rotation AFTER `await pdfPage.render`, so a redaction
undone during the render left nothing to burn and "Copy text" / "Export to Word" handed back the covered text (the
safety lens's probe: fills `[]`). It now copies the page's turn and its redactions (prototype kept) before the first
await, locally — the handler imports nothing new, so the architecture ratchet is untouched. `run()`'s searchable mode
reads `src.bytes` after `_recognize` — a document write, not an export; round 5 found it overwrote a newer state (next
paragraph). (R4-5, P3) The range
export's toast counted the selection; it now counts the pages exported and writes nothing when none are left. A table
export whose page was deleted during the dialog still says "no table found" — no file, wrong cause, a stated bound (the
native picker is modal).

Guards added: `exportSnapshot.test.ts` (10 — a true-edit undone while the first of two sources loads; the in-place case
now also edits the crop in place and the mock records `crop`), the M2R3 block (15 — R4-1 for Markdown and XFDF with an
edited-source control each), the OCR burn block (4 — R4-2 undone, R4-2 moved and turned) and `downloadPageRange.test.ts`
(5 — the count, the all-deleted refusal). Red first: all five R4 cases and both range cases. **Two R4-1 claims were
graded past their reach and narrowed in round 5:** the XFDF case is a guard without a product path (a true-edit
changes page text, never a form field's value — the fixture deletes both), and "Word" is covered by construction
(`exportAsDocx` reads the same `_extractFlowDoc` the Markdown case drives); there is no document text export. Sabotage, predicted
first, each landed and restored with `cmp`: flow on live sources → exactly R4-1 Markdown; XFDF widgets on live sources →
exactly R4-1 XFDF; the PDF source loop on live sources → exactly the two-source case; sources not copied → the 3 R4-1
cases; the crop not copied → the 3 in-place cases; OCR redactions read after the render → both R4-2 cases; OCR rotation
read after → exactly the move-and-turn case; the count from the selection → exactly the count case; the empty refusal
removed → exactly the all-deleted case.

**Round 5 (raw `m2r5-*.md`, frozen `f2f2279`, the 5-round cap) — correctness clean; safety and completeness six.** The
cap was ruled by the developer: fix all, close on one `advisor()` call. (R5-1, P2, pre-existing) A WRITE had the same
race: the OCR searchable layer and a text edit build their new bytes from `src.bytes` over their own awaits, and
`_applySourcePdfEdit` took its `before` only when the commit began — an undo or redo landing in between was
overwritten, so a redone true-edit delete came back (the safety lens's probe: `afterUndoOfOcr: "V2-SECRET-DELETED"`).
`_applySourcePdfEdit` now takes a REQUIRED `base` and refuses when `src.bytes !== base`; both callers pass the bytes
they built from (`true-edit.md` § "An edit committed over a newer state"). (R5-2, P3) The list of what an export still
reads live was incomplete: the watermark and Bates settings, the export password and the file name too — none decides
a redaction, none but the form values has an undo command; a close mid-export leaves the plain (vector) pages without
the watermark and Bates stamp while redacted pages keep them [Inferred for the redacted pages] (the completeness
lens's probe on a plain page: `bates: false` against a `true` control), disclosed in `KNOWN_ISSUES.md`, not fixed. (R5-3/R5-4, P3) The R4-1 `[pinned]` grade is narrowed as
above. (R5-5/R5-6, P3) The CLAUDE.md index count for `ocr.md` and row 29's Files cell. The correctness lens also
MEASURED the `KNOWN_ISSUES.md` disposal bound: a text edit that leaves the history mid-export now fails the export with
`toast.exportFailed`, where `d8db555` shipped a file mixing two versions.

### The burn no longer depends on the source page, and one export path (whole-app audit, 2026-12-22)

- The burn was operators appended to the source page's stream behind one q...Q. An unclosed q after a cm or clip, an
  extra Q followed by a cm, an unclosed hidden BDC, a stream cut inside a string/hex/array/dict/inline image, or more
  than 10 malformed path operators moved, clipped, hid or swallowed it, and every raster output shipped the secret in
  clear. A Form XObject around the source is NOT enough isolation: pdf.js lets an extra Q in a form pop the caller's
  state (read in pdf.mjs restore(), not driven). Now layerRedactedPage splits the page into three pages (content /
  overlays / annotations), and renderRedactedLayers paints them in pdf.js's own order. Two pdf.js facts carry it:
  `background: 'rgba(0,0,0,0)'` renders onto an existing canvas without wiping it; and the annotation page must have
  no page Resources and be drawn straight onto the composed canvas, or a Multiply highlight covers the text under it.
  sealRedactions is the fail-closed check: inside a box every pixel at least 1 px deep must be alpha 255 in the
  overlay layer. Never draw overlays on the source page of a redacted page again. Overlay elements must not use a PDF
  blend mode while this holds: the overlay layer is transparent, so Multiply would have nothing to multiply.
- Links are collected from the annotation page, then the overlay page, not from one temp page. The Word/Markdown flow
  applies the same rule: a link that meets a redaction is dropped, web or internal.
- What a flatten draws is not the source's content, and must not stay in its stream. form.flatten() and
  flattenDocumentAnnotations append to the source page's /Contents BEFORE layerRedactedPage splits the page, so an
  unclosed q after a cm moved a covered value out from under the burn. sealRedactions passed, because it only samples
  inside the box. Any code that draws into a SOURCE page must run between watchFlattening(srcDoc) and the call of the
  function it returns, and the entries found must reach layerRedactedPage as ctx.flattened. Entries are found by
  identity, not by count: pdf-lib adds a q and a Q stream, and two pages may share one /Contents array. Each item is
  drawn as the appearance of a page-sized annotation, for two reasons. pdf.js resets its state only per annotation (a
  form XObject does not isolate: an extra Q inside it pops the caller's states). And a content page whose resources
  hold a blend mode is rendered on a separate transparent canvas, where Multiply sees nothing under it.
- pdf.js shows no Highlight annotation without /QuadPoints. A blend-mode fixture without them compares two pages that
  both lack the highlight; assert that its colour is visible.
- The form values are copied when a PDF or image export starts (`_formValuesNow`).

### Shortcuts, rotation, restore and thumbnails (whole-app audit, 2026-12-22)

- Two more live reads. (1) The Lock PDF password. Leaving a document forgets its lock, and the export read it at its
  very end, so a file the user had locked was saved with no password under "PDF downloaded!". Every export now reads
  `lock` in the same step as its snapshot and passes it to `_saveForExport` / `_applyExportPassword`, where the
  parameter is required. (2) The ink. Opening another PDF empties the live layer. `_drawnSnapshotNow()` copies each
  page's strokes onto the page copy, for the exports that draw pages only. The entry above said otherwise until this date. (3) The watermark
  and the Bates settings: read page by page, they were missing from the pages still to come. `_drawnSnapshotNow()`
  copies them as `marks`, and `_applyOverlaysToPage` takes them as a required parameter. (4) The Markdown, XFDF and
  signed file's name, now read before the first await, with the drawn signature and the XFDF form values. Rule: whenever leaving a document forgets one more thing, check every
  export that reads it after an await.
- Every canvas `renderRedactedLayers` hands to pdf.js already has a 2D context (`canvas2d`). pdf.js makes a canvas
  without one OPAQUE, text on an opaque canvas gets subpixel smoothing where the system uses it, and a redacted page
  was then saved with coloured fringes on its text. Seen only on CI (11 cases of redaction-layers), because the cloud
  machine has no subpixel fonts. Guard: "every layer is drawn on a canvas that is not opaque" in that file, which
  fails on any machine.
