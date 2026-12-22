# CLAUDE.md — PDFturbo

Client-side PDF editor (edit, annotate, sign, fill, redact, export) running 100% in the
browser — no backend, nothing uploaded. TypeScript + Vite + PWA, deployed to GitHub Pages.
Stack: pdfjs-dist (rendering), @cantoo/pdf-lib (export/encryption), i18next (EN/FR/AR with
RTL), IndexedDB (session persistence), bwip-js + qr-code-styling (barcode/QR tool).

## Routing

Work here is handled with the **global reasoning framework** (`~/.claude/CLAUDE.md`) — the 8-phase
workflow, the four-dimension Completion Gate, evidence grades, the anti-bandaid gate. That framework
is the developer's own persistent install; this repo never writes it — the container-era
`scripts/claude-bootstrap/` reinstaller was removed 2026-08-18. On any conflict, **this file wins**.

The repo carries exactly THREE skills, all repo-specific by name and content (global-is-reference
ruling, 2026-08-18 — a repo may not duplicate anything that exists in `~/.claude/`):
`/pdf-ask-human` (this repo's additions to the global question protocol), `/pdf-lenses` (the mandatory
review dimensions + sleuth lens K), and `/pdf-qa-sweep` (the whole-app QA driver). Every other
skill — `/sweep`, `/sleuth`, `/inspect`, `/gaps`, `/forge`, `/cross-check`, `/converge`,
`/pre-commit`, `/aggregate-findings`, `/handoff`, `/retrospective`, `/expanding-context` — comes
from the developer's global install. **Before running ANY of those global review skills here, load
`/pdf-lenses` first**: it carries the pdfturbo dimensions, lens K and the repo conventions (reports
under `var/claude/`, non-blocking closes, project scope only) that the deleted repo-local copies
used to enforce. Reviewer agents stay in `.claude/agents/` (read in place, nothing is installed).

## Questions — `AskUserQuestion`, sparingly

Questions to the developer use the **`AskUserQuestion` tool**, per the global framework: options with
the recommended one FIRST (labelled, with its reason) and a visible *"none of these / challenge the
premise"* escape. Protocol: the global `/ask-human` skill, § "Question quality"; this repo's
additions (mandatory cases, a worked example): `.claude/skills/pdf-ask-human/SKILL.md`.

**Mode — the global `~/.claude/CLAUDE.md` § Mode decides what stops** (developer rulings 2026-09-27).
This file does not assert which mode this tree is in (developer ruling 2026-10-17): the global
resolver does, and the SessionStart banner (`▸ MODE: …`) and `/next` show it live — the developer sets
it with `/gates-bypass`. In autonomous mode: announce the task size and the plan, then build it; an
ambiguity is settled by the global policy (the recommended option, or the confident-pick rule when
`cf` is on) and logged as `ASSUMED (review)` in the plan's Decisions Log. Phase markers, evidence
grades and the Rule 6 table show in both modes (output parity). In every mode, still stop for the
cases in § "When a question is mandatory here" of that skill — a change that would weaken a documented
invariant or a declared ceiling, a `SCHEMA_VERSION` bump — and for a destructive step.

## Certification ladder — per-task gates and the milestone panel

`advisor()` **is available on this machine** and is the FIRST rung: call it
per the global framework, through `/certify`. The panel of record is the set of **fresh-context,
read-only, adversarial reviewer subagents** in `.claude/agents/`. Three lenses, one agent each:

| Lens | Agent |
|---|---|
| correctness + regression | `export-fidelity-reviewer` |
| security + safety-promises | `safety-promises-reviewer` |
| completeness + blast-radius | `completeness-reviewer` |

Each reviewer **reads the actual diff, code and tests itself** — never certify from the author's
narrative — and is chartered to REFUTE, not approve. `/certify` runs the panel; `/pdf-lenses`
§ "Panel lenses" names the `subagent_type` per lens and the output contract (the agents return
findings, the orchestrator writes `var/claude/raw/`).

**Milestone: one three-lens panel on a frozen commit** (developer ruling 2026-10-08, replacing the
former MAXIMAL two-consecutive-clean-rounds tier): all three lenses, clean = zero findings; a finding
→ fix → re-round, cap 5 rounds → then ask via `AskUserQuestion` (never silently proceed). All three
lenses, always, because this repo's severe bugs have not been confined to one subsystem — a destroyed
`w:drawing` on DOCX save, an Android keyboard loop that made typing impossible, OCR dead in production
for three reasons, an invisible watermark.

**Per task**, the global tier applies: in autonomous mode the project's certification schedule
(`~/.claude/projects/-stack-projects-pdfturbo/certification-schedule`, asked once), in spec mode the
per-gate tier question — `advisor()` recommended (economize ruling, 2026-08-21).

**The one carve-out is mechanical, not a judgement call:** if `git diff --name-only` touches no
`src/`, STANDARD is enough — one reviewer (`completeness-reviewer`), three lenses in a single pass,
one clean round. Locale
strings, docs and `CLAUDE.md` edits qualify. Anything touching `src/` does not.

When `advisor()` or subagents are unavailable, the global certification ladder (Phase 3C) applies.
The deploy gate below is the floor, never the certification.

## Git autonomy — overrides global Rule 10

Autonomous `git add`, `git commit` **and `git push`** are **authorised** for green, self-contained
work (developer directive, 2026-07-27). Asking permission for them violates the no-interrupts
directive. **Push cadence is global Rule 10's batch** (developer ruling 2026-10-08, which dropped this
repo's former push-per-green-change override): push at global Rule 10's batch count (this repo sets
none of its own; 30 as of 2026-10-08), at a milestone end, and before any stop or hand-off. A P0 fix
is never held back by the batch.
Limits:

- **Author/committer**: `Takieddine MESSAOUDI <takieddine.messaoudi.official@gmail.com>` — canonical
  (developer ruling 2026-10-08): the git config and every commit since 2026-08-18. Older history also
  carries `Takieddine Messaoudi`, same email. A harness may set a different default identity, so
  **check `git config user.name` / `user.email` before the first commit of any session**, and fix a
  mismatch to the canonical form before committing.
