---
paths:
  - "src/ui/**"
  - "src/core/**"
  - "src/handlers/**"
  - "src/infra/**"
  - "src/styles/**"
  - "index.html"
  - "scripts/qa-sweep.mjs"
  - "scripts/qa-phone-pass.mjs"
  - "public/privacy.html"
  - "tests/infra/privacyStorageKeys.test.ts"
  - "tests/infra/qaSweepSignatureScenario.test.ts"
---

# pdfturbo gotchas — ui

Moved verbatim from CLAUDE.md § Gotchas on 2026-09-28 (review-remediation 5.3, /rules-split). Scope: the app shell: open/save, storage, modes, pointer and click routing, a11y, thumbnails, watermark, the QA sweep. These entries are this project's decision register (the design docs they came from were removed in `ac4ef68`). New entries for this area go HERE, not into CLAUDE.md. A § "…" reference names a heading in CLAUDE.md or in another `.claude/rules/` file — CLAUDE.md § Gotchas lists every moved heading; a § that names a bold paragraph (e.g. "MD/TXT parity") or paraphrases a heading resolves by grepping the phrase in `.claude/rules/`.

### Open via the native picker + recent files (#54b, 2026-09-04)

> **[Re-checked 2026-09-28]** `tests/ui/recentFilesMenu.test.ts` has gained a case since (`4f3c5fd`), and that commit deleted `canUseFsSave` — so `canUseFsOpen` no longer has a save twin. The file is the authority for the count.

The save side has used `showSaveFilePicker` since #54; the open side now mirrors it.
`canUseFsOpen`/`pickOpenFiles`/`ensureReadPermission` sit beside their save twins in
`src/utils/fileSystemAccess.ts`, remembered handles live in `src/infra/recentFiles.ts`, and the File
menu grows a recents list (`src/ui/recentFilesMenu.ts`). No new dependency; the hidden
`<input type=file>` path is untouched and is still the whole story on Firefox and Safari.

**`'cancelled'` and `'unavailable'` are DIFFERENT return values, and that is the point.** Collapsing
them — the obvious simplification, since both mean "no handle" — makes dismissing the native dialog
immediately open the fallback `<input type=file>`: the user says no and is answered with a second
file dialog. Only `'unavailable'` may click the input. Sabotage S1 fails exactly the two cases that
pin it.

**A handle is a capability the user re-grants, not a stored path.** `FileSystemFileHandle` is
structured-cloneable, so IndexedDB can persist the CHOICE across sessions while the page never
learns a filesystem path — which is what makes this safe in a tool whose promise is that nothing
leaves the device. Permission does NOT survive the reload: Chromium answers `'prompt'`, and
`requestPermission` needs transient user activation, so it is called from the click that opens the
file and never speculatively. Probing at startup would either throw or train the user to dismiss a
prompt they did not ask for.

**De-duplicate by `isSameEntry`, never by name.** Two handles for the same file are different
objects; `isSameEntry` is the only identity the API exposes. Keying on the name collapses two
different `invoice.pdf`s from two folders into one row and then opens the wrong document. Where
`isSameEntry` is unavailable, the entry is added WITHOUT de-duplication — a duplicate row is
cosmetic, opening the wrong file is not. S2 fails exactly the same-name case.

**Two traps found by the tests, both worth carrying forward:**

- **A fake handle must put its methods on the PROTOTYPE.** IndexedDB stores by structured clone,
  which throws `DataCloneError` on a function-valued OWN property — so a fake built as
  `{ getFile: () => … }` makes every `put` fail and every list come back empty. A real handle is a
  platform object and clones fine. The jsdom consequence is stated in the test: a handle read back
  out of the store there keeps `name` but no methods, so anything that CALLS a method on a STORED
  handle is a browser-only concern.
- **`Date.now()` ties, and the ordering guard was a coin flip.** Opening a multi-file selection adds
  several entries inside one millisecond; `at` ties, the stable sort falls back to insertion order,
  and the list came out OLDEST first for exactly the case that adds more than one entry. `at` is now
  strictly increasing. The test caught it on a fast run and PASSED on a slower one where the adds
  landed in different milliseconds — so the case now freezes the clock rather than hoping for the
  tie. Same family as § "A flaky gate": a guard that depends on machine load pins nothing.

`DB_VERSION` moved 2 → 3 for the new `recent` store; an upgrade never drops a store, so an existing
session in `state` is carried across. **TWO test files had the version copied by hand** and broke on
that move: `storage.test.ts` opened `indexedDB.open('pdf-editor', 2)` and failed with a VersionError,
and `storageErrors.test.ts` declared its own `const DB_VERSION = 2` to seed the database "at the
version it expects" — which quietly stopped being true. The first now goes through `openAppDB`; the
second imports the constant, which is exported for exactly this reason. **A test-side copy of a
production constant only ever breaks later, and for a reason unrelated to what the test is about.**

Guards: `tests/infra/recentFiles.test.ts` (10), `tests/ui/recentFilesMenu.test.ts` (12),
`tests/utils/fileSystemAccess.test.ts` (+10). Sabotage-verified six ways, each landing where
predicted: collapsing cancelled/unavailable → 2; name-keyed de-duplication → the same-name case;
non-monotonic `at` → 3 (newest-first, the frozen-clock case, AND de-duplication's move-to-front,
which is the non-obvious one: moving an entry to the front is itself a same-millisecond write); `innerHTML` for the file name → the untrusted-name case; rendering recents
with no open picker → that case; skipping the permission re-request → the denied case; dropping one
MIME from the picker filter → the index.html parity case.

**The picker's type filter must match the fallback input's `accept`, and it did not.** `OPEN_TYPES`
listed PDF and PNG while `#fileInput` accepts JPEG, GIF, WebP and BMP too, all of which `loadFiles`
converts — so on Chromium the native dialog REFUSED four formats that Firefox's plain input opens.
The enhanced path was strictly worse than the one it enhances. The two lists live in different
files, so a test reads `index.html` and asserts the picker covers every MIME it accepts.

### `saveState` read the wrong error property, so every failed autosave looked like a success (2026-08-28)

`tx.onerror = () => reject(tx.error)`. Per the IndexedDB spec the step that *sets*
`transaction.error` is "abort a transaction", and it runs only **after** the request's error event
finishes dispatching — so inside `tx.onerror` the transaction has not aborted and `tx.error` is
`null`, while the failure sits on `request.error`. Measured against a real IDB implementation:
`{txErrorInOnError: 'NULL', reqErrorInOnError: 'ConstraintError', txErrorInOnAbort: 'ConstraintError'}`.

The consequence was total, not degraded. `saveState`'s catch re-threw only
`err instanceof DOMException && err.name === 'QuotaExceededError'`, and `null instanceof DOMException`
is `false` — so **every** write failure took the silent-skip arm, `saveState` RESOLVED, and
`toast.storageFull` was unreachable code. The user keeps editing a document that has silently stopped
being persisted and loses it on reload.

**The root cause was scope, not just the property.** `SessionManager._flush` already handles both
cases correctly (quota → toast, anything else → `silent()`), so the filter inside `saveState` was
redundant *and* was the thing that broke the contract. The swallow is now scoped to what its own
comment says it is for — the **open** failing (private browsing, permissions) — and any failure of
the **write** propagates.

`tests/core/sessionManager.test.ts` could not catch this: it `vi.mock`s `saveState` wholesale and
rejects with a hand-built DOMException, so both sides are green while the seam between them is
broken. **A test that mocks the collaborator it depends on proves nothing about the seam.**

Two more things came out of the same file. `clearState` had the identical wiring (fixed; its swallow
is deliberate, so there is no behavioural test to write — the dead branch was corrected so the next
person to make it report errors does not inherit it). And `openDB` **never closed its connection**:
every call opened a fresh one, so they accumulated for the life of the tab and blocked any later
`deleteDatabase`/version upgrade indefinitely. That is why the storage suite used to take 37s and now
takes 3s. Guard: `tests/core/storageErrors.test.ts`, whose deadline helper exists because the leak's
natural failure mode is a **hang** — an opaque 30s vitest timeout that reads as "slow test". It now
fails in 5s saying `saveState() never settled — a leaked IndexedDB connection is blocking it`.

