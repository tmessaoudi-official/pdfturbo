# Architecture Plan — DDD + Hexagonal modular monolith

Target chosen by the developer on 2026-10-07 during the whole-repo review. Measured starting point (2026-10-07,
read-only review): about 2.5/10 against the target — layering 3, context boundaries 3, domain purity 2,
ports/adapters 4, value objects 1, composition root 2. The runtime import graph has no cycles; the real inversions
are core→ui (18 value imports) and core→handlers (8); only 64 of 184 `src/` files are free of DOM / pdf.js /
pdf-lib coupling.

## Resume here (2026-11-30)

Steps 0–3 done; steps 4–12 planned, NOT approved to start (scope ruling 2026-10-08). Step 4 (the redaction context)
needs its own plan and a ruling. Unasked: a real parser (`oxc-parser`) for the ratchet. `src/` holds 205 `.ts` files
(`find src -name '*.ts'`, 2026-11-30; the handoff counted 201 another way) — re-measure the plan's counts before step
4. Cross-plan state: `review-remediation.plan.md` § "Resume here (2026-11-30)".

## Decisions Log
- [2026-10-08 01:33] AGREED: Target architecture: DDD + Hexagonal as a modular monolith by bounded context; Clean Architecture's dependency rule only, enforced in CI by a fitness test; CQS via the existing Command + historyManager; no CQRS (developer, review session 2026-10-07).
- [2026-10-08 01:33] AGREED: Scope: record the ruling and the 13-step strangler roadmap here, run steps 0-3 now; steps 4-12 stay planned (developer, review session 2026-10-08).
- [2026-10-17 01:28] AGREED: Shared kernel dependency rule: shared-kernel/** imports no other src/ directory, and npm packages only from an explicit allowlist (today bidi-js, a pure UAX#9 library); bidi.ts moves into shared-kernel/text/ with the RTL primitives (developer, 2026-10-17).
- [2026-10-17 01:28] AGREED: Frame brands (step 3) are SOFT: an optional phantom __frame property, so plain literals still compile and tsc rejects a converter output handed over in the wrong frame; zero runtime change (developer, 2026-10-17).
- [2026-10-17 01:28] AGREED: PageFrame lands with step 4, its first user, not as an unused type in step 3 (developer, 2026-10-17).
- [2026-10-17 01:28] AGREED: Certification for steps 0-3: advisor() at each 3C/6C gate, one three-lens panel at the end of step 3 on a frozen commit (developer, 2026-10-17).
- [2026-10-17 04:03] ASSUMED (review): Step 1 repoints every whole-statement type-only src importer of IErrorReporter, IProgressManager, ToolMode, AppDOMRefs and RuleRect to its vocabulary home (contracts/, types/), not only the plan's named sites; mixed value+type statements and the re-export shims stay — full-set coverage, advisor agreed at 3C round 1.
- [2026-10-17 04:39] ASSUMED (review): Step 3 adds a fifth soft brand, PageSpaceRect, for redactionRectToPageSpace's hybrid frame (x absolute user space, y down from the crop top - the frame isItemRedacted compares in); the plan row names four, but an unbranded return is the one converter output tsc could never catch, and it is the frame the crop-origin and C22 leaks lived in - basis: advisor agreed at 3C round 1. Alternative: return plain Rect.
- [2026-10-17 06:25] ASSUMED (review): Milestone panel S3-1: a non-literal import() specifier is FIXED in code (recorded as NON_LITERAL, reported unresolved by buildGraph) rather than documented as a bound - basis: advisor agreed (round 3); fail-loud keeps the kernel rule sound. Alternative: document it as a scanner bound.
- [2026-10-17 06:25] ASSUMED (review): Milestone panel K3-1: shim fan-in counts src/ importers from buildGraph edges and tracked tests/ importers by git grep of the old path, each filtered by the moved names its statement imports - basis: advisor agreed (round 3); the graph scans src/ only and carries no names. Alternative: unfiltered path-match counts.
- [2026-10-17 06:53] ASSUMED (review): Milestone panel C4-1 tightening: a construct named import is skipped as a method only in member position (the token before is { } ; , * or a member modifier) with a body { or a return-type : after its ) - basis: advisor agreed; the round-4 ternary ? test dropped c ? await import(x) : y silently. Alternative: keep the ? test and document the await shape as a bound.
- [2026-10-17 08:56] AGREED: Milestone panel cap (5 rounds, 7 open findings in the import scanner, none in src/): fix all 7 with a test and a red sabotage each, certify with one advisor() call, then close row 8 and push the batch - no sixth panel round (developer, 2026-10-17).

## Target

- **Shape:** a modular monolith by bounded context.
  ```
  src/shared-kernel/   geometry value objects (AbsPt / CropPt / ViewPt frames, one Matrix), text-script primitives
  src/contexts/{editing,export,redaction,flow,docx,signing,ocr}/{domain,application,ports}
  src/adapters/{pdfjs,pdflib,indexeddb,fsaccess,tesseract,webcrypto}
  src/ui/              driving adapter: panels, binders, handlers
  src/main.ts          composition root
  ```
- **Dependency rule** (Clean Architecture's one rule, nothing more): dependencies point inward; a context's domain
  imports only the shared kernel; adapters implement ports. Enforced in CI by a fitness test.
- **CQS, not CQRS.** Every mutation stays a Command on `historyManager`; queries only read. No separate read
  models, no event sourcing: one user, one in-memory model, no server.
- **Strangler, never a rewrite.** The export byte-identity guarantees and the redaction leak invariants make a
  big-bang rewrite a one-way door.

## Formal Plan — roadmap

Rules for every step:
- Move, then refactor — never both in one commit. A move leaves a re-export shim at the old path (387 tracked test files
  import `src/` paths — `git grep -lE "(from|import\()\s*['\"\`][^'\"\`]*/src/" -- tests`, 2026-10-17); a shim is deleted only when no importer still takes a MOVED name through it, in `src/` and in
  `tests/`. `src/` importers come from the ratchet's graph (`buildGraph` edges into the shim file — a `git grep` of the
  old path misses a same-directory specifier such as `'./bidi'`); `tests/` importers from a `git grep` of the old path
  (tests import `…/src/<path>`, and the graph scans `src/` only). The graph carries no imported names, so EVERY grep hit
  is read for them — a static import, an inline type `import('…').T`, and a `vi.mock` factory's `importOriginal` read
  each count; the ratchet counts none of this itself.
