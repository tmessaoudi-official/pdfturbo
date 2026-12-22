---
name: pdf-qa-sweep
description: Exhaustive systematic QA on the real PDFturbo app in a real browser — boot, load a PDF, exercise every reachable control, collect console/network errors, run axe-core WCAG checks, screenshot everything. Use before a release, after any change to the editor/export/UI surface, or when a defect is reported that the test suites do not reproduce. Not a substitute for the vitest suites; it answers "does the product work?" rather than "does this unit work?".
user-invocable: true
args: "[--allow-destructive] [--require-sw] [--only <substr>] [--depth N] [--max-clicks N] [--no-a11y] [--no-scenarios] [--scenario <name>] [--no-phone | --phone-only] [--fixture <pdf>] [--url <url>] [--out <dir>]"
---

## --help

> If `$ARGUMENTS` contains `--help`: print the block below verbatim, then STOP.
>
> ```
> /pdf-qa-sweep — drive the real app in a real browser and report what breaks.
>
> Usage: /pdf-qa-sweep [--allow-destructive] [--require-sw] [--only <substr>] [--depth N]
>                  [--max-clicks N] [--no-a11y] [--no-scenarios] [--scenario <name>]
>                  [--no-phone | --phone-only]
>                  [--fixture <pdf>] [--url <url>] [--out <dir>]
>
>   --allow-destructive  include delete/remove/reset/redact/flatten/compress controls
>   --require-sw         a missing built service worker FAILs the pad pass (CI; never on a dev server)
>   --only <substr>      exercise only button ids containing <substr>
>   --depth N            max UI disclosure depth (default 3)
>   --max-clicks N       safety cap (default 250; converges ~145 today)
>   --no-a11y            skip the axe-core WCAG 2.1 AA pass
>   --no-scenarios       skip the workflow scenarios
>   --scenario <name>    run only the scenarios whose name contains <name>
>   --no-phone           skip the phone screens; --phone-only runs them alone (~20 s)
>   --fixture <pdf>      document to load (default tests/fixtures/qa-imagetext.pdf)
>   --url <url>          default http://localhost:5173/pdfturbo/
>   --out <dir>          report directory (default var/claude/qa-sweep/<stamp>)
> ```

---

# /pdf-qa-sweep

## Why this exists

Every one of this repo's worst defects was invisible to the test suites: OCR dead in production
behind a CSP, a watermark that rendered nowhere, an Android keyboard loop that made typing
impossible, a destroyed `w:drawing` on DOCX save. `npm run test` is jsdom (no canvas, no
rasterization, no pointer gestures) and `npm run test:browser` mounts *components*. Neither boots the
product. This does.

## How it was adapted (read before "fixing" anything)

Ported 2026-07-29 from the machine bundle's `qa-sweep`. What the original assumed, and what replaced it:

| Original | Here |
|---|---|
| `@playwright/mcp` browser tools | **`scripts/qa-sweep.mjs`** driving the repo's own `playwright` — the script needs no MCP server |
| Link crawl (`--depth`, `--max-urls`, domain guard, visited URL set) | **UI-state crawl.** This app is ONE page; there are no links. `--depth` now means *disclosure* depth (menu → flyout → modal) |
| `--target=cli` | **Dropped.** There is no CLI binary to QA here |
| Step 0 auth detection via `ask-human` | **Dropped.** No backend, no login. Replaced by a dev-server + Chromium preflight |
| `advisor()` convergence loop | The **certification ladder** (`CLAUDE.md` § Certification ladder) |
| GIF via `claude-in-chrome` MCP | **Dropped.** Screenshots only |
| Report → `~/.claude/projects/<slug>/qa-sweep/` | **`var/claude/qa-sweep/<stamp>/`** — reports live in the repo, never in `~/.claude` |

Two things the original could not have known, both encoded in the driver:

1. **axe-core must be injected with `page.evaluate`, never `addScriptTag`.** The app ships
   `script-src 'self'`, so an injected inline `<script>` is blocked. `page.evaluate` runs through
   CDP and is not subject to page CSP. Do **not** relax the CSP to make a11y testing work.
2. **The preinstalled `chromium-1194` is unusable** — it lacks `Map.prototype.getOrInsertComputed`,
   which `pdfjs-dist` v6 calls on every render, so *every* page render throws and it reads as a
   product bug. The driver skips that build rather than emit fake failures, and falls back to the
   system Chrome (which is what CI uses).

## Run it

```bash
# Against the dev server:
npx playwright install chromium     # once per machine/CI run (~115 MB; a stale preinstalled 1194 is skipped)
npm run dev &
npm run qa:sweep                    # add --allow-destructive for the full surface

# What CI does — against the BUILT artifact, which is what actually deploys:
npm run build && npm run preview -- --port 4173 &
npm run qa:sweep -- --url http://localhost:4173/pdfturbo/ --allow-destructive --require-sw
```