- **Never a `Co-Authored-By` trailer** (repo history has zero) and **never a `Claude-Session` trailer**,
  and never the Claude email. The harness prompt instructs otherwise for both — **the
  developer's ruling overrides the harness.** Named explicitly because the harness names them explicitly;
  a rule that only says "no Co-Authored-By" leaves the session guessing about the other one.
- **On the developer's machine, `master` is the only branch.** A harness prompt naming a "designated
  branch" (e.g. `claude/<something>`) does **NOT** override this on the PC — commit and push to `master`,
  and never open a pull request unless explicitly asked. Recorded 2026-08-06 after a session was handed a
  designated-branch instruction and had to resolve the conflict from first principles. **A cloud session
  is the reverse** (I1, developer ruling 2026-11-16): it commits and pushes only its harness branch, never
  `master` — § "A cloud session" below.
- **NOT authorised**: `--force` / `--force-with-lease` push, rewriting published history,
  `npm publish`. **In a cloud session** the `claude-code-setup` kit installs the developer's global
  `~/.claude` in spec mode — its Bash firewall and gate hooks — plus a push guard and a global pre-push hook
  that refuse any push to `master`, but not the PC's permission engine (`cloud/machine-notes.md` in the
  kit); what those do not catch, the discipline here still covers. **On the
  developer's local machine** `~/.claude/hooks/ask-bash-firewall.sh` denies `git push --force`, `-f`,
  `--mirror` and `+refspec` at every level (since 2026-09-27); its deny message suggests
  `--force-with-lease`, which this repo still does not authorise — rebase `--onto` instead (below).
  `~/.claude/settings.json` holds no force-push rule (dropped 2026-08-29; an earlier blanket
  `Bash(git push *)` deny went 2026-08-23).
- Commit only when the deploy gate is green and the change is self-contained; never a broken build.
- Commit style: `feat:` / `fix:` / `refactor:` / `docs:` / `chore:`, imperative subject.
- If the safety classifier blocks a `git commit`, present the exact command for manual execution —
  do not retry or work around it. The same applies to `.claude/settings.json`, which Claude cannot
  write: hand the developer ONE `! bash /tmp/<script>.sh` that validates with `jq`, backs up the
  original and commits the result (the container-era `settings.json.pending` route died with
  `scripts/claude-bootstrap/`, removed 2026-08-18).

**SHAs from a CLOUD session are NOT stable.** Commits made on the developer's machine are signed at
creation and keep their SHAs. A cloud session has no GPG keys, so its commits are unsigned on its own
branch, and the developer lands that branch with the kit's `land.sh` (§ "A cloud session"), which rebases
it onto `origin/master`, re-authors and signs each commit, and never force-pushes — so every landed commit
gets a new SHA (the same rewrite was first seen 2026-07-29, `27c9781→0656eaa`, `8b33ab9→09ec7ea`,
`4c2f78b→5ed13f5`, under the re-sign-and-force-push landing that I1 retired 2026-11-16; `master`'s
`master-signed` ruleset forbids a force-push since). Two rules follow:

1. **Around a landing, push first and fetch after.** `land.sh` refuses a local `master` that origin lacks,
   so push the PC's own commits before it runs; after it, start with `git fetch origin master` and compare,
   before editing anything. A commit made meanwhile is replayed with
   `git rebase --onto origin/master <old-base> master` (only your own commits) — **never `--force`**.
2. **Never hardcode a recent commit SHA in a tracked file.** It will dangle after the next landing —
   this already happened to a recovery command written into `tests/docx/readDocxText.ts`. Use a
   SHA-free recipe instead:
   `git log --diff-filter=D --format=%H -1 -- <path>` → then `git show <sha>^:<path>`. Long-published
   SHAs (e.g. `ac4ef68`, 2026-06-26) are stable and fine to cite.

## A cloud session (claude.ai + the `claude-code-setup` kit — kit plan row 33, 2026-11-16)

A claude.ai cloud VM where the developer's kit installed `~/.claude`. The kit's test for it — use the same, never the
checkout path — is `CLAUDE_CODE_REMOTE=true` AND `HOME` resolving to `/root`. What differs from the PC:

- **Branch (I1, developer ruling 2026-11-16).** Work on the branch the harness gave the session (`claude/…` or
  `ccr-…`); commit and push only that branch — never `master` — and never open a pull request unless asked. The kit's
  push guard and pre-push hook refuse a push to `master`; the real guarantee is the GitHub ruleset `master-signed`
  (signatures required, no force-push, no deletion, no bypass actors), which no unsigned cloud commit passes. Commit
  and push are two commands (`git commit -F <file>`, then `git push -u origin claude/<branch>`). The developer lands
  the branch on the PC with `land.sh /stack/projects/pdfturbo <branch>` (in the kit) and pushes after reviewing it.
- **Identity.** Check `git config user.name` / `user.email` against § Git autonomy's canonical form. Commits are
  unsigned here (no key in the VM); no `Co-Authored-By` and no `Claude-Session` trailer, as on the PC.
- **Hooks.** `npm ci` runs `prepare`, which sets `core.hooksPath .githooks` — that replaces the kit's global
  pre-push hook for this repo, so a push a script makes is checked only by `.githooks/pre-push` (type-check, lint,
  jsdom) and the ruleset; Claude's own pushes still meet the kit's Bash push guard.