- Before each move, grep `vi.mock` for the old path (34 test files mock a `src/` path on 2026-10-17) and update those mocks in the
  same commit — a re-export shim does not carry `vi.mock` interception.
- The full deploy gate before every push.

| # | Step | Fitness rule it adds | Protected by |
|---|---|---|---|
| 0 | Architecture ratchet test (no install): baseline value-edge matrix between top-level dirs, zero runtime cycles, `app._` uses in `ui/` ≤ today, `getDocument(` sites ≤ today; a planted-violation control | the test itself | itself |
| 1 | Type-only edge fixes: export imports UI types from `contracts/`; `AppDOMRefs` → `contracts/`; `ToolMode` from `types/`; `RuleRect` out of `flowDoc` | export→ui = 0; type-only cycle count falls | type-check |
| 2 | Shared kernel part 1: one `Matrix` + one compose function (today two Matrix types compose in opposite order — that already caused a bug); Arabic/RTL text-script primitives out of `flowDoc`/`bidi` | `shared-kernel/**` imports nothing outside itself | bidi / flowDoc / rtl unit tests, Arabic browser suite |
| 3 | Coordinate-frame brands (types only, bodies unchanged): `AbsRect` / `CropRect` / `DisplayRect` / `ContentRect` + `PageFrame`; let tsc find every wrong-frame caller (≥8 shipped frame bugs) | `geometry.ts` exports no anonymous rect parameter types | geometry, crop, redaction page-space, UserUnit and CropBox-view browser tests |
| 4 | Redaction context: footprint + filter functions moved verbatim, then collapsed to one family typed on step-3 frames | `contexts/redaction/domain` imports only the shared kernel | the redaction jsdom + browser suites, qa:sweep `--allow-destructive` |
| 5 | Narrow handler ports (`IAppContext`, 26 members) and binder ports (6 binders use ~120 app members, 62 private) | `app._` count ratchets to 0 | ui / handler tests, qa:sweep |
| 6 | pdf.js and pdf-lib ports (library calls in 25 and 14 files today) | `getDocument(` only in `adapters/pdfjs`; pdf-lib value imports only in adapters | pointViewport, pdfjsParams, load-guard, ws8, viewerVerdict tests |
| 7 | Split `ExportService` by use case + `FileSaver` / `PageRasterizer` ports; export becomes query-only (today it mutates the model outside history) | `contexts/export/**` has no `document.` | export jsdom suite, export coverage gate, qa:sweep |
| 8 | Split `contentStreamEditor.ts` (3,023 lines) and `flowDoc.ts` (2,580) along their importer clusters | `utils/` line count ratchets down | contentStreamEditor + flowDoc suites, DOCX/MD export browser tests |
| 9 | Session aggregate + `SessionRepository` port + IndexedDB adapter (`SCHEMA_VERSION` must not change — a mandatory question if it would) | editing domain imports no infra/adapters | storage, sessionManager, history tests |
| 10 | Composition root: object construction moves from `PDFTurboApp` (48 collaborators) into `main.ts`, one per commit | core→ui and core→handlers value edges ratchet to 0 | core tests, qa:sweep |
| 11 | Element data/view split, one element type per commit, smallest first | editing domain elements have no `document.` / `HTMLElement` / i18n | element tests, mobile drag + DnD browser tests |
| 12 | Directory rename to the final shape; dependency-cruiser if a devDependency is acceptable | depcruise config mirrors the ratchet | everything |