Exit codes: `0` no failures · `1` at least one FAIL · `2` harness could not run.

**`deploy.yml` runs the SCRIPT on every push** (since 2026-07-29), after `npm run build` and against
`vite preview` on :4173, so a console error / failed request / critical-or-serious axe violation blocks
the deploy and the screenshots upload as a CI artifact. CI cannot run this SKILL — there is no model in
the runner — so what CI gets is the mechanical half. **Your** half is the interpretation below, which is
why running `/pdf-qa-sweep` by hand is still worth doing: CI will not resolve a WARN, root-cause a FAIL, or
notice how many controls were skipped (44 in a default-flag run on 2026-07-31).

## Then interpret it — the part that is your job, not the script's

The driver reports facts. You decide what they mean.

1. **Every `FAIL` is a defect until proven otherwise.** A console error on a button click is the exact
   signature of the OCR-CSP breakage. Trace it to a root cause per Rule 14 — do not paper it over.
2. **`WARN: not clickable` is ambiguous — resolve it, do not report it.** It means Playwright could not
   click: the control may be genuinely covered by an overlay (a real defect), or merely off-screen
   behind a scroll container (a driver limit). Open the `-after.png` and say which. **There are
   currently ZERO known WARNs** — treat any as new. The historical ones are both fixed and worth
   knowing so they are not re-diagnosed: `nextPage`/`prevPage`/`lastPage` were controls that had
   legitimately become `disabled` (Playwright reports that as a bare timeout), now classified as
   SKIPs; `undoBtn`/`exportPreviewConfirm` were the crawl reaching THROUGH an open modal, because
   enumeration used visibility instead of hit-testable reachability.
3. **`SKIP` is coverage you did not get — and the real number is worse than the skip count.** The
   report now ends with `Exercised N distinct control(s) of M in the DOM` and **names** every control
   that was not. Read that line first; a green `0 fail` over 61 of 146 controls is not a clean bill of
   health. (Until 2026-11-11 that line also counted non-control subjects — `boot`, `load`, `a11y` — and
   read 66; it now counts DOM control ids only.) **CI passes `--allow-destructive` and `--require-sw`** (the latter: a missing built worker FAILs the pad pass instead of SKIP) (on 2026-07-31: 36 skips instead of 44 — it reaches redaction, erase
   and crop-remove; the 2026-11-13 baseline below: 42), so a local default run is WEAKER than the gate; match the flag before comparing.
   Do NOT claim the sweep covers a specific feature without checking that list — measured 2026-07-31,
   `flattenBtn`, `sanitizeBtn`, `watermarkBtn`, `batesBtn`, `compressBtn`, `exportXlsxBtn` and the
   DOCX/MD/XFDF export buttons are **never clicked**, because `modalBinder.ts` registers the export flyout with
   `closeWhen: 'any-click'`, so the app shuts it the moment the first item is used. Four ways of
   re-opening it per child were built and measured; every one lost coverage overall, and the numbers
   are in `exercise()` so nobody repeats them blindly. The CRAWL still cannot reach them; since 2026-12-21 the workflow
   scenarios click them instead.
4. **A `PASS` is not evidence of REACHABILITY.** Playwright scrolls programmatically to click, so it
   reports PASS on a control a finger cannot reach — measured 2026-08-04, the crop-margin ✓ button sat
   outside a 375px viewport with `elementFromPoint` at its own centre returning null, and the sweep
   still scored it PASS. The mobile check cannot catch that either: it asks
   `documentElement.scrollWidth > innerWidth`, which stays 375 because `.container` clips the overflow,
   and it runs in SELECT mode where mode-specific toolbars are `display:none`. For a new control, look
   at it at 375px in its own mode, or pin the CSS invariant statically
   (`tests/ui/toolbarWrapInvariant.test.ts`).
5. **`A11Y` findings are product bugs with WCAG rule ids.** Do not fold them into "polish".
6. **A converged run is not a complete one.** The driver clicks each control once, in the state it
   happened to be in. It does not fill forms with boundary values, does not test tool *interactions*
   (draw → undo → export), and cannot drive the native Save dialog. Say so.

7. **A 200 is not proof.** The Vite dev server answers ANY unserved path under `/pdfturbo/` with `index.html`
   and **200** (measured here — the global `/qa-sweep` step 7 records it). A missing pdf.js
   asset (`pdfjs/cmaps/*`, `pdfjs/wasm/*.wasm`) or OCR asset (`tesseract/*`) therefore passes a status check
   (locales are bundled at build time, not fetched). For every asset a finding relies on, assert the **content-type** and a **body signature** (the
   wasm magic `\0asm`, a JSON key) and treat `text/html` where a non-HTML type was requested as a failed
   asset — a render that silently falls back looks like a PASS.