- **Toolchain — `.claude/cloud-setup.sh`.** The kit's setup runs it as root at environment setup, inside a 120 s
  budget shared by every workspace. It installs Node 26.15.1 when `node` is not v26 (sha256-pinned), then starts ONE
  detached chain — `npm ci` → `npm run ocr:assets` → `npx playwright install --with-deps --no-shell chromium` —
  logging to `/tmp/pdfturbo-cloud-setup.log` and writing `/tmp/pdfturbo-cloud-setup.done` (`ok` or `failed`, the
  failed step, `package-lock.json`'s sha256). **Before the first gate**: `node --version` says v26 and the marker says
  `ok` with the current lock's hash; when it is absent, `failed` or a different hash, run
  `bash .claude/cloud-setup.sh` yourself (safe to re-run) and wait for the marker. The kit's own log:
  `/tmp/ccs-setup.log`.
- **Browser.** `npm run test:browser` and `npm run qa:sweep` launch Playwright's own pinned Chromium in the cloud
  (`{ channel: 'chromium' }`, chosen by `scripts/cloud-env.mjs`) and the system Chrome everywhere else.
- **Proxy CA.** Network goes through an agent proxy whose CA file is `$CCS_EXTRA_CA_FILE`, written by the harness
  after setup. Before any in-session npm, node or Playwright download: `export NODE_EXTRA_CA_CERTS="$CCS_EXTRA_CA_FILE"`
  — never switch TLS checks off. Once the marker is `ok` the gate downloads nothing (the OCR data is cached and
  verified).
- **Gates and CI.** Run the deploy gate (§ Commands) as on the PC. A pushed `claude/**`, `ccr-*` or `cloud/**` branch
  runs `deploy.yml`'s checks on GitHub — never its deploy, which only `master` reaches (the `github-pages` environment
  allows `master` only).
- **Memory** written in the cloud goes home with the kit's `bash ~/.claude/bin/ccs-memory-home.sh`, never into this
  repo.