Scope ruled 2026-10-08: steps 0–3 now; 4–12 stay planned.

### Steps 0–3 — execution plan (approved 2026-10-17, review-remediation row 8)

Moves are verbatim with a re-export shim at the old path; importers are NOT repointed in this row. The one
deliberate refactor (`composeCtm` → `multiplyMatrix`) has its own commit behind a bit-equality test. Each step is
gated by `advisor()` at 6C; one three-lens panel runs at the end on a frozen commit. `PageFrame` moves to step 4
(Decisions Log 2026-10-17).

| Step | Commits | Change | Proof |
|---|---|---|---|
| 0 | 1 | `tests/tools/architecture.test.ts` + `tests/tools/architecture.baseline.json`: a lexer + token-level import graph over `src/**/*.ts` (no `.d.ts`; a Vite `?query` specifier is counted apart, not as an edge — since the 2026-10-17 panel `shared-kernel/`, `contracts/` and `types/` may hold none). Value vs type edges. A **two-sided** ratchet on the top-level-dir value-edge matrix (above baseline fails; below fails with "lower it to N"). A new dir pair fails, except edges into `shared-kernel/`, `contracts/`, `types/`. Zero runtime SCCs. `\bapp\._[A-Za-z]` in `ui/**` and `\bgetDocument\(` in `src/**` pinned at today's counts (112, 13). | Fixture tree `tests/tools/fixtures/architecture/**` (valid TS, no `.test.ts`): every import form plus a planted cycle and a planted new pair, all caught. Non-vacuity: ≥ 600 edges, `core→ui` value = 18. |
| 1 | 1–2 | `exportService`/`exportPipeline` take `IErrorReporter`/`IProgressManager` from `contracts/`. `AppDOMRefs` → `src/contracts/appDomRefs.ts` (shim in `uiController`). `appContext` takes `ToolMode` from `types/tools`. `RuleRect` → `src/types/ruleRect.ts` (shim in `flowDoc`). | type-check. The ratchet baseline is lowered in the same commit (export→ui = 0, the 3-file type SCC gone). |
| 2a | 1 | Verbatim moves: `shared-kernel/geometry/matrix.ts` (`Matrix`, `multiplyMatrix`, `applyMatrixToPoint`), `shared-kernel/text/bidi.ts` (all of `utils/bidi.ts`), `shared-kernel/text/script.ts` (the flowDoc RTL set: `isArabicText`, `reverseRtlText`, `letterDirection`, `rowIsRtl`, `orderLineWords`, `mirrorShapeBrackets`, `needsWordSpace`, plus their private helpers). Shims at the old paths. Ratchet: the kernel imports no other `src/` dir and npm only from `['bidi-js']`. | Line-by-line verbatim check of moved bodies; full jsdom suite. |
| 2b | 1 | `opStreamWalker` uses the kernel `Matrix` + `multiplyMatrix`; its local `composeCtm` is removed; the anonymous 6-tuples in `flattenAnnotations.ts` and `flowDoc.ts` are typed `Matrix`. | An `Object.is` equality test of the old `composeCtm` formula against `multiplyMatrix` on random, −0 and large values, red-proven by swapping the argument order; the walker suites. |
| 3 | 1 | `shared-kernel/geometry/frames.ts`: soft brands `AbsRect`/`CropRect`/`DisplayRect`/`ContentRect` over one `Rect`; `geometry.ts` signatures retyped, bodies untouched. A real wrong-frame caller found by tsc is surfaced, not silently fixed. | type-check; a diff showing only signature lines changed in `geometry.ts`. |
| close | 1 | Full deploy gate, including the FULL `test:browser` and `coverage:export`; freeze; one three-lens panel; status rows marked. | Panel raw files under `var/claude/raw/`. |