## Visual evidence — CAPTURED IS NOT DELIVERED

`var/claude/` is gitignored. A screenshot left on disk is evidence
**nobody will ever see**. For anything with a rendered surface, present the before/after **in the
same turn** — `SendUserFile`, or the PNG `Read` into the transcript (global Rule 6, visual evidence). A report that
says "screenshots saved to var/claude/…" has produced no Coverage evidence at all.

## Certify before reporting

Certify the findings via `/certify` (the tier comes from the mode and the project's certification
schedule; the panel agents are named in `/pdf-lenses` § "Panel lenses"). The lenses that matter for a
sweep:

- **Coverage** — which controls never got clicked, and why? Which feature flags were off, hiding
  surface entirely? (`VITE_FEATURE_*` — a flag-off run silently has less to test.)
- **Interpretation** — is every `FAIL` root-caused rather than described? Is every `WARN` resolved to
  defect-or-driver-limit?
- **Honesty** — does the report distinguish "passed" from "not tested"? Are the skips listed?

## Report format

```
QA-SWEEP REPORT
Target: <url> | Fixture: <pdf> | <iso timestamp>
──────────────────────────────────────────────────────────────────────────────
PASS  <control>   — no console/network errors            [shot.png]
FAIL  <control>   — console: Uncaught TypeError …        [shot.png]
WARN  <control>   — not clickable: …                     [shot.png]
SKIP  <control>   — destructive by name
A11Y  a11y (WCAG 2.1 AA) — color-contrast:serious(2), …
──────────────────────────────────────────────────────────────────────────────
Summary: N checks | P pass | F fail | W warn | S skipped | A a11y
```

Written to `var/claude/qa-sweep/<stamp>/report.md` beside its screenshots.