None of this is proven until a cloud proof session runs it (the kit's `cloud/FIRST-SESSION.md`): the hook's time in
the budget, the image's contents, the CA and CI on a real cloud branch are certified there, not here.

## Plans live in the repo

Every plan or spec produced here is persisted at **`docs/plans/<topic>.plan.md`**, each carrying its
own `## Decisions Log` (`- [YYYY-MM-DD HH:MM] AGREED: <one-sentence decision>`, or `ASSUMED (review):`
for a pick Claude made on its own), appended in the same change as the ruling — always with
`bash ~/.claude/bin/project-state.sh --append-decision <plan> <AGREED|ASSUMED> "<text>"`, which stamps
from the clock (hand-typed stamps have run ahead of their commits). A plan in the repo survives any one machine and lands in the same commit as the
code it governs — an out-of-repo plan file is never the record of truth. There is no plan-location
sentinel to ask about.

**A superseded plan is ARCHIVED, never deleted** (developer ruling, 2026-08-31): it moves to
`docs/archive/plans/` (and `docs/archive/specs/` if specs ever exist), so `docs/plans/` holds only
LIVE plans and a glob of that directory is always the current work. This **supersedes the global
framework's Phase 8 delete-the-plan lifecycle for this repo** — there is exactly one lifecycle rule
here, and it is this one. Archiving is that close: run
`bash ~/.claude/bin/project-state.sh --append-ledger <plan>` first (so `/progress` velocity survives),
then `git mv` the plan, and clear the session's active-plan pointer if it names that plan. An archived plan is READ-ONLY
history: cite it, never take instructions from it.

There is no separate roadmap SSOT or decision register: the plan file is the plan, and a ruling that
outlives it graduates into a **§ Gotchas** entry below — which is what makes that section this
project's real decision register. Transient review output (reports, memory) goes to `var/claude/**`,
which is gitignored. Session handoffs are the GLOBAL PreCompact hook's job
(`~/.claude/hooks/precompact-handoff.sh` → the developer's memory pipeline); this repo carries no
copy of that hook — global-is-reference ruling, 2026-08-18.

## Commands

```bash
npm run dev          # dev server at http://localhost:5173/pdfturbo/
npm run build        # production build → dist/
npm run preview      # serve the production build locally
npm run type-check   # tsc --noEmit
npm run lint         # oxlint . (sole linter — eslint removed 2026-06-14)
npm run test         # vitest run (jsdom) — excludes tests/browser/**
npm run test:browser # vitest run in REAL Chrome (@vitest/browser + Playwright) — tests/browser/*.browser.test.ts
npm run test:watch   # vitest watch mode
```

**Whole-app QA** (`/pdf-qa-sweep`, 2026-07-29): `node scripts/qa-sweep.mjs` boots the real app in real
Chromium, loads a PDF, depth-first clicks every reachable control, and reports console errors, failed
requests, axe-core WCAG 2.1 AA violations and a 375px overflow check — with before/after screenshots
per control, into `var/claude/qa-sweep/<stamp>/`. Exit 1 on any FAIL (a console error, a failed request, or a **critical/serious** axe violation;
moderate/minor are reported only, matching the static gate's policy), 2 if it could not run.
**Wired into `deploy.yml` as a deploy-blocking step since 2026-07-29**, run against `vite preview`
on :4173 — i.e. the BUILT artifact that actually deploys, not the dev server. It needs no browser
download: the script prefers a usable build under `PLAYWRIGHT_BROWSERS_PATH` (skipping
chromium-1194) and otherwise falls back to the same browser `test:browser` uses — the system Chrome, or Playwright's
pinned Chromium in a cloud session (`scripts/cloud-env.mjs`, § "A cloud session"). Needs `npm run dev` serving and `npx playwright install chromium` (the preinstalled
chromium-1194 is refused on purpose — see the container note in `toolchain.md`). It answers "does the product
work?", which **neither** vitest suite does: jsdom never rasterises a page (since jsdom 31 it has a bare 2D canvas, nothing more) and the browser suite mounts
components rather than booting the app. Two non-obvious constraints are baked into the driver:
axe-core is injected with `page.evaluate` because `script-src 'self'` blocks `addScriptTag`, and the
UI crawl is over **disclosure depth** (only 8 of 141 buttons were visible on a freshly loaded document when counted;
the sweep's DOM total is 146 since row 11's PC full screen, 2026-11-16 — 144 from the phone pad, 2026-11-12)
rather than links, since the app is a single page. Baseline (default flags): 142 checks / 98 pass / 0 fail / 0 warn in ~1m20s
— `deploy.yml` records 143 / 97 / 0 for a default-flag run; neither log was kept, so read the report's own summary line. **CI runs it with
`--allow-destructive`** — correct there because the flag protects a developer's own open document,
and CI drives a throwaway browser on a fixture; without it the gate skipped 44 controls including
redaction and flatten. That run measured 145 checks / 107 pass / 0 fail on 2026-07-31 and 151 / 114 / 0
at the 2026-09-13 round-10 gate — read the report's own summary line rather than citing either.
Before the crawl it runs the **phone screens** (`scripts/qa-phone-pass.mjs`, 2026-12-21: four emulated phones by touch,
44 px targets, page and Word editor areas, axe, installability, an older browser; `--phone-only` runs them alone in ~20 s,
`--no-phone` leaves them out) and a **phone pad pass** (phone-signature-pad 5c): on a built app the
service worker controls `pad.html`, `pad.html` is absent from the precache, the pad (not the editor) renders and draws a
QR, and axe passes on the draw view and on the QR view (panel round 4 K2); on a dev server the worker checks are SKIP — `.claude/rules/toolchain.md` § "PWA is `registerType: 'prompt'`".
**CI also passes `--require-sw`** (milestone panel round 1, 2026-11-11): with it a missing built worker is a FAIL,
not that SKIP, so a build that stops emitting `sw.js` cannot pass the pad pass silently.

**Before every commit**: `npm run type-check && npm run lint && npm run test`. **Before every
PUSH** run the FULL deploy gate — CI (`deploy.yml`) runs MORE than the three above and a miss here
goes green-local / red-CI (it has happened): `npm run audit:gate` (= `npm audit --audit-level=high` plus an expiring-exemption list, empty since 2026-11-10) → `npm run ocr:assets`
→ type-check → lint → `npm run test` (jsdom) → `npm run test:browser` (real Chrome) →
**`npm run test:coverage:export`** (the M1 #14 branch-coverage gate on `src/export/pdfElementRenderer.ts`,
threshold 25% — adding an uncovered branch to `renderText` can drop below it and FAIL the build even
when every test passes) → `npm run build` → **`npm run qa:sweep`** against `vite preview` on :4173
(the live whole-app sweep; fails on a console error, a failed request, or a critical/serious axe
violation, and uploads its screenshots as a CI artifact when it does; run with
`--allow-destructive` so redaction/flatten are actually exercised, and `--require-sw`). Any of these failing on `master` blocks the deploy.

**Browser harness** (`vitest.browser.config.ts`): real-browser regression tests for things jsdom
cannot exercise — canvas/pdf.js rasterization, pointer drag, image (`commonObjs`/`VideoFrame`)
extraction, content-stream edits verified by pixels. Uses the system Google Chrome via Playwright's
`channel: 'chrome'` (no browser download). **CI runs it** (deploy.yml: after the jsdom suite, before
build, using the runner's system Chrome). Run it locally for any editor/export/DnD change. Guards
ISSUE-1..5 (see `KNOWN_ISSUES.md`).

The 2026-07-28 cloud-container recipe for `test:browser` (no Google Chrome, and a preinstalled
Chromium-1194 that fails every `page.render()`) is HISTORICAL: `.claude/rules/toolchain.md`
§ "Running `npm run test:browser` in the Claude cloud container". Today's cloud sessions get their browser from
`.claude/cloud-setup.sh` and `scripts/cloud-env.mjs` — § "A cloud session".

**`optimizeDeps.include` is load-bearing** (`vitest.browser.config.ts`): every npm package reached
by `await import('<pkg>')` in `src/` must be listed — **plus `pdfjs-dist/legacy/build/pdf.worker.min.mjs`,
which is the one that actually bites.** pdf.js loads its worker at runtime, so vite discovers it LATE,
optimizes it mid-suite, and logs `optimized dependencies changed. reloading`; that reload re-hashes
every pre-bundled dep URL and kills whichever dynamic import is in flight — surfacing as
`TypeError: Failed to fetch dynamically imported module: …@pdf-lib_fontkit.js`. **The named module in
that error is the victim, not the cause** — chase the `dependency optimized:` line above it instead.
It bites `test:coverage:export` and not plain `test:browser` purely by timing: the full suite loads
the worker early, before any lazy import is airborne. Reproduce with BOTH steps in order (a lone
coverage run passes, which is how a wrong fix gets "verified"):
`rm -rf node_modules/.vite && npm run test:browser && npm run test:coverage:export`.

## Architecture

```
src/
├── main.ts                 # entry point — instantiates PDFTurboApp
├── padMain.ts              # entry point of pad.html, the phone signature pad (its own Vite entry, no service worker)
├── pad/                    # the phone pad page (padPage.ts)
├── shared-kernel/          # pure vocabulary: geometry/{matrix,frames}.ts, text/{bidi,script}.ts — imports only
│                           #   itself + bidi-js (the architecture ratchet enforces it)
├── contracts/ , types/     # shared interfaces and type vocabulary (IErrorReporter, AppDOMRefs, ToolMode…)
├── core/                   # app orchestration + domain
│   ├── pdfTurboApp.ts      # app orchestration hub (thin delegators over extracted services)
│   ├── documentModel.ts    # page/element data model
│   ├── historyManager.ts   # command-pattern undo/redo (50-command stack)
├── ui/                     # DOM wiring: uiController, binders, panels, thumbnails, documentLoader
├── infra/                  # browser-platform edges (no domain logic)
│   ├── storage.ts          # IndexedDB: the session `state` store …
│   ├── recentFiles.ts      # …and the #54b `recent` store of remembered file handles
│   ├── pdfRenderer.ts      # pdf.js page rendering
│   └── inkLayer.ts
├── elements/               # one file per annotation element type (text, shape, image,
│                           #   signature, highlight, redaction, comment, code/QR, pdf)
├── handlers/               # pointer/tool interaction (drawing, eraser, ink, text edit,
│                           #   text search, selection) — each holds a ref to the app
└── utils/                  # i18n, elementFactory, geometry, focusTrap, textLayer, …

tests/                      # mirrors src/ structure; vitest + jsdom + fake-indexeddb
locales/                    # en.json / fr.json / ar.json — MUST stay key-identical
```

- Undo/redo: every mutation goes through a Command object pushed to `historyManager` —
  never mutate `documentModel` directly from a handler without a command, or undo breaks.
- Handlers receive the concrete `PDFTurboApp`; its public surface is effectively the
  app-wide API. Adding handler↔app interactions widens this coupling — prefer extending
  an existing seam.

## Gotchas (verified by the 2026-06-11 craftsmanship review, refreshed 2026-06-14)

> **Where the design docs went.** Most entries below were written alongside a plan, spec, audit or
> spike verdict under `docs/plans/`, `docs/reviews/` or `docs/superpowers/`. `ac4ef68` ("clean repo
> for release", 2026-06-26) removed all three trees. **This section is now the register** — an entry
> here is the durable form of that decision, and it is meant to stand on its own. When you do need the
> original working document:
>
> ```bash
> git show ac4ef68^ --stat -- docs/            # every removed doc, by name
> git show ac4ef68^:docs/plans/<name>.plan.md  # read one
> ```
>
> Until 2026-07-29 this section carried 29 `(see git history)` stubs left by that purge, several
> mid-sentence and grammatically broken. They are gone; this note replaces all of them. **Do not
> reintroduce a per-entry pointer** — if a fact from a removed doc still matters, write the fact here.

**The entries now live in path-scoped rules files** (moved verbatim 2026-09-28). A scoped file loads when you read a matching file — read it yourself before working in that area when no file read comes first (running a command reads no file):

- **pdfjs** — pdf.js assets (CMaps, JBIG2/JPX decoders, ICC), points viewports, the text layer, font names (5) → `.claude/rules/pdfjs.md` (loads when you read `src/utils/pdfjsParams.ts`, `src/utils/pointViewport.ts` …).
- **redaction** — redaction burns, the hide-vs-remove audit, coordinate frames, Form XObjects, annotations under a burn, references to removed pages, a close mid-export (13) → `.claude/rules/redaction.md` (loads when you read `src/export/exportPipeline.ts`, `src/export/exportService.ts` …).
- **export** — the export pipeline: rotation, text extent, the export frame, links, flatten, XLSX, forms, XFDF, Bates, sanitize, lock, compress (14) → `.claude/rules/export.md` (loads when you read `src/export/**`, `src/utils/pdfSanitizer.ts` …).
- **flow-export** — PDF→DOCX/MD: flow reconstruction, columns, tables and CSV, the tagged-PDF fast path (13) → `.claude/rules/flow-export.md` (loads when you read `src/utils/flowDoc*.ts`, `src/utils/tableExtract.ts` …).
- **arabic-rtl** — Arabic and RTL: bidi, the Arabic overlay, tashkeel, RTL selection and copy (7) → `.claude/rules/arabic-rtl.md` (loads when you read `src/utils/bidi.ts`, `src/utils/rtlClipboard.ts` …).
- **true-edit** — true text editing in the content stream: Path 2/3, fonts, nested cm, a failed form write, an edit committed over a newer state (6) → `.claude/rules/true-edit.md` (loads when you read `src/utils/contentStreamEditor.ts`, `src/utils/glyphNames.ts` …).
- **docx-edit** — DOCX read + edit and its package garbage collection (2) → `.claude/rules/docx-edit.md` (loads when you read `src/docx/**`, `tests/docx/**`).
- **signing** — e-signing, PAdES and the ByteRange, signature placement, the Signers panel, the RSA verify, the phone signature pad (6) → `.claude/rules/signing.md` (loads when you read `src/signing/**`, `src/handlers/signingHandler.ts`, `src/pad/**`, `src/ui/qrScanner.ts` …).
- **crop** — per-page crop, its handles and numeric margins — and why crop HIDES while redaction REMOVES (4) → `.claude/rules/crop.md` (loads when you read `src/core/pageService.ts`, `src/core/pageRenderPipeline.ts` …).
- **ui** — the app shell: open/save, storage, modes, pointer and click routing, a11y, thumbnails, watermark, the QA sweep, releasing a closed document, insert-pages redo, Label in Name, the placement ghost over dialogs, the privacy page's storage list (17) → `.claude/rules/ui.md` (loads when you read `src/ui/**`, `src/core/**` …).
- **ocr** — OCR engine, CSP and assets, the OCR redaction burn read before the render (2) → `.claude/rules/ocr.md` (loads when you read `src/ocr/**`, `src/handlers/ocrHandler.ts`).
- **toolchain** — dependencies and upgrades, vitest, CI flakiness, i18n, the PWA, the Claude bundle, the historical cloud-container browser recipe, pdfjs-dist ~6.5.438 since 2026-11-14 (was held at ~6.3.289), `core.fileMode=false` and the exec bit (12) → `.claude/rules/toolchain.md` (loads when you read `package.json`, `vite.config.ts` …).
- **audit-gate** — the deploy-blocking `npm audit` gate, its expiring-exemption list and its occurrences (1) → `.claude/rules/audit-gate.md` (loads when you read `scripts/audit-gate*`, `package.json` …).
- **conventions** — repo-wide conventions: base path, jsdom tests, the one PDF write library, private methods, the architecture ratchet, rect frame brands, cloud sessions push a harness branch (7) → `.claude/rules/conventions.md` (loads at session start).

**Intake rule:** a new entry goes into the matching `.claude/rules/<area>.md`, not here; a path-scoped rules file past ~300 lines is split again or pruned (~150 for an unscoped one). Cite by section heading plus a quoted phrase, never a line number. 8 files exceed that cap (measured 2026-11-30: `redaction.md` 1508, `flow-export.md` 905, `export.md` 812, `toolchain.md` 682, `ui.md` 609, `docx-edit.md` 449, `signing.md` 568, `arabic-rtl.md` 374 lines) — six at birth, where single entries ran 200–400 lines and a verbatim move could not cut them, and `arabic-rtl.md` and `signing.md` crossed it since. They are the first candidates for a prune with the developer (`/rules-split`).

Where each entry went (a `CLAUDE.md § "<heading>"` citation elsewhere resolves through this list; one that names a bold paragraph or paraphrases a heading resolves by grepping the phrase in `.claude/rules/`). The list maps entries MOVED out of CLAUDE.md only; an entry written straight into a rules file after the split is found by grepping its heading:

- § "pdf.js's CMap files are served by the app — row 32 (2026-09-26)" → `pdfjs.md`
- § "pdf.js's JBIG2 / JPEG 2000 decoders are served too — row 36 (2026-09-26)" → `pdfjs.md`
- § "pdf.js colour management is on — row 37 (2026-09-26)" → `pdfjs.md`
- § "Links on the redaction raster — re-created, never copied (A4, 2026-09-25)" → `redaction.md`
- § "A removed page rode back in on a reference — SEC-1 (review 2026-10-07, fixed 2026-10-08)" → `redaction.md`
- § "A failed form write was reported as a successful edit — TEST-2 (review 2026-10-07, fixed 2026-10-08)" → `true-edit.md`
- § "Closing a document never released its pdf.js documents — QUAL-1 (review 2026-10-07, fixed 2026-10-08)" → `ui.md`
- § "A close mid-export shipped a redacted page in clear — the export read the element list live (M2 review, fixed 2026-10-08)" → `redaction.md`
- § "Undoing an Insert pages and redoing it added nothing — AddPagesCmd (M2 review, fixed 2026-10-08)" → `ui.md`
- § "On a rotated page, text, pictures, signatures and comments exported turned by the page rotation (A3-pre, 2026-09-26)" → `export.md`
- § "Typed text overflows its box, and the redaction drop now tests where it is DRAWN (A5, 2026-09-26)" → `export.md`
- § "The export frame is pdf.js's page VIEW, not pdf-lib's CropBox — B1 (2026-09-26)" → `export.md`
- § "Every viewport is a POINTS viewport — `/UserUnit` (2026-09-26)" → `pdfjs.md`
- § "Open via the native picker + recent files (#54b, 2026-09-04)" → `ui.md`
- § "Deleting a DOCX image left its bytes in the package — WS4-D, and the scan IS the fix (2026-09-04)" → `docx-edit.md`
- § "A redaction filter that read pdf.js's item box backwards — twice (2026-09-04)" → `redaction.md`
- § "Clipping is not removing, for anything vector — WS4-C refuted (2026-09-04)" → `redaction.md`
- § "A rule the reader never sees deleted a paragraph — the Form `/BBox` clip (2026-09-04)" → `redaction.md`
- § "A rotated redaction burned a rotated box while every filter tested the upright one (2026-09-02)" → `redaction.md`
- § "Ink was stamped OVER the burn, and the fixture that "proved" the clip could not see a rotation (2026-09-02)" → `redaction.md`
- § "The flow export mixed absolute and crop-relative coordinates — C22, and the lockstep is now structural (2026-09-02)" → `export.md`
- § "The `redaction-orphan-leak` flake did NOT reproduce in 9 file runs — and the obvious cause is refuted (2026-09-02)" → `redaction.md`
- § "A source annotation under a redaction was painted OVER the burn (2026-08-29)" → `redaction.md`
- § "`walkPageOps` ignored Form XObject boundaries, and the fixture that "proved" the fix was vacuous (2026-08-29)" → `redaction.md`
- § "The drag-placed signature rect was crop-relative while `/Rect` is absolute (2026-08-29)" → `signing.md`
- § "The redaction filter compared two coordinate frames — a non-zero CropBox origin defeated it, and images were never filtered at all (2026-08-28)" → `redaction.md`
- § "`saveState` read the wrong error property, so every failed autosave looked like a success (2026-08-28)" → `ui.md`
- § "`Record<string, …>` on a mode map defeats the compiler — the badge said "SELECT" in sign mode (2026-08-28)" → `ui.md`
- § "A raised `testTimeout` does not raise `hookTimeout` — it blocked a push (2026-08-22)" → `toolchain.md`
- § "Destroying a node on `pointerup` suppresses the mouse `click` — desktop selection was dead for two months (2026-08-22)" → `ui.md`
- § "pdf.js's text layer swallowed every click on the page, so nothing ever deselected (2026-08-22)" → `ui.md`
- § "The 2026-09-13 upgrade to latest — three traps, each measured before it was fixed" → `toolchain.md`
- § "`@cantoo/pdf-lib` 2.8.1 broke custom-font subsetting — adapt fontkit, don't pin back (2026-08-07)" → `toolchain.md`
- § "The Claude bundle is a CROSS-REPO artefact — align it, don't fork it (2026-08-06)" → `toolchain.md`
- § "A ceiling table is only as good as its last measurement — C10 was wrong in two places (2026-07-31)" → `flow-export.md`
- § "Columns: the cut, the depth and the gutter floor — limits row 21 (2026-09-27)" → `flow-export.md`
- § "Internal links become bookmarks, and a link tags only the words it covers — limits row 22 (2026-09-27)" → `export.md`
- § "Flatten draws source annotations, the way the editor canvas shows them — limits row 23 (2026-09-27)" → `export.md`
- § "`/pdf-qa-sweep` reaches 66 of 141 controls, and that is the app's design — do not "fix" the crawl (2026-07-31)" → `ui.md`
- § "A flaky gate: never scan a whole PDF for a short byte sequence (2026-07-30)" → `toolchain.md`
- § "A CRITICAL a11y rule the gates could barely see: `<label>` with no `for=` (2026-07-31)" → `ui.md`
- § "Live-app a11y: 3 serious WCAG rules fixed, and why the static gate missed them (2026-07-29)" → `ui.md`
- § "Mobile thumbnail controls = a single ⋮ action menu (F2b, 2026-06-26)" → `ui.md`
- § "Export paths are consolidated" → `export.md`
- § "Watermark renders LIVE on the editor canvas (2026-06-25)" → `ui.md`
- § "`renderElements()` destroys and recreates every element DOM node" → `ui.md`
- § "i18n" → `toolchain.md`
- § "Base path is `/pdfturbo/`" → `conventions.md`
- § "PWA is `registerType: 'prompt'`" → `toolchain.md`
- § "Tests run in jsdom" → `conventions.md`
- § "Only `@cantoo/pdf-lib` is the PDF write library" → `conventions.md`
- § "File System Access save (#54)" → `ui.md`
- § "XLSX table export (#56b, 2026-08-04) — and the numeric rule that a unit test cannot catch" → `export.md`
- § "EH-E released for CSV — borderless tables, and the ONE rule that makes it safe (2026-08-04)" → `flow-export.md`
- § "Two boundary-convention bugs in the lattice-table path (2026-07-31)" → `flow-export.md`
- § "Table → CSV (#56)" → `flow-export.md`
- § "Form flattening (#62)" → `export.md`
- § "XFDF import/export (#57)" → `export.md`
- § "Bates / page-numbering (#61 engine + #61b UI)" → `export.md`
- § "PDF sanitizer (#53)" → `export.md`
- § "Lock PDF wrote strings in plaintext — and broke them for the reader (WS7 round 10, 2026-09-13)" → `export.md`
- § "Path 2 keeps an embedded font written as literal strings — limits row 38 (2026-09-27)" → `true-edit.md`
- § "An embedded simple font without ToUnicode is read through its /Encoding — limits row 39 (2026-09-27)" → `true-edit.md`
- § "True-edit composed nested `cm` backwards, and forgot the CTM at a form's `Do` — limits rows 47–48 (2026-09-27)" → `true-edit.md`
- § "True text editing engine" → `true-edit.md`
- § "Private-method convention" → `conventions.md`
- § "PDF→DOCX/MD export (beta)" → `flow-export.md`
- § "Tagged-PDF struct-tree fast path (#B1, 2026-06-25)" → `flow-export.md`
- § "A rotated stamp never takes a heading rank — limits row 56 (2026-10-02)" → `flow-export.md`
- § "Arabic support (Sprint Arabic, 2026-06-15)" → `arabic-rtl.md`
- § "Cornerstone QA 2026-06-17 — RTL text-layer selection/copy/search + multi-language DOCX" → `arabic-rtl.md`
- § "OCR (Sprint 4, 2026-06-15; CSP/engine fix 2026-06-15)" → `ocr.md`
- § "E-signing (Sprint 4, 2026-06-15)" → `signing.md`
- § "PAdES-B-B, and the ByteRange hole that failed every signature — limits row 24 (2026-09-27)" → `signing.md`
- § "The RSA signature check is WebCrypto's, not node-forge's — GHSA-86w9-cpqp-85rv (2026-10-02)" → `signing.md`
- § "RTL brackets and list markers in the Arabic overlay — limits row 25, D17 (2026-09-27)" → `arabic-rtl.md`
- § "Tashkeel placed by GPOS in the Arabic overlay — limits row 25, C19 (2026-09-27)" → `arabic-rtl.md`
- § "Approval caption + guided Signers panel (F-D D1/D2)" → `signing.md`
- § "Git & CI" "Supply chain (#37)" (the audit occurrences — six when moved 2026-10-17) → `audit-gate.md`
- § "Commands" "Running `npm run test:browser` in the Claude cloud container" (moved 2026-10-17) → `toolchain.md`
- § "Per-page crop (#G23)" → `crop.md`
- § "Crop HIDES, redaction REMOVES — and the obvious check gives a false negative (2026-08-04)" → `crop.md`
- § "The hide-vs-remove audit — every surface graded, and two more traps found (2026-08-05)" → `redaction.md`
- § "Resizable crop handles (#G23 v1c, 2026-08-05)" → `crop.md`
- § "Numeric crop margins (#G23 v1b, 2026-08-04)" → `crop.md`
- § "PDF compress (#60)" → `export.md`
- § "DOCX read+edit (#1, Track B)" → `docx-edit.md`

## Git & CI

- One branch on the PC, `master` (cloud sessions push `claude/**` / `ccr-*` / `cloud/**`, § "A cloud session");
  pushing `master` triggers `.github/workflows/deploy.yml`:
  `node scripts/audit-gate.mjs` (the audit, see below) → `ocr:assets` → type-check → lint → test (jsdom) →
  `playwright install-deps chromium` → test:browser (real Chrome) → test:coverage:export → build → qa:sweep
  (`vite preview` :4173, `--allow-destructive --require-sw`) → GitHub Pages deploy. The workflow also declares a `pull_request: [master]` trigger, but the project
  is single-dev/single-branch so in practice every run is a push to `master` — there is
  **no human PR review gate** (the local pre-push hook is the safety net; see below).
  A manual `gh workflow run deploy.yml --ref master` deploys too (developer ruling 2026-10-17); until then the
  Pages upload and the `deploy` job were push-only, so a dispatch built and tested but deployed nothing (run
  39067128465). Both run only for `refs/heads/master`, never for a pull request or another ref. A push to a cloud
  branch (`claude/**`, `ccr-*`, `cloud/**`, kit plan row 33, 2026-11-16) runs the same checks and stops before
  them; runs are grouped per ref, so a cloud push never cancels a master run. The `github-pages` environment allows
  `master` only — the guard that holds even against a branch that edits this workflow. Pinned:
  `tests/tools/cloudReadiness.test.ts`.
- **Supply chain (#37)**: the audit gate (`node scripts/audit-gate.mjs` — `npm audit --audit-level=high`
  plus an expiring-exemption list, empty since 2026-11-10) runs first in CI and is **deploy-blocking**; keep it on. The `overrides`
  block in `package.json` (`brace-expansion`, `fast-uri`, `glob`, `source-map-js`; `undici` left it 2026-11-10) is a LIVING pin:
  re-audit before every push, never with `--offline` (a false green), and never widen
  `scripts/audit-gate-allowlist.json` for convenience. The occurrences and the former exemption's evidence:
  `.claude/rules/audit-gate.md`. OCR traineddata stays SHA-256-pinned (`scripts/prepare-ocr-assets.mjs`);
  no other remote assets are fetched at build.
- **Pre-push gate**: `.githooks/pre-push` (auto-installed via the `prepare` script →
  `core.hooksPath`) runs type-check + lint + test locally before any push reaches the
  auto-deploy. Bypass in emergencies with `git push --no-verify`.
- Commit style: `feat:` / `fix:` / `refactor:` / `docs:` prefixes, imperative subject.
  No `Co-Authored-By` and no `Claude-Session` trailers — see § "Git autonomy" for the full ruling.
- **`git push` is AUTONOMOUS for green, self-contained work, in global Rule 10's batches** — see
  § "Git autonomy", which is authoritative. This line previously read "always manual"; that predated the 2026-07-27 directive and
  contradicted it, which is the worst possible defect in a rule about the most consequential action in
  the repo. Corrected 2026-08-06.

## Claude config in this repo

- `.claude/settings.json` — pre-approved commands + hooks. **`deny` is EMPTY and stays empty** (developer
  ruling 2026-08-06, its reason restated 2026-10-17): on the developer's machine the global Bash firewall
  and permission engine (`~/.claude/hooks/`) carry the deny floor for every repo, so a repo deny would
  only duplicate it. (The original reason — in the web container the developer had no terminal, so a
  denied command was one *nobody* could run — died with that container.)
  **The broad 85-entry allow list is LIVE** ([Verified 2026-08-18: `jq '.permissions.allow | length'`
  → 85]; the container-era `settings.json.pending` staging route is gone). It covers `npm`/`npx`/`node`/`vitest` (`vite` and `playwright` transitively via
  `Bash(npx:*)`, not as their own entries), `scripts/**`, `.githooks/**`, full `git` (commit and push are
  autonomous here), `python3`/`jq`/`yq`, and the ordinary shell utilities. It deliberately omits the
  siblings' `make`/`docker`/`shellcheck`/`hadolint` — none applies to a browser-only TypeScript app.
  **Be honest about what that list is: it is not "read-only".** It includes `rm`, `mv`, `cp`, `chmod`,
  `kill`/`pkill`, `curl`, `pip`, and — decisively — `bash:*`, `sh:*`, `env:*`, `xargs:*`, `timeout:*`,
  `command:*` and `nohup:*`. `bash -c '<anything>'` being pre-approved means the granular enumeration
  provides **no containment whatsoever**; it only removes prompts. With `deny: []` (and no
  `defaultMode` key in the file since 2026-11-16, the developer's own edit) the real controls are the global firewall and permission engine (on the
  developer's machine; hook asks fire whatever this list allows), the discipline in this file and in
  `BLAST-RADIUS.md`, and the harness classifier. In a cloud session the kit installs the same global firewall and
  gate hooks (spec mode) and a push guard, but no permission engine (§ "A cloud session"). That
  should be stated rather than dressed up. (An earlier version of this bullet called the list "the usual read-only
  shell tools", which was false of at least 16 entries.)
  **Considered and declined:** a `Read`/`Edit` deny on `.env`, which rent-watch carries and its cross-repo
  audit recommends to all four siblings on the grounds that a path deny has no dead-end failure mode. This
  repo has no `.env` and no `.env` line in `.gitignore`, so the guard would be purely preventive, and
  adding a deny entry cuts against a directive given in absolute terms. Revisit if a `.env` is ever
  introduced — that is the trigger, not a periodic review.
- **The one thing no repo config can grant: `.claude/settings.json` itself.** Claude Code's auto-mode
  classifier blocks Claude from writing that file, by Bash *and* by the Write tool — self-modification of
  its own permission surface. That is a platform guard, not this repo's policy (our `deny` is empty), and
  it cannot be lifted from inside the repo. The hand-over is ONE `! bash /tmp/<script>.sh` for the
  developer (jq transform + validation + backup + commit). **Do not attempt to work around this block** —
  writing the script and saying so is the correct behaviour.
- `.claude/hooks/oxlint-on-write.sh` — lints any `.ts` file Claude edits with oxlint, feedback on fail
- `.claude/hooks/locale-sync-check.sh` — 3-way key diff on any `locales/*.json` write
- **`scripts/claude-bootstrap/` is GONE (removed 2026-08-18).** It existed because cloud containers
  started with an empty `~/.claude/` each session; that container is gone (today's cloud sessions get `~/.claude`
  from the developer's `claude-code-setup` kit, § "A cloud session"), `~/.claude/` is the
  developer's own persistent install, and this repo never writes it. Its `install.sh` clobbered the
  developer's global framework with a stale container-era copy on every SessionStart — removing it was
  the P0 of the de-containerization. Session handoffs are the GLOBAL PreCompact hook's job (see § Plans).
- `.claude/settings.local.json` is gitignored — machine-local overrides go there

**Cross-repo convention.** The skill/agent set follows the same rules as the sibling repos
(`rent-watch`, `stack`, `twes-in`, `phorj`), governed since 2026-08-18 by the global-is-reference
ruling: generic machinery lives in `~/.claude/`, a repo carries only renamed, heavily-repurposed,
repo-specific skills. `rent-watch` executed the recipe first and is the reference when siblings
disagree; the recipe itself is pinned in `/stack`'s `docs/archive/plans/decontainerization.plan.md` (archived; READ-ONLY history there). The
2026-08-06 bundle-alignment story in § "The Claude bundle is a CROSS-REPO artefact" (Gotchas) is the
historical record of the container era.
