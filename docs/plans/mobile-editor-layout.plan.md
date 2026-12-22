# Mobile editor layout

## Resume here (2026-12-21)

In progress on `claude/quirky-fermi-f0nmet`, by the developer's order of 2026-12-21: certify everything implemented, make
the phone version usable without breaking the desktop, make the app installable. The order is fix first, then certify on
a frozen commit. The whole-app audit of the pre-change commit runs in parallel (step 6).

## Decisions Log
- [2026-11-11 22:47] AGREED: Opened from phone-signature-pad F3: the editor's mobile layout is a separate milestone after 1.1.0.
- [2026-12-21 23:34] AGREED: Developer order: certify everything implemented (not only this session's work), redesign the phone flow without breaking the desktop, make the app installable.
- [2026-12-21 23:34] ASSUMED (review): A dedicated phone shell that drives the existing buttons - because 390 px of toolbars cannot be made to fit 700 px, and advisor() agreed. Alternatives: more breakpoints or container queries on the current toolbars; a separate mobile page.
- [2026-12-21 23:34] ASSUMED (review): Touch emulation (384 x 700, 384 x 854, 854 x 384, dpr 2.8125) replaces the phone screenshot step 1 asked for - because it reproduces every symptom reported. Alternatives: wait for the screenshot.
- [2026-12-21 23:34] ASSUMED (review): The F2b thumbnail menu on phones (2026-06-26) is superseded by the Pages sheet - because its 30 px button sits on the 50 px picture the finger aims at. Alternatives: a bigger button on the same tile.
- [2026-12-21 23:34] ASSUMED (review): Audit, refuter and reviewer agents run on opus - because the override and the reviewer default both say so. Alternatives: the session model.
- [2026-12-22 00:03] AGREED: Developer order: bump all dependencies, versions and pins, in its own commit after the phone layout.
- [2026-12-22 00:03] ASSUMED (review): pdf.js ships its legacy build - basis: the default build draws a blank page without getOrInsertComputed (run both ways). Alternatives: hand-written polyfills; dropping older browsers.
- [2026-12-22 00:03] ASSUMED (review): Bump scope is this repository's packages, overrides, Node pin and workflow actions; the app's own version stays 1.1.0 - basis: a release number is the developer's call. Alternatives: also release 1.2.0.

## Formal Plan

**What was wrong (measured 2026-12-21 on the production build, touch emulation, dpr 2.8125).** At 384 x 700 (the phone
with Chrome's bars showing) the header, two wrapped toolbars (390 px), the page strip, the footer and the storage notice
left the PDF **51 px** of height, 7 % of the screen (205 px at 384 x 854). The page was also 3 px wider than the view: the
fit scale is floored at 0.65 on narrow screens. 31 visible controls were under 44 px. In landscape (854 x 384) and on
tablets the DESKTOP layout showed, whose per-page rotate and download buttons are 14 x 14 px: the likely source of the
mis-taps reported. The 375 px sweep check passes throughout because nothing overflows sideways; it never asked how tall
the page area is.
**Install:** the manifest names `icon.svg`, which sits at the repository root and is never copied into the build, so the
icon is a 404 on the live site and Chrome has no installable icon.

**Design.** A separate phone shell (`src/ui/phone/`), built in code and shown only on phones and small touch tablets, that
drives the EXISTING buttons (same ids, handlers, flags and undo path). The desktop markup and styles are not touched.
- One predicate decides (`src/utils/compactViewport.ts`): 640 px wide or less, or a touch screen up to 960 px
  wide. A phone gets a true fit to width instead of the 0.65 floor.
- Top bar: menu, document name, undo, redo, Save. Bottom dock with words under the icons: Select, Text, Sign, Draw,
  Highlight, More; it becomes a side rail in landscape. The page has everything between.
- Everything else sits in bottom sheets with 48 px rows: Menu (file, export, language, install, legal), More (all other
  tools), Pages (large tiles, one labelled button under each, never controls on top of the picture).
- Formatting shows in one strip above the dock, only when something selected or drawn can use it, and rises above the
  keyboard.
- Touch tablets too wide for the shell keep the desktop layout with finger-sized buttons.
- Kill-switch: `VITE_FEATURE_PHONE_UI` / `pdfturbo.feature.phoneUi`.

## Status
| # | Step | Size | State | Evidence | Files |
|---|------|------|-------|----------|-------|
| 1 | Reproduce and name the cause | S | done | measurements above | - |
| 2 | Deploy gate green again: `cross-spawn`, `ws` advisories | S | done | `audit-gate: ok (0 exempted)`; jsdom suite rc 0 on the new lock | package-lock.json, .claude/rules/audit-gate.md |
| 3 | Installable: real PNG icons, manifest `id`, an Install entry, iPhone steps | S | done | sweep `phone: installable` PASS (before: `no-acceptable-icon`) | public/icons/**, vite.config.ts, index.html, src/ui/pwaInstall.ts |
| 4 | Phone shell, and pdf.js for older browsers | L | done | phone pass 49/49; jsdom 4522, browser 770; desktop pixel-compare | scripts/qa-phone-pass.mjs, scripts/pdfjs-legacy.mjs, | src/ui/phone/**, src/styles/phone.css, src/utils/compactViewport.ts, src/main.ts, locales/** |
| 5 | Sharp rendering on high-density screens, pinch zoom | M | done | phone pass 82/82 (pinch in all eight modes by real touch events); sharp-page browser cases 7/7, jsdom 4507 | src/infra/pdfRenderer.ts, src/ui/**, src/core/** |
| 6 | Whole-app certification: 8 area audits with refuters on `ef60a34`, fixes, then the three-lens panel on the frozen result | L | in-progress | - | - |
| 7 | Bump every dependency, version and pin (developer order 2026-12-22) | M | done | full gate on Node 26.15.1 and Chromium 1243; `npm audit` 0; Playwright's own Chromium 1260 not installed here, CI covers it | package.json, package-lock.json, .claude/cloud-setup.sh |