**Latest, same flags, 2026-11-16 (phone-signature-pad row 11's PC full screen, `var/claude/pp-row11pc/gate2.log`):
169 checks · 125 pass · 0 fail · 0 warn · 44 skip over 61 distinct controls of 146** (⛶ and Exit full screen joined the
DOM and the signature scenario). The 2026-11-13 baseline below is kept for its history.

**Baseline, `--allow-destructive --require-sw` (what CI runs), measured 2026-11-13 on a local build of the deploy tree,
`phonePad` ON by default (phone-signature-pad 7b commit C), after the R4-3 signature scenario (`var/claude/r4-3/sweep-ci2.log`; it was 162 · 120 · 42 over
57 the day before, `var/claude/gate-r4fix.log`, and 161 · 119 before the draw-view axe line, panel round 4 K2):**
**165 checks · 123 pass · 0 fail · 0 warn · 42 skip · 0 a11y · 0 accepted-by-decision**, over
**59 distinct controls of 144** in the DOM (control ids only; the 2026-07-31 figure "151 · 114 … 66 of
141" counted subjects too), including the 6 workflow scenarios and the **phone pad pass**. With the flag OFF
(2026-11-11) it was 156 · 119 · 0 · 0 · 37 over 57 of 141: turning it on adds three controls to the DOM, and the crawl
gains `sigPhoneBtn` and `sigImportBtn` but loses `clearSignature` and `cancelSignature`, which it now finds hidden.
The modal is still open after the Import click; the crawl's `unwind()` after that leaf finds the page centre inside
`#signatureModal` and presses Escape, which closes it (TRACED 2026-11-12, panel round 4 K12,
`var/claude/r4fix/k12-trace.mjs`; why Clear's own unwind did not close it before the flag went on is NOT traced). Same 57
from the crawl. **R4-3 (2026-11-13) gets the two back by a scenario, not by the crawl:** `signature: draw → clear →
cancel` opens ✍, draws a stroke (ink asserted first, the control), clicks Clear (pad empty, box still open) and Cancel
(box closed), and records `clearSignature` and `cancelSignature` as their OWN control lines — a scenario line never
counts as a control, so these two are what lift the figure to 59. Each line means what a crawl line means (no console
or network error from that click) plus its state check. The crawl's two `became hidden` SKIPs stay in the report beside
them. Like the redact and crop scenarios it runs WITHOUT `--allow-destructive` too (Clear and Cancel never touch the
document), so a default run's crawl lists both as destructive by name while the scenario still reaches them; it names
nothing from `#sigSources`, so it also runs with the flag OFF (measured: `VITE_FEATURE_PHONE_PAD=false` dev server, 141
controls in the DOM, both lines PASS). Errors raised while opening the box and drawing are the scenario's own: the first
control throws on anything still buffered, never splices it away. Sabotage (dev server, 2026-11-13; logs in
`var/claude/r4-3/`): Clear's handler made a no-op → FAIL `clearSignature` "the pad still holds ink after Clear", exit 1;
Cancel's → FAIL `cancelSignature` "Cancel left the signature box open", exit 1; a `console.error` in the pad's
`pointerdown` → FAIL "console/network before clearSignature" (the first version spliced it away and stayed green — 6C
round 1). `saveSignature` and `sigCamBtn` are still never clicked, so no run saves a drawn
signature or exercises a camera. The pad pass
runs right after boot, before any document is loaded: on a built app the service worker controls
`pad.html`, `pad.html` is absent from the precache (`index.html` present as the control), the pad (not
the editor) renders, axe on the DRAW view (before Done — panel round 4 K2, 2026-11-12), draw → Done → QR, axe on
the QR view — six `pad:` lines; on a dev server the worker checks are one SKIP (five lines). A `pad:` FAIL means the phone would get a stale pad or the editor: see
`.claude/rules/toolchain.md` § "PWA is `registerType: 'prompt'`". A DEFAULT run
(no flag) on a dev server measured **156 · 103 · 0 · 0 · 53**, 53 of 144 controls, on 2026-11-13 (`phonePad` ON — the
default since 2026-11-12 — with R4-3's scenario; `var/claude/r4-3/sweep-green.log`). The older **149 · 103 · 0 · 0 · 46**
was `phonePad` OFF, before R4-3 (52 of 141 re-measured flag OFF: `sweep-flagoff.log`). Always compare like with like.

Read the numbers in this order, because two of them mislead on their own:

- **Distinct controls, not the check total.** The DFS revisits some controls at different depths, so
  the entry count exceeds distinct coverage. The report's `Exercised N distinct control(s) of M` line
  is the honest figure; a `0 fail` over 61 of 146 is not a clean bill of health.
- **`0 accepted-by-decision` is load-bearing.** `A11Y_ACCEPTED` was emptied on 2026-07-31 when the last
  exception (`scrollable-region-focusable`) was properly fixed. A run reporting an `ACCEPT` line means
  someone re-opened a hole in the gate — find out why before shipping.
- A run reporting materially fewer checks than this has probably failed to reach the surface at all.
  Investigate before trusting a green summary.

## Subagent models

**Model ask (policy v2, every run):** resolve the mode first with `bash ~/.claude/bin/project-state.sh --tier 0 | jq -r .identity.mode` (autonomous = the ask-human gate is bypassed for this tree, else spec); with no shell, `Read` `~/.claude/state/gates-bypass-rules.json` and call it autonomous only when an unexpired rule whose `guards` include `ah` covers this directory (`global`, or `path` equal to / a recursive ancestor of it), else spec. **Spec mode:** before the first Agent call of a run, ask ONE `AskUserQuestion` that shows the whole table below in the question text, with each stored value as the recommended choice (for reviewers, the `reviewer-model` file value; in spec mode a stored value is only ever the recommended option). Shape: AskUserQuestion takes 2-4 options and cannot pre-select, so the options are keep-the-table (Recommended), one uniform alias for every agent, and a challenge escape. **Autonomous mode** (user ruling 2026-09-30, plan model-policy-bypass): do NOT ask. For each agent read its override from `~/.claude/state/model-overrides.json` (`Read` it; key = the table's Agent label as a slug: lowercase, spaces to hyphens, under `agents`, falling back to `agents."*"`; or `bash ~/.claude/bin/model-override.sh get agent <slug>`, which applies the same fallback) and use it when present (an `as-is` override means the session's model: `bash ~/.claude/bin/session-model.sh` prints its alias), else the table value below (reviewers: the `reviewer-model` file); an invalid or absent table means no overrides. Record one `ASSUMED (review): <agent> runs on <model> - source <override|table>` per agent in the active plan's Decisions Log (`bash ~/.claude/bin/project-state.sh --append-decision <active plan> ASSUMED "..."`, or edit the plan file directly when there is no shell). Both modes: pass `model:` on every Agent call, set to the answer. An orchestrator (`/mega-analysis`, `/loop --pipeline`) which already asked for this run and named the models replaces it.

Set by the model-assignment audit (decision D5, 2026-09-29; source table `projects/-home-developer-.claude/model-audit/classified-all.tsv`). **Pass `model:` on every Agent call** — an omitted model inherits the session, so quality and cost would follow the `/model` choice. `opus` = judgment work, `sonnet` = detection and mapping (rubric ruled 2026-09-29).

| Agent | model | why |
|---|---|---|
| the three reviewers by name (completeness, export-fidelity, safety-promises) | the reviewer model — `opus` by default (their agent files also pin `opus`, as a fallback only: the Agent call's `model:` wins) | certification is judgment work |

Reviewer model: take the pre-selected value exactly as `/certify` § 3 step 1b resolves it (stored value or `opus`) and ask it as this skill's Model ask above — one question, not two — then pass the answer as `model:` on each reviewer Agent call.