### `Record<string, …>` on a mode map defeats the compiler — the badge said "SELECT" in sign mode (2026-08-28)

`uiController`'s `badgeKeys` covered 16 of `ToolMode`'s 17 members; `signRect` was missing from the
map **and** from `badge.*` in all three locales. With its `?? 'badge.select'` fallback, entering the
e-signature rectangle mode rendered the badge as **"SELECT"** while `.active` was toggled on — wrong
in a way nobody reports, because it looks like a real state rather than a missing string.

Fixed in three parts, and the third is the point: the map is `Record<ToolMode, string>` so the
compiler refuses a new mode that forgets its badge; the fallback is **deleted**, because a fallback
re-opens exactly this gap by turning a missing entry into a wrong label instead of a build failure;
and `ToolMode` is now derived from a runtime `TOOL_MODES` array (`typeof TOOL_MODES[number]` — the
type is unchanged) so a test can assert the half TypeScript cannot see, namely that the locale files
carry a string for every mode. Guard: `tests/ui/modeBadgeCoverage.test.ts`, both directions.

### Destroying a node on `pointerup` suppresses the mouse `click` — desktop selection was dead for two months (2026-08-22)

Reported as *"adding text and then trying to edit it on desktop does not work — it works only on
mobile"*. It was not a text bug: **no annotation element of any type could be selected with a mouse
once it was unselected.** Root cause, in two coupled halves both from `c6bd71d` (2026-06-24,
*"fix(mobile): element drag no longer scrolls the page or lags"*):

1. `startDrag` engaged on the bare `pointerdown` with **no movement threshold** for mouse, so a plain
   click set `isDragging = true`.
2. That commit added `if (wasDragging || …) rebuildElementLayer()` to `_finish()`, which runs on
   `pointerup`. `rebuildElementLayer()` removes and recreates **every** `.pdf-element` node.

So a zero-movement click detached its own `mousedown` target before `mouseup` landed. **A mouse
`click` is only dispatched when mousedown and mouseup share a live common ancestor**, so Chrome
dispatched *no click at all* — measured: zero on the element **and** zero on the document.
`handleElementClick` → `selectElement` never ran.

**Why it looked like a mobile-only success, which is the genuinely non-obvious part: a
touch-derived click SURVIVES the same node swap.** Isolated in a synthetic page with identical DOM
mutation — mouse `0` clicks, touch `1` click. Pre-c6bd71d the drag path rebuilt the layer on every
`pointermove` and `_finish()` rebuilt nothing, so a click with no movement never triggered a rebuild
and selection worked. **Do not "verify" a pointer regression on touch and conclude the path is
fine.**

**Fix: the drag is deferred behind `_DRAG_THRESHOLD` for EVERY pointer type** (`_pendingTouchDrag` →
`_pendingDrag`), which is c6bd71d's own touch pattern generalised. `wasDragging` then *implies* real
movement, so its `_finish()` rebuild became correct as written and needed no second change. A mouse
press inside a text control still returns early and is left to the browser — that is what keeps
caret placement and drag-to-select-text alive. `startDrag` is gone; its `e.preventDefault()` (which
also suppressed native text selection during a drag) is replaced by `user-select:none` on
`.pdf-element`, with the inner control opting back in.

**Two traps for whoever reads this next.** First, `git blame` credits c6bd71d with the
`if (!isSelected) input.style.pointerEvents = 'none'` line in `elementLayerRenderer.ts` — **blame is
wrong there, the code was only MOVED into `_renderOne`.** That gate is older, so
click-to-select-then-click-to-focus (two clicks) is the ORIGINAL design; do not "restore" one-click
editing by adding auto-focus-on-select, and do not delete the gate. Second, this class is invisible
to jsdom, which does not model the mousedown/mouseup common-ancestor rule — a dispatched `click`
runs no matter what happened to the node. The jsdom guard therefore pins the *cause* (a press with
no movement must leave the handler idle and must not rebuild the layer, for both pointer types) and
`tests/browser/element-click-select.browser.test.ts` drives a **real mouse** for the outcome.
Sabotage-verified: re-committing the drag on pointerdown fails 3 browser + 6 jsdom cases.

### pdf.js's text layer swallowed every click on the page, so nothing ever deselected (2026-08-22)

Found while hunting the click-to-select regression above, and independent of it. The click that
deselects an annotation was bound to `<canvas id="pdfCanvas">`. But
`TextLayerManager.setPointerEvents(mode === 'select')` makes pdf.js's `.textLayer` interactive in
SELECT mode so PDF text can be selected and copied — and that layer is a **sibling overlay covering
the whole page**. So in exactly the mode where clicking empty page area should deselect, the click
landed on `.textLayer`, never reached the canvas, and `CanvasClickRouter`'s `selectElement(null)`
branch was **dead code on any page carrying a text layer**. Escape was the only way to deselect.

**Proven by single-variable experiment on the running app**, which is the technique worth copying
here: with the layer interactive, a click on empty page area leaves the element selected; setting
ONLY `document.querySelector('.textLayer').style.pointerEvents = 'none'` — changing nothing else —
makes the identical click deselect. The behaviour is also **page-type-inconsistent** (a page with no
text layer deselects fine), which is what marks it an accident rather than a design choice.

**The listener moved to `#canvasContainer`, gated on `isPageSurfaceClick`.** The gate is the whole
point and must not be dropped for a bare container listener: `#exportPreviewOverlay`, the ink
canvas and the annotation layer are children of that same container, and routing their clicks into
`handleCanvasClick` would deselect — and in `editText`/`fillBucket` modes run canvas-relative
coordinate maths — for clicks that are not page clicks at all. The surface is the canvas plus
anything inside `.textLayer`; pdf.js emits **one span per glyph**, so the real target is almost
never the layer node itself and the check has to be `closest`, not `===`. Annotation elements
already `stopPropagation` in `ElementLayerRenderer`, so they never arrive. Guard:
`tests/ui/binders/canvasClickRouting.test.ts` — sabotage-verified (rebinding to the canvas fails
exactly the text-layer case and nothing else).

**The same gate needed a THIRD branch: the grey area AROUND the page (2026-08-22, same day).**
Fixing the text layer fixed clicks *on* the page; a click *beside* it still did nothing.
`.canvas-container` is `padding: 20px` and `#pdfCanvas` is `margin: 0 auto` (`editor.css`), so
whenever the page is narrower than the viewport there is a band of the container's own
background next to it. **At fit-to-width that band is only 20px, which is why it reads as
negligible — but it grows with every zoom-out step: measured 909px canvas in a 1200px container,
a 146px gap after five clicks, unbounded below that.** So the deselect worked on the page and
silently failed on what looks like the same empty space.

The fix is a SECOND predicate, `isEmptyCanvasAreaClick`, composed with the first —
**deliberately not a looser `isPageSurfaceClick`**, because the grey margin is genuinely not the
page surface and saying so would make the name lie. **`target === container`, never
`closest('#canvasContainer')`**: every overlay lives INSIDE that container, so `closest` re-admits
exactly what the gate above exists to exclude. Sabotage-proven — swapping in `closest` fails the
descendant and overlay cases and nothing else.

Routing the margin through `handleCanvasClick` is safe in every mode, and this was checked rather
than assumed: the placement modes (`addText`/`addImage`/`addComment`/`addSignature`/`addCode`) and
the shape modes return early in `CanvasClickRouter`, so **no element can be dropped out there**;
`editText` maps the click to PDF content coords, finds no item within `TOLERANCE`, and re-shows its
hint; `fillBucket` bounds-tests shapes and ink (`hitTestShape` has no `Math.abs`, so a negative x
cannot match). Only the `select` branch does anything.

**Known bound, unmeasured:** on a platform with CLASSIC (space-taking) scrollbars, a click on the
container's scrollbar would also have `target === container` and would deselect. This Chrome uses
overlay scrollbars (`offsetWidth - clientWidth === 0`) and `::-webkit-scrollbar` sizing would not
force one, so it could not be reproduced — it is recorded rather than guessed at, and no guard was
written for a failure mode with no observed instance. If it ever surfaces, the one-line test is
`e.offsetX < container.clientWidth`.