## Status
<!-- progress-block v1 -->
| # | Step | Size | State | Evidence | Files |
|---|------|------|-------|----------|-------|
| 0 | Architecture ratchet test | M | done | c1d70fa | tests/tools/** |
| 1 | Type-only edge fixes | S | done | 34323cb | src/export/**, src/contracts/**, src/types/**, src/core/**, src/ui/**, src/handlers/**, src/utils/** |
| 2 | Shared kernel part 1 (one Matrix, text-script primitives; 2a at 6c6ec81, 2b here) | M | done | d1b1a86 | src/shared-kernel/**, src/utils/**, src/export/** |
| 3 | Coordinate-frame brands (types only) | M | done | 6bc3794 | src/shared-kernel/**, src/utils/geometry.ts |
<!-- /progress-block -->
### Blocked
### Needs input
### Needs research
- A real parser for the ratchet instead of the lexer: rolldown's oxc (`parseAst`, already in `node_modules` through vite)
  matched the lexer's runtime imports on all 188 `src/` files in every round of the 2026-10-17 milestone panel, and every
  panel finding was a lexer edge case. Using it means a devDependency (e.g. `oxc-parser`) — the developer's ruling, not
  yet asked; its npm status and licence are unchecked.
### Fragile
### Known issues
- The steps 1–2 re-export shims still have importers of a moved name (measured 2026-10-17; `src/` from the import
  graph, tracked `tests/` by `git grep` of the old path, every hit read for the moved names it takes):
  `utils/bidi.ts` 5 in `src/`, 2 in `tests/`; the `flowDoc` RTL set and `RuleRect` 9 and 10 (one is
  `textEditHandler.test.ts`'s `vi.mock` `importOriginal`); `contentStreamEditor`'s matrix re-export 1
  (`export/imageDownsample.ts`) and 1; `uiController`'s `AppDOMRefs` 1 (`core/pdfTurboApp.ts`) and 10 (one an inline
  `import('…').AppDOMRefs` in `text-toolbar.browser.test.ts`).
  Owner: step 12 (the directory rename repoints every importer), unless a step that touches a shim's file repoints
  it first (assigned 2026-10-17, row 9 of review-remediation) — a shim goes only when both counts are 0.