Guards: the `isEmptyCanvasAreaClick` + wiring cases in the same jsdom file, and
`tests/browser/canvas-margin-deselect.browser.test.ts` — the browser one earns its place because
jsdom picks its own event target, so it assumes what a pointer in the gap hits; only a real layout
can show the gap exists and that no stretched overlay swallows the click first, which is the exact
shape of the bug this gate already had once.

### `/pdf-qa-sweep` reaches 66 of 141 controls, and that is the app's design — do not "fix" the crawl (2026-07-31)

The sweep's `0 fail` covers **66 distinct controls of 141 in the DOM**. Every report now ends with
`Exercised N distinct control(s) of M` and **names** the rest, because 31 `SKIP became hidden` lines
buried among 150 entries read as thorough and are not. **Read that line before claiming the sweep
covers a feature** — `flattenBtn`, `sanitizeBtn`, `watermarkBtn`, `batesBtn`, `compressBtn`, `exportXlsxBtn` and the
DOCX/MD/XFDF export buttons are **never clicked** (a `deploy.yml` comment claimed otherwise; corrected).

**AMENDED 2026-11-11 (phone-signature-pad 5c): the "66" over-counted.** The `Exercised N` line counted every
PASS/FAIL/WARN *subject*, and `boot`, `load …`, `a11y …` and the scenario names are subjects, not controls — about 9
of the 66. It now counts only subjects that are DOM control ids: the same pre-5c build measured **57 of 141** under
the new count. The crawl did not change; read the line's own figure, never this heading's.

**AMENDED 2026-11-13 (phone-signature-pad R4-3) — one scenario reaches two controls the crawl cannot.** With `phonePad`
ON the crawl opens the ✍ modal's Sign on phone and Import image, and the unwind's Escape then CLOSES the modal, so
`clearSignature` and `cancelSignature` are found hidden (panel round 4 K12). The scenario `signature: draw → clear →
cancel` (renamed `signature: draw → full screen → exit → clear → cancel` on 2026-11-16, when row 11's PC half
added ⛶ and Exit full screen, which the crawl finds hidden the same way) reaches both on purpose and records each as its own control line through `control()`, so they count in
`Exercised N`; it draws first, so "the pad is empty after Clear" has a control. Measured: `var/claude/r4-3/sweep-ci2.log`
PASS clearSignature / cancelSignature, 59 of 144. **Removing it would leave the gate green at 57 of 144**, so its wiring
is pinned (row 8, panel round 5 K3): `tests/infra/qaSweepSignatureScenario.test.ts` (3) — the scenario is an ELEMENT of
the `scenarios` array, clicks and records both ids in that order, every picked scenario is run, and the deploy line
passes no `--no-scenarios`/`--scenario`. Text pins, not a run (driving it needs a served app). Sabotage, each restored
byte-exact (`var/claude/pp-row8/sab-k3-*.log`): defined beside the array → 2; Cancel not clicked → 1; `control()`
not recording → 1; `s.run` dropped from the loop → 1; `--no-scenarios` in deploy.yml → 1.

**The cause is the product, not the driver.** `modalBinder.ts` registers the export flyout with
`closeWhen: 'any-click'`, and each file-menu item removes `.open` from its wrap in its own handler — so
the app shuts the container as soon as one child is used and every later sibling is legitimately hidden.
Only re-opening the toggle once per child could reach them. **Four shapes of that were built and
measured; all lost coverage overall** against the 2026-07-31 baseline `150 checks / 112 pass / 0 warn / 36 skip`. `scripts/qa-sweep.mjs` records
`145 / 107 / 0 / 36` for the same day and the same flag: two runs, both from `5170c27`, neither log kept, and
which one the attempts below were measured against was not recorded. Each total also counts its A11Y /
ACCEPT lines, which is why pass + skip falls 2 short in both:

| attempt | checks | pass | warn | skip |
|---|---|---|---|---|
| unwind only when something was revealed | 143 | 81 | 30 | 30 |
| re-click any parent when a sibling went hidden | 107 | 54 | 38 | 13 (+1 FAIL) |
| re-click flyout/menu toggles only | 132 | 78 | 33 | 21 |
| separate post-crawl container pass | 170 | 112 | 0 | 55 (+1 FAIL; a variant hung 15 min) |

A hidden-SKIP and a `blocked by` WARN are **the same phenomenon** — a container in the way — so trading
one for the other buys nothing and costs stability. The numbers live in `exercise()`; do not re-attempt
without beating them. Two traps found along the way, both worth knowing: `unwind()` inspects only the
**page centre**, so it is structurally blind to a toolbar flyout (which is why a naive re-open *closed*
them); and `exercise()` marks a control `visited` **before** its visibility check, so a second pass that
guards on `visited` silently skips exactly the controls it exists to reach.

Two robustness fixes landed from this: `page.setDefaultTimeout(6_000)` after boot (Playwright's 30s
default made 40 covered undo-clicks in the scenario reset hang the run for **20 minutes** with no
output — in CI a job timeout, i.e. an unactionable red), and crash containment around the crawl (this
container's Chromium SIGSEGVs non-deterministically; it used to throw out of `main()` → exit 2, **no
report and no CI artifact**. Now it records the crash and still prints).

### A CRITICAL a11y rule the gates could barely see: `<label>` with no `for=` (2026-07-31)

`/pdf-qa-sweep` caught axe `select-name` (**critical** — a tier above the three `serious` rules fixed on
2026-07-29) on `#blankPageSize`/`#blankPagePosition`, and caught it **by luck**: the rule fires only
while a control is VISIBLE, so it needed a run that happened to leave `blankPageModal` open. The cause
was systemic — **16 controls** sat beside a bare `<label>` with no `for=`, i.e. a visible label with
**zero** programmatic association to the sibling it labels. Chrome's own computed name, before → after:
`combobox:` (nameless) → `combobox "Mode"`. Worse, `#batesPrefix` reported `textbox "ACME-"` — it was
falling back to its **placeholder**, so AT announced an example value as the field's name.

Fixed by adding `for=` to all 16 (pure markup, existing i18n keys, no new strings; the labels also
become click targets, which is a bonus not a risk — nothing in `src/` reads label structure).

**The gate is now static, because the live one cannot be trusted for this.** `tests/ui/indexHtmlA11y.test.ts`
enumerates **every** `input`/`select`/`textarea` rather than four hand-picked ids: zero unnamed
`<select>` (that rule is critical), plus a **declining allowlist** `UNNAMED_OK` for the remainder and a
third test that fails if an entry becomes stale — so a fixed control cannot be left in the list. Proven
non-vacuous: reverting `index.html` fails 2 of the 3 and names all 16.

**The remaining 8 were closed the same day, with ZERO new i18n keys** — and the measurement that made
that possible is the reusable lesson. They were **never axe violations**: accname falls back to
`placeholder`, then `title`, so Chrome computed a name for every one and axe reported nothing. The
defect was the *fragility* of that fallback, and `#pdfPasswordInput` is the proof — it announced its
placeholder `"Enter password…"` while a perfectly good `<label>Password</label>` sat unassociated
directly above it. **Do not budget new strings for this class before probing Chrome's computed name;
the keys the placeholders already reference are the keys you need.** Fixes: `for=` on the password
label; `role="group"` + `aria-labelledby` on the `signX/Y/W/H` and `blankPageW/H` rows so a bare `"X"`
is announced with its group label; `data-i18n-aria` reusing the existing placeholder/title keys.

`UNNAMED_OK` is therefore down to **5** — hidden file/colour inputs that exist only to be `.click()`ed
by a visible button. That is a coherent permanent category, not a backlog: axe skips hidden nodes and
no user can focus them.

### Live-app a11y: 3 serious WCAG rules fixed, and why the static gate missed them (2026-07-29)

`/pdf-qa-sweep` found three `serious` axe violations in the **running** app that
`tests/browser/a11y-axe.browser.test.ts` cannot see. That test injects `index.html`'s static body with
`<script>` stripped, so `main.ts` never runs: no document is loaded, so **no thumbnails are rendered
and the canvas region does not scroll**, and the elements that fail are either absent or `display:none`
(axe skips hidden nodes). It gates on zero critical/serious and passes truthfully — it just cannot
reach these. Keep both gates; they answer different questions. Fixes:

1. **`nested-interactive` (2 nodes) — the real defect.** `.thumb-item` carried `role="button"` +
   `tabindex="0"` while also containing the rotate / export / delete buttons: a control inside a
   control. Its hand-rolled Enter/Space competed with the children's, and a screen reader announced a
   button within a button. Now the tile is a plain div (drag surface + positioning context only) and
   the nav affordance is a real `<button class="thumb-nav">` wrapping the image. `.thumb-label` stays
   a **direct child of the tile** so its `position:absolute` keeps anchoring there. **The Enter/Space
   handler was DELETED, not moved** — a native button does activation *and* Space-scroll suppression
   for free, so keeping it would fire `onNavigate` twice per Enter. Post-delete focus restoration now
   targets `.thumb-nav`; focusing the tile would silently drop focus to `<body>`. Native activation is
   **verified live** (2026-07-29): focusing the page-2 `.thumb-nav` and pressing Enter moves the page
   indicator to 2. jsdom cannot show this — it does not synthesise click from keydown, and a synthetic
   `KeyboardEvent` never runs a default action — so the jsdom test asserts only the structural
   precondition (the control is a real `<button>`) and the behaviour is guarded by
   `tests/browser/thumbnail-activation.browser.test.ts` (real Enter/Space via `userEvent`, asserting
   `onNavigate` fires **exactly once**). That guard is proven non-vacuous: reintroducing the deleted
   keydown handler fails it with 2 calls.
2. **`color-contrast` (2 nodes).** `.btn-success` `#10b981` on white was **2.53:1** — and its
   `:hover` `#059669` was **3.77:1**, never measured because axe does not test hover. Now `#0a855b`
   (4.65) / `#087d55` (5.15). `.toolbar-label` `#64748b` on `#f0f4f8` was **4.3:1** → `#616a78`
   (4.95). Both are the *lightest* values clearing 4.5:1, so the visual delta is minimal. `#64748b`
   elsewhere sits on white (4.76:1) and is left alone.
3. **`scrollable-region-focusable` (1 node) — FIXED 2026-07-31, and the ruling below still stands.**
   The rule is satisfied by the region containing focusable **content**, not only by the region itself
   being focusable — so `#pdfCanvas` (which already had `role="img"` + an i18n aria-label) is now
   `tabindex="0"`, and `#canvasContainer` keeps its `tabindex="-1"`. Both halves are asserted in
   `tests/ui/indexHtmlA11y.test.ts`. Verified live with a document loaded: the violation is present
   before and absent after, and with the canvas focused ArrowDown genuinely scrolls the region
   (`scrollTop` 20 → 100) — the keyboard access the rule exists to protect, actually working.
   **`A11Y_ACCEPTED` in `scripts/qa-sweep.mjs` is now EMPTY**, so the deploy gate has zero accepted
   exceptions; keep it that way. The history below is kept because the trade-off it describes is real
   and someone will re-propose `tabindex="0"` on the landmark:
   `#canvasContainer` was briefly changed `tabindex="-1"` → `"0"` on 2026-07-29 to satisfy the rule.
   The developer ruled on 2026-07-30 to keep the strict skip-nav idiom (`-1`) instead, so the landmark
   stays out of the tab order and a keyboard user reaches the page content without an extra stop —
   **that ruling was never overturned and still holds.** For one day the violation was therefore left
   open and carried as the sole `A11Y_ACCEPTED` entry, reported as `ACCEPT` on every run rather than
   hidden. What resolved it was noticing the rule accepts focusable *content*, so the landmark and the
   rule were never actually in conflict — only the first fix attempt was. The lesson worth keeping:
   **when a gate and a ruling appear to collide, re-read the rule before accepting a hole in the
   gate.** Note the static test cannot see the rule either way — its DOM never scrolls.

**Do not "fix" a contrast report without checking `opacity` has reached 1.** axe reads *composited*
colour, so a control caught mid fade-in reports the blend over the toolbar: `#textModeBtn` at
opacity 0.508 measured `#6f787f` (4.49, FAIL) when its real background is `#6c757d` (4.69, PASS) —
8 phantom violations whose count drifted run to run with load timing. `scripts/qa-sweep.mjs` now waits
for `document.getAnimations()` to settle before running axe.

### Label in Name: an accessible name starts with the visible text — axe-core 4.14 (2026-11-10)

axe-core 4.14 raised `label-content-name-mismatch` (WCAG 2.5.3) to **serious**, so the static gate
(`a11y-axe.browser.test.ts`) went red on four buttons whose `data-i18n-title`, which `applyTranslations()`
copies into `aria-label`, did not contain the visible text: `#textModeBtn` "T Text" named "Add Text (T)",
`#signersBtn` "👥 Signers", `#fontSizeDownBtn` "A−", `#langGlobeBtn` "🌐 EN" named "Change language". A
speech-input user says what they see ("click Signers") and nothing answers. The titles now start with the visible
text in all three locales ("T Text — add text (T)", "Signers — approval signatures …", "A− — decrease font size").
**The leading "T" counts** — axe drops pictographs (👥, 🌐) but not a letter, so "Text — add text (T)" still fails
(measured with a one-off axe probe, 2026-11-10). The globe button's name is set in CODE, in `updateLangButtons()`
from `toolbar.langAria` ("Language: EN — change language"), because its visible text is the current language;
it runs after `applyTranslations()` at both call sites, and the tooltip keeps the plain title. The browser gate's
main-view passes run English (its opened-disclosure passes run en/fr/ar, below);
`tests/utils/i18nLabelInName.test.ts` checks all three locales and the globe name per
language (sabotage: dropping the `setAttribute` reds exactly that case). A new button whose visible text and
title differ needs the same shape.

**The gate was blind at desktop width — three more, same day.** The vitest browser iframe is 414 px wide, where the
toolbar hides its `.btn-label` text, so the axe gate had only ever audited the MOBILE toolbar; and the QA sweep, which
does run at 1440 px, runs axe with the `wcag2a`/`wcag2aa` tags only, while Label in Name is a WCAG 2.1 rule
(`wcag21a`). A per-locale probe at 1280 px found `#ocrBtn` ("OCR", named "Recognize text … (OCR)"), `#signBtn`
("e-Sign") and `#fontSizeUpBtn` ("A+") — "(OCR)" at the END of the name does not satisfy axe; the visible text must
lead. Fixed the same way ("OCR — recognize text …", "e-Sign — sign with … (PKCS#12)", "A+ — increase font size"),
and `a11y-axe.browser.test.ts` gained a **1280 px main-view pass** (red first on exactly those three nodes; it asserts
`innerWidth` took, so a resize that silently fails cannot make it vacuous). Measured after the fix: every WCAG 2.1 A/AA
rule clean in en/fr/ar at 414 and 1280 px on the MAIN VIEW with every flyout and panel closed (one-off probe with the
app CSS; the gate's main-view passes run English). `index.html`'s static
`title=` fallbacks were aligned with `en.json` for all six.

**Opened disclosures — the last seven, same day.** Nothing had audited an OPEN flyout or panel, nor any locale but
English (the QA sweep's one axe pass runs `wcag2a`/`wcag2aa` tags only; Label in Name is `wcag21a`). A probe that
opened every `.draw-flyout-wrap` and every `role="dialog"` (3 + 17) at 414 and 1280 px in en/fr/ar found zero
violations of any impact except Label in Name on seven buttons: `#editTextBtn` (1280 px), `#exportDocxBtn` "DOCX" /
`#exportMdBtn` "MD" named "Export as …", `#superscriptBtn` "x²" / `#subscriptBtn` "x₂", and the list buttons — whose
visible "• List" / "1. List" was **hard-coded English in the French and Arabic UI**. Titles now lead with the visible
text ("DOCX — export as Word document (beta)", "x² — superscript", "• Liste — liste à puces"), and the list word is a
`data-i18n="formatting.list"` span. (`docxToolbar.bulletList` is a different key — the DOCX editor's toolbar — and was
left alone.) **Run axe on `document`, never on the opened element**: scoped to the Text flyout, axe passed
`#editTextBtn` in Arabic that the document-wide run fails (measured). `a11y-axe.browser.test.ts` carries that pass as
six tests, one per width × locale — as one test the 120 axe runs took 30.8 s at load 8, past the 30 s `testTimeout`,
and the timed-out body kept opening dialogs under the next test (measured; do not merge them back). Each asserts the
disclosure is hidden before and RENDERED after opening (`checkVisibility()`), so a selector or class that stops
working cannot make it vacuous (sabotage: a no-op `open()` reds all six; one FR title reverted reds exactly the two fr
tests). `tests/utils/i18nLabelInName.test.ts` checks the seven from the real `index.html` in jsdom with a word-boundary
match — a plain `startsWith` accepted "List" as the start of "Liste à puces".

### The placement ghost floated above every dialog (2026-11-11)

The dashed box that follows the pointer in a placement mode (`PlacementManager.updatePlacementGhost`, bound to a
`document` `pointermove`) is `position:fixed; z-index:9999` — above the dialogs at 1000–9500, painted over the two at 9999 (same z-index, appended to
`body` after them), below the two at 10000. The ✍ modal opens IN `addSignature`
mode, so the box followed the pointer over the drawing pad, and with the phone pad (step 5a) over the QR code a phone
has to scan. Measured on the build made before the fix, real Chrome: pointer on the pad → `shown at 472,432`; Text mode,
pointer on the page, then the `S` key with the pointer still → the stale "T" box stayed above the modal. Found by
READING the acceptance screenshots: the driver's criteria (axe, console, geometry) were all green.

Two sites, one cause. `updatePlacementGhost` hides the box while the pointer's target is inside `[role="dialog"]`
(the backdrop IS the dialog element, hence `closest`), and `ToolModeService.setMode` hides it when entering
`addSignature` opens the modal — not when the mode is armed with `suppressSignatureModal` (after Save the box must
show: that is the placement). Guards: `tests/ui/placementGhost.test.ts` (5, on the real `#signatureModal` markup) and
two cases in `tests/core/toolModeService.test.ts`. Sabotage: predicate false → 4; predicate true → 3 (the control);
the hide removed → 1; the hide made unconditional for `addSignature` → 1. After the fix, same drive: hidden over the
pad, over the QR and after `S`; shown again on the page after Save.

**Bound:** the hide at OPEN time covers the ✍ modal only (the one dialog a placement mode opens). A ghost already on
screen when ANY OTHER dialog opens from the keyboard stays where it was until the pointer moves; then the pointer rule
hides it.

### Mobile thumbnail controls = a single ⋮ action menu (F2b, 2026-06-26)

> **[Superseded on phones 2026-12-22]** by the Pages sheet — § "The phone layout is a shell over the desktop buttons".
> The ⋮ popup below is still what a narrow window without the shell and a large touch tablet get.

The per-thumbnail controls
(↺↻ rotate / 📄🖼 export / × delete) reveal on `:hover` on **desktop only**. On `≤640px` a 50×74px tile
can't host five 44px touch targets, so the media query in `pdf-layers.css` **hides** `.thumb-rotate`/
`.thumb-dl`/`.thumb-delete` (they stay in the DOM — desktop uses them) and **shows** a single `.thumb-more`
⋮ button that opens `_openActionMenu` — a body-anchored popup (`.thumb-action-menu` / `.thumb-action-menu-item`,
≥44px rows) with Rotate L/R, Export PDF, Export image (→ the existing format submenu), Delete. Both popups
share ONE open-menu state (`_openMenu`/`_closeMenu`/`_onMenu*`) and the shared `_positionMenu(menu, anchor)`,
which **flips the menu upward** when there's no room below (the thumbnail strip sits at the viewport bottom,
so it almost always opens up) + clamps horizontally. Guarded by the F2b jsdom tests in
`tests/ui/pageThumbnailPanel.test.ts` (wiring) + live @375px evidence (`qa-shots/f2b/`: overlays `display:none`,
rows measured 44px, menu fully in-viewport). i18n: one new key `thumbnail.moreActions` (ar reviewed 2026-07-30);
row labels reuse the existing `thumbnail.*` keys.

### Watermark renders LIVE on the editor canvas (2026-06-25)

The watermark was historically
export-only (only `exportPreviewPanel` called `drawWatermark`), so enabling it showed *nothing*
while editing — read as "watermark not working." `PageRenderPipeline._renderWatermarkOverlay()`
now paints it onto a dedicated `#watermarkOverlay` canvas (z-index 1, pointer-events none, NOT the
pdf.js page canvas — keeps true-edit colour sampling / thumbnails clean), removed+recreated every
`renderCurrentPage`; `WatermarkPanel.apply()` re-renders so toggling is immediate. **De-dup
invariant**: the export-preview ghost draws its OWN watermark, so `_renderWatermarkOverlay` SKIPS
when `exportPreviewOpen`, `ExportPreviewPanel.show()` removes the live overlay, and `hide()`
re-renders to restore it — exactly one watermark in every mode (guarded by
`tests/core/pageRenderPipeline.test.ts` + `tests/ui/exportPreviewPanel.test.ts` +
`tests/browser/watermark-live.browser.test.ts`). The export draws its own copy (`drawWatermark` in
`buildPageOverlays`, no double-bake). **Density is now 1–10 (0.5 steps),
font-size max 400** (angle ±180 and opacity 1–100 were already full); since 2026-12-22 the editor and
the export place their copies with one shared function, `watermarkTiles` in `src/utils/watermarkDensity.ts`, on the page
as the reader sees it; the spacing and the tilt of an exported watermark changed with it, to match the editor. `apply()`/`_updatePreview()`
parse density with `parseFloat` (NOT `parseInt`, which truncated 1.5→1).

### `renderElements()` destroys and recreates every element DOM node

> **[Re-checked 2026-09-28]** `renderElements()` was removed in `a49a6d8`; the behaviour below holds in `rebuildElementLayer()` (`src/ui/elementLayerRenderer.ts`), and `rerenderElement()` replaces a single node the same way.

On each call.
Focus-restoration hacks depend on this; keyed identity is NOT preserved.

### File System Access save (#54)

`src/utils/fileSystemAccess.ts` (`pickSaveTarget`/
`writeToHandle`; the unused `canUseFsSave` probe was deleted by limits row 11, local types — the API is absent from some `lib.dom` versions, so no dep). `downloadPDF`
uses the native Save dialog on Chromium. **Non-obvious: `showSaveFilePicker` needs *transient user
activation*** — an `await` (e.g. PDF assembly) can outlive it, so the picker MUST be acquired BEFORE the
slow work (`pickSaveTarget` is called first in `downloadPDF`, then assemble, then `writeToHandle`).
Cancel (AbortError) → silent no-op; any non-abort failure → anchor-download fallback (progressive
enhancement). The picker is now used by **all the major byte exports** — `downloadPDF`,
`downloadPage`/`downloadPageRange`, `downloadFlattened`, `sanitizeAndDownload`, `compressAndDownload`,
`exportTableCsv`, `downloadPageAsImage`, **and `exportAsDocx`** (each calls `pickSaveTarget` FIRST, before
the heavy assembly, to stay within the transient-activation window). Only `exportAsMarkdown`/TXT and the
XFDF export stay plain `_downloadBlob`. **Automation note:** the native Save dialog can't be driven by
Playwright — to capture a download in a browser test, `delete window.showSaveFilePicker` to force the
anchor-download fallback. Open-via-picker + recent files SHIPPED 2026-09-04 — see § "Open via the native picker + recent files (#54b)".

### Closing a document never released its pdf.js documents — QUAL-1 (review 2026-10-07, fixed 2026-10-08)

`resetDocumentModel()` (close, open, a failed session restore) swapped in a new `DocumentModel` and dropped the old one
with every source's pdf.js document still loaded — one worker transport per document opened, for the rest of the
session. It now releases them (`loadingTask.destroy()`; pdf.js v6 has no `PDFDocumentProxy.destroy()`). The release is
one line; what makes it safe is the order around it and three readers that can still hold a released document.

- **Measured in Chrome first:** a release cancels what is in flight — `page.render` rejects with
  `RenderingCancelledException: Rendering cancelled, page 1`, and `getPage` on a released document THROWS SYNCHRONOUSLY
  (`TypeError … reading 'sendWithPromise'`). Before this change none of that could happen, so every reader below was
  written without a catch, and several are fired with `void`.
- **The order in `resetDocumentModel`:** advance the render epoch, swap the model, `renderer.setModel`, THEN release.
  The release comes last because the model swap is the predicate the readers test; the epoch advance makes an
  in-flight pipeline run stop painting at its next check.
- **What is released:** `DocumentModel.heldDocuments()` — the live sources AND every source garbage-collected from
  `sourcePdfs` when its last page was deleted (`_collected`, the pdf.js document only, not the bytes). Walking only
  the live sources missed those for good: `DeletePageCmd` keeps the source for undo and has no `dispose()`, so not
  even a close reached it (M2 panel round 1). A set, so a source restored by undo is released once.
- **Each reader drops a failure only when its document is provably gone, and rethrows otherwise** — the controls in the
  tests are what keep this from being a swallow:
  - `PDFRenderer._renderPdfPage` / `generateThumbnail` — `_isStale(doc)`: a model is set and none of its sources holds
    the document. With no model (the legacy path) nothing is stale. A dropped render falls through to a queued page —
    a `return` in that catch would orphan the queued promise (mutant M9 hangs the queued-render test). A REAL failure
    is held until the queued page has run, then rethrown: rethrowing straight out of the catch skipped the queue, so
    the queued render never ran and its promise never settled (pre-existing, found by the M2 panel). And the queued
    render settles ITS OWN caller (`_pendingSettle`, resolve AND reject): with only a resolve kept, a queued render's
    failure was thrown out of the earlier caller's frame while the queued caller was told it succeeded — and the
    pipeline, seeing the earlier run's model replaced, dropped it, so a newly opened document's failed first render
    painted its text layer over a canvas that never rendered, with no error (round 2).
  - `PageRenderPipeline.renderCurrentPage` — `this._ctx.documentModel` is no longer the model the run started on.
    **Not "the run was superseded"** (round 0 used the epoch, and the M2 panel's P1 refuted it): every page flip and
    zoom advances the same epoch, so that predicate swallowed a real render failure on a document still open whenever
    the user moved on. Its page reads (form fields, text layer, crop frame) read the CURRENT model, so after a reset
    they see the empty one; only a read already in flight on the old document can reject.
  - `FindBarController.search` — `this._ctx.documentModel` is no longer the model the search started on. The search
    manager cannot test this itself: its own generation is not advanced by a close, and it holds the OLD model object,
    which still lists the released document.
- **The renderer's legacy `pdfDoc` is cleared too.** Both open paths point it at the live document, and with an empty
  model `computeFitScale` falls back to it — and the fit button stays enabled after a close [Verified: `uiController.ts`
  `enableUI` is the only write to `fitBtn.disabled` in `src/`, and it writes `false`]. Left set, a click on it
  after a close reached the released document and toasted `renderFailed`.
- **Not guarded, by choice:** a user-started read that is a single `getPage` (crop geometry, signature placement, page
  rotation, true edit) would need a close to land inside it. Text exports and OCR in flight at a close fail through
  their own catches; a PDF export reads the bytes, not pdf.js, so it finishes and saves the closed document. Disclosed
  in `KNOWN_ISSUES.md` § "From QUAL-1".
- **Released at close, not at delete:** a source whose last page is deleted is kept (the delete can be undone, and
  releasing it at once needs ownership counting across the model and the history) and released by the reset.
  Undoable source edits are released by `ReplaceSourcePdfBytesCmd.dispose()` as before.
- **Certified in two halves — not end to end.** `tests/core/releasedDocument.test.ts` drives `resetDocumentModel`
  with FAKE documents (a spy `loadingTask.destroy`); `tests/browser/document-release.browser.test.ts` releases REAL
  pdf.js documents by calling `loadingTask.destroy()` itself, never through `resetDocumentModel`, the pipeline or
  the find bar. The halves meet at one interface. The QA sweep does not reach File › Close (`fileMenuClose` is in its
  "not exercised" list), so it is no witness either. **End-to-end evidence is a throwaway Playwright drive, not a
  test** (2026-10-08): the real app under `vite`, a 3-page 12000-op PDF, eight open → act → File › Close cycles, the
  action (zoom, page flip, a running search, nothing) and the close confirm fired in ONE tick so the release lands
  mid-work, then fit-to-width with nothing open. Fixed tree (M2 frozen commit, `src/` clean, both recorded in the
  drive's output): 0 page errors, 0 console errors, live Web Workers 2, 2, 2, 2, 4, 4, 2, 2, 2 — a brief 4 in the
  two search cycles that is gone by the next, no growth (an earlier run on the round-1 tree was flat at 2; the bump
  is most likely a release finishing late at load 28 [Inferred]). The same drive on the pre-QUAL-1 commit: 0 errors, workers growing over the eight cycles (3, 6, 5, 6, 7, 8,
  9, 10, then 8 after the fit) — the leak itself [Verified: both runs, `page.workers().length` after each cycle; the
  drive records the commit and a clean `src/` it ran against].
- Guards: `tests/core/releasedDocument.test.ts` (17, jsdom), `tests/browser/document-release.browser.test.ts` (4, real
  pdf.js), two cases in `tests/ui/findBarController.test.ts`. Sabotage: predicate removed / always-stale / epoch advance
  removed / release removed / release moved before `setModel` / the catch returning / `pdfDoc` kept; round 1: the
  pipeline back on the epoch / always swallowing / the renderer rethrowing from the catch / the collected documents
  left out / the live ones released twice; round 2: the queued render's failure sent to the earlier caller — each
  reds its own case.

### Undoing an Insert pages and redoing it added nothing — AddPagesCmd (M2 review, fixed 2026-10-08)

`AddPagesCmd.undo` deletes the pages it added, and deleting the last page of a source garbage-collects the source
from `sourcePdfs`. The redo re-ran `addPagesFrom`, which returns `[]` for a missing source — so Insert pages → Ctrl+Z
→ Ctrl+Y silently added nothing (reproduced by the milestone-2 completeness reviewer on the real model; pre-existing).
The redo now puts the source back and restores the SAME page objects at the same positions: a later command on the
redo stack (an annotation placed on an inserted page) names those page ids, so re-adding fresh pages would orphan it.
Guards: two cases in `tests/core/historyManagerCommands.test.ts` (the same ids and the same source document come back;
the order is kept behind a page that was there before). Red first: `[]` and the blank page alone.

**`InsertBlankPageCmd` had the same shape (M2R3-3, M2 panel round 3; fixed 2026-10-17).** Its redo re-ran
`addBlankPage`, which mints a new id each time, so a later redo naming the inserted page (an annotation, a rotation, a
crop) found nothing. The redo now restores the SAME page object at the index it was first inserted at. Guard: the
`InsertBlankPageCmd` case in `tests/core/historyManagerCommands.test.ts` (same ids and order, same object, current page).
Red first: a fresh id at index 1.

### The privacy page's storage list is pinned to the code (phone-signature-pad row 8, panel round 5 S2, 2026-11-15)

`public/privacy.html` says it lists everything the app stores, and twice a key or store shipped unlisted (PP4-S2: the
`recent` IndexedDB store and `pdfturbo_toolbar_order`, which goes through the `ILayoutStorage` wrapper whose key is a
PARAMETER). `tests/infra/privacyStorageKeys.test.ts` (7) reads the code's own constants — every `localStorage` /
`sessionStorage` `setItem` key in `src/**/*.ts` and in the inline scripts of `index.html`, `pad.html` and
`public/*.html`, every `save()` key called on a receiver named `…storage`/`…Storage` in a file importing `layoutStorage` (a
receiver named otherwise is a bound), every `createObjectStore` name — and requires
each in EACH language block (`main > div.lc-en|fr|ar`; the header's title carries `.lc-xx` too): a key as a `<code>`
under the `<li>` whose first child is `<strong>localStorage</strong>` or `<strong>sessionStorage</strong>` (the right
kind), a store as `<li data-storage="…">` (invisible markers, added for this; the page names stores in prose). Both
ways: a `<code>` there that nothing writes fails too. A key that is not a literal or a single `const`, and any
storage access other than the four calls, makes the scan THROW rather than miss it. Bound, hand-listed: what
LIBRARIES store — i18next's `i18nextLng` (tied to `caches: ['localStorage']` in `i18n.ts` by a case), tesseract's OCR
data and workbox's expiration list (IndexedDB) and precache (Cache Storage). Reads alone are not storage
(`pdfturbo.feature.*` is a developer override nothing writes). Sabotage on the real files, each restored byte-exact
(`var/claude/pp-row8/sab-s2-*.log`): a new object store, the wrapper's key renamed, one `<code>` dropped from the
Arabic block only, the session flag written to localStorage — each red with its own message.

### The phone layout is a shell over the desktop buttons (mobile-editor-layout step 4, 2026-12-22)

`src/ui/phone/phoneShell.ts` builds a top bar, a dock, a format strip and bottom sheets whose controls `click()` the
EXISTING desktop buttons, so ids, handlers, flags and undo are shared and the desktop markup is untouched. Measured on
the build before it: 51 px of a 700 px screen left for the page, 31 controls under 44 px, and in landscape the desktop
toolbars with 14 px page buttons.

- **One predicate**, `src/utils/compactViewport.ts` (≤ 640 px, or `pointer: coarse` up to 960 px), and code that sizes the page
  asks `isPhoneUi()` (the class on `<html>`), never the media query. No height test: the on-screen keyboard changes the
  height, and a layout that flips destroys the field being typed in.
- **A new toolbar control must get a place on the phone** (`DOCK`, `TOOLS`, `MENU`) or a reason in `NOT_ON_PHONE`:
  `tests/ui/phone/phoneShell.test.ts` enumerates the real `index.html` and fails otherwise.
- **`borrow()` MOVES desktop nodes** (format group, crop fields, page strip, recent files) and gives them back on leave;
  the test compares the whole body before and after. Never clone one: ids and listeners would be doubled.
- **A sheet opens, and a row clicks, inside the tap** — a file picker or a save dialog needs the user's gesture. A
  `queueMicrotask` around it broke focus and is gone.
- **Picking a tool lets go of the selection first**, or the next colour recolours the old element.
- **Page changes refit on the phone only** (`refitAfterPageChange`): it returns `undefined` on the desktop so
  `onPageStructureChange` gains no tick there.
- **A touch tablet too wide for the shell** keeps the desktop layout; `@media (pointer: coarse)` in `pdf-layers.css` hides
  the 14 px hover buttons there — at opacity 0 they still took the tap, so touching a page picture could rotate it.
- **The gate:** `scripts/qa-phone-pass.mjs`, run by `qa:sweep` (`--phone-only` for it alone, ~20 s): four phone screens by
  touch, each state measured (page share, fit, targets, overflow, console, axe WCAG 2.1), Chrome's installability answer,
  and the page drawn on an older browser (`toolchain.md` § "pdf.js ships its legacy build"). On the build before this
  change the installability and older-browser checks fail, and no phone run gets past the start screen.
- Desktop proof: 10 states at 1280 px (en, ar) pixel-compared before/after; 8 identical, the 2 with a new text box
  differ by the two fixes in the CHANGELOG only.
- **Bounds:** emulated phones (Chromium), never a real one; no Safari run. The Word editor was left out until 2026-12-22 (28 px
  buttons, under half the screen for its text): the phone pass now opens it, so a dialog the menu offers is measured too.

### The sweep's own three false greens — it now fails closed (whole-app audit, 2026-12-22)

`scripts/qa-sweep.mjs` recorded `WARN`, exit 0, when axe-core was missing or `axe.run` threw; ran the `wcag2a`/`wcag2aa`
tags only under a "WCAG 2.1 AA" label (the paragraphs above about « the QA sweep's one axe pass » describe that state);
and passed an export scenario that saved no file. Now a missing or broken audit is a FAIL (`--no-a11y` is the way to
leave it out), both tag sets run, a failing rule names its elements, each Download waits for the file and reads its first
bytes, one scenario saves a file from six of the export menu's buttons (never reached by the crawl), and the four
information pages are opened and audited in three languages. The first run found four contrast failures, a missing icon and
two Label-in-Name buttons in the find bar, all fixed the same day. **XFDF writes elements only: pen strokes are not in it**, so
that scenario draws a highlight. Wiring pinned by `tests/infra/qaSweepFailsClosed.test.ts`.
Same day: every row of the help table is pressed for real (the rows are read from the dialog, so a new shortcut without a
check fails; sabotage: K dead and Shift = 5 px were both reported), and the built app is reloaded and draws a PDF with the
network off (sabotage: no `.js` in the precache reds it). A key sent within one frame of closing a dialog goes to its hidden
field: wait for the focus to leave.

### The page canvas holds the SCREEN's pixels, and `canvas.width` is no longer a size (2026-12-22)

On a phone (3 screen pixels per CSS pixel) the page was drawn at one and stretched: blurred text. `sizePageCanvas()`
(`src/utils/pageCanvas.ts`) now gives it `devicePixelRatio` canvas pixels per CSS pixel and fixes its CSS size; a cap (16.7
Mpx, 5.2 on a phone) lowers the ratio when zoomed in, never below 1. **So `canvas.width` is a pixel count only.** Code that
wants the page's size on screen reads `cssSize(canvas)`; code that reads or paints pixels multiplies by `canvasRatio(canvas)`;
a layer over the page (ink, watermark, preview) is sized by `matchPageCanvas()`, which also sets its context to CSS pixels.
Readers changed: drag/resize clamp, export preview, ink layer, live watermark, the true-edit colour sampling. At a ratio of 1
the bitmap is what it was. The export never reads this canvas. Pinned by `tests/browser/sharp-page.browser.test.ts`, every
case at 1 and 2 (sabotage: a pixel count as the clamp, or an unscaled sample, reds its case). Not done: a window moved to a
screen of another density keeps its old sharpness until the next render.

### Two fingers zoom the document in EVERY mode — in select mode they zoomed the browser's page (2026-12-22)

`DrawingHandler`'s pinch heard only the canvas. In select mode the text layer lies over it, so the browser took the gesture
and zoomed its own page 3.5 times: the toolbars left the screen. The container now listens in the CAPTURE phase
(`navigationBinder`): `trackPointer()` counts touches, the second one starts the pinch, stops there, and ends whatever the
first had begun (stroke, eraser, element drag). `.canvas-container` has `touch-action: pan-x pan-y` so one finger scrolls and
the browser never pinches there, and a non-passive `touchmove` with two touches is refused, or the browser would take it for
a scroll and cancel both pointers. The browser's own zoom still works on the bars. Measured with real touch events in all
eight modes; the QA sweep's phone pass repeats it while viewing and while drawing, on four phones.

### Undo keeps every step, and a page stays the page in view (whole-app audit, 2026-12-22)

- A page delete or restore keeps the page in view: the index shift lives in DocumentModel.deletePage/restorePage.
- Zero pages is reachable only by undoing the first blank page: syncEmptyState runs in onPageStructureChange;
  SessionManager clears the stored copy only when _stored, otherwise an autosave at start-up would erase the session
  the restore dialog is asking about.
- **An element's `render()` never writes its own text.** The layer's input handler
  (`UndoRedoController.handleTextInput`) owns that write, because it must read the text as it was before the edit. A
  listener in the element runs first and made 'before' equal 'after': a paste-over was not undoable.
- **`HistoryManager.execute`, `record` and `clear` settle pending typing and form fills first** (`setPendingEdits`),
  so steps keep the order the user made them in and a fill cut short by a close is not a step of the next document.
  Settling also autosaves, because it cancels the idle that would have saved.
- **An empty text box is removed through `HistoryManager.removeEmptyBox`, never by a bare splice and never as a step
  of its own.** Never typed into: its Add and its own formatting steps leave the undo stack. Otherwise the removal is
  folded into the newest step. With a redo waiting, the next redo step first puts the box back. `_stepsWithoutUntyped`
  lists the only command kinds that hold no position in the element list (Add, MoveResize, RotateElement, TextEdit); a
  new command kind is refused there, which is the safe side. Add one only if it stores no index.
- **A blank page is turned by swapping its `blankWidth`/`blankHeight` (`TurnBlankPageCmd`), never by `rotation`.** Its
  crop turns with it.
- **A live control (colour picker, slider) is one step per drag** (`FormattingService._recordLive`, 500 ms, same
  element and property).
- **`PDFRenderer` has one queue for PDF and blank pages.** A queued blank page is dropped when the model changed while
  it waited; a PDF page fails on its released document instead.
- **`ReplaceSourcePdfBytesCmd.dispose` releases one document only**: `before` when applied, `after` when undone.
  Consecutive edits share a document.
- Guards: `tests/core/appUndoIntegrity.test.ts`, `tests/core/appPageCommands.test.ts` (the real app booted in jsdom by
  `tests/core/_bootApp.ts`), `tests/browser/blank-page-render.browser.test.ts`.

### The burn no longer depends on the source page, and one export path (whole-app audit, 2026-12-22)

- `densitySpacingFactor` is gone. `watermarkTiles` in src/utils/watermarkDensity.ts is the one spacing function for
  editor, preview and file; "byte-stable at integer densities" no longer holds, on purpose. pdf-lib rotates
  counter-clockwise, canvas clockwise: the file uses totalRot - angle. Guard:
  tests/browser/watermark-export-parity.browser.test.ts.
- `rasterizePageWithRedactions` and _applyOverlaysToPage each gained a last optional parameter 'flattened'. A merge that
  drops it reopens the leak silently; redaction-flattened-fields.browser.test.ts goes red if that happens.

### What the export draws now matches the editor (whole-app audit, 2026-12-22)

- Toast queue: a less serious toast waits instead of wiping a visible warning or error; a second, different warning
  queues; only the latest waiting info is kept.

### An in-place edit keeps the rest of the page as it was (whole-app audit, 2026-12-22)

- Find builds a match box in PDF space along the item's baseline, then maps the corners through the viewport. The text
  cache is cleared in the source-edit command's onUpdate, so undo and redo are covered.
- Phone format strip: during a true edit nothing is selected, so the strip also shows when a body > .true-edit-input
  exists. The shell watches the body's children for that class only; a test shell left running reacts to any wider
  watch.
- Find: findBarController.refresh() runs from _applySourcePdfEdit's onUpdate (edit, undo, redo), after the index cache
  is cleared.

### Shortcuts, rotation, restore and thumbnails (whole-app audit, 2026-12-22)

- Rotate left was clockwise: page rotation is a PDF rotation, so a POSITIVE quarter turn is clockwise as seen. Every
  rotate control uses TURN_LEFT / TURN_RIGHT in pageThumbnailPanel.ts. The unit test pinned the wrong sign; the guard
  is thumbnail-rotate-direction.browser.test.ts, which reads a pdf.js viewport and pixels.
- Shortcuts stop at editable areas and open dialogs: the global keydown handler matched input/textarea/select only,
  but the Word editor's page is a contenteditable DIV. It now also stops when any role="dialog" has a computed display
  other than none, so a new dialog needs role="dialog" and must be display:none when closed. Guard:
  keyboard-shortcuts-app.browser.test.ts, on the real index.html.
- Arrow-key nudges are one undo step per run: InteractionHandler.nudge extends the recorded MoveResizeCmd's `after` in
  place. A run ends on a 500 ms pause (unless the key is held), another element, an undo, or the element no longer
  being where the last nudge left it.
- A thumbnail remembers what it was drawn from: PageThumbnailPanel compares a one-level snapshot of the page's
  elements and strokes (setOverlaySource) after every autosave() and redraws only pages that differ. So a mutation
  that skips autosave() also leaves the thumbnail stale. invalidateThumb drops an image still being drawn;
  invalidateAll does not.
- A turned element's DOM rect is its turned box: never derive el.x/el.y from getBoundingClientRect(). Measure from the
  canvas rect and x/y times zoom, and clamp with the turned extents. The export preview lies over an already turned
  canvas, so it uses the element layer's placement, not transformPoint.
- Restoring a locked PDF asks again: the password is in memory only, with the unlocked copy (`export.md` § "A locked PDF is
  unlocked once"), and is never stored; the saved bytes stay encrypted. Cancelling keeps the saved session.
- `DocumentLoader._discardDocument()` is the one list for close, open-over and failed restore. It returns whether a
  Lock PDF password went with the document, and the caller says `toast.pdfLockRemoved` last, because there is one
  toast element. `resetDocumentModel()` also calls `UndoRedoController.dropPendingEdits()`: an edit inside its 500 ms
  idle otherwise became the next document's first undo step.

### A turned box is resized along its own sides (2026-12-22)
- `InteractionHandler.resize` turns the pointer's movement into the box's own axes, then moves x/y so the corner across from the handle stays: a turned element is drawn about its centre, so changing width/height alone moves every corner. At 0 degrees x/y do not change.
- Page limits are four inequalities on the size, one per edge (`_resizeLimits`), each with weights >= 0, so shrinking for one never breaks another. The ones on a single side are applied first. Past an edge the corner goes to the nearest allowed point.
- Turning an element is not stopped at the page edge, so a corner can already be outside: the limit is then the size it has, never less. A strict limit would collapse it to 5 px on the first move.
- The handle stays on the physical right in Arabic too (`right`, not `inset-inline-end`).
- Guard: tests/browser/rotated-element.browser.test.ts, real mouse, ltr and rtl.

### Extract pages refuses a list it cannot read in full (2026-12-22)
- `unreadablePageParts` is asked before `parsePageRange`; both read the list through `readParts`, so they cannot disagree. The dialog stays open and `toast.extractUnreadable` names the parts as typed. The key uses `{{- parts}}` (unescaped): safe only because the toast writes textContent.
- Two numbers with only a space between them are unreadable, not one number. Pages the document lacks are still left out without a message.

### The text layer turns with the page, and a hidden canvas keeps its place (whole-app audit, 2026-12-22)

- pdf.js lays a turned page's text out unturned and sets `data-main-rotation`; its viewer's CSS, which the app does not load,
  does the turning. The three rules live in `pdf-layers.css`. Code that reads spans as lines (Arabic copy and order) measures
  through `unturned()` in `textLayer.ts`.
- Text, fields and watermark are placed from the canvas's `offsetLeft`/`offsetTop`, which are 0 under `display: none`. A phone
  hides the canvas with `visibility` until a document is open, because a restored session is drawn before the shell knows.
- A placed comment gets the focus, as a text box does; without it the first letters typed ran as tool shortcuts.
- `input[type="file"] { display: none }` hides every file field that a button opens; `#signCertInput` has no button and is shown.
- Closing a document scrolls `.canvas-container` to 0,0. The start screen is laid over it, so on a phone it was off the screen
  after a scrolled document.
- Finger sizes for a tablet, which keeps the desktop layout, are the `(pointer: coarse)` block at the end of `modals.css`; the
  phone's are in `phone.css`.

### Eraser and saved session (ruled 2026-12-22)

- The eraser skips `redaction` elements. The eraser and the ink layer each record a step for one swipe; `navigationBinder`
  joins them (`HistoryManager.joinNewestTwo`).
- `infra/sessionLock.ts`: the first tab holds a Web Lock for its life. `saveState`, `loadState` and `clearState` do nothing in
  any other tab, so a new path to the store is covered without asking. A second tab never takes over: it would replace the
  first one's saved work. The warning comes from `SessionManager`, once per document. In a test, "another tab" is an iframe that
  loads the modules (`two-tabs.browser.test.ts`); `vi.resetModules` does not give a browser test a second copy.

### Placing and editing with the keyboard (evidence-8, ruled 2026-12-22)

- Enter is handled in `keyboardBinder` (`handleEnter`): with a tool on it places the item (`DrawingHandler.placeInView`, sizes in
  `KEYBOARD_BOX`; a tool not listed needs a pointer), else it acts on the focused `.pdf-element`: select, then edit. A
  focused button keeps its own Enter, but for the button of the tool that is on: the focus is still there after pressing it.
- `rebuildElementLayer()` puts the focus back on the item that had it; every arrow key redraws the layer. Escape from an
  item's text returns to the item.
- `commitPlacement` arms `_skipNextClick` for the click that ends a drag. A key has none: `placeInView` consumes it.
- `public/accessibility.html` lists what works and what needs a pointer, in three languages. Change it with the behaviour.
- A row added to the help table needs a check in `scripts/qa-sweep.mjs`, which presses every row.
- In a browser test, `boot()` now ends the earlier app's `document`/`window` listeners, so a second boot can be driven with keys.
