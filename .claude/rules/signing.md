---
paths:
  - "src/signing/**"
  - "src/handlers/signingHandler.ts"
  - "src/ui/signersPanel.ts"
  - "src/ui/placementManager.ts"
  - "tests/signing/**"
  - "src/pad/**"
  - "src/padMain.ts"
  - "src/ui/signatureSources.ts"
  - "src/ui/qrScanner.ts"
  - "src/utils/signatureStrokes.ts"
  - "src/utils/ptsigCollector.ts"
  - "src/utils/qrCanvas.ts"
  - "src/utils/signatureImage.ts"
  - "src/utils/signaturePad.ts"
  - "src/utils/signaturePng.ts"
  - "src/config/features.ts"
  - "src/ui/phonePadGate.ts"
  - "src/ui/signatureSwatches.ts"
  - "tests/ui/signatureSwatches.test.ts"
  - "pad.html"
  - "src/styles/pad.css"
  - "tests/pad/**"
  - "tests/ui/qrScanner.test.ts"
  - "tests/ui/qrScannerZxing.test.ts"
  - "tests/ui/signatureSources.test.ts"
  - "tests/ui/phonePadGate.test.ts"
  - "tests/utils/signatureStrokes.test.ts"
  - "tests/utils/ptsigCollector.test.ts"
  - "tests/utils/qrCanvas.test.ts"
  - "tests/utils/signatureImage.test.ts"
  - "tests/utils/signaturePad.test.ts"
  - "tests/utils/signaturePng.test.ts"
  - "tests/browser/pad-page.browser.test.ts"
  - "tests/browser/pad-fullscreen.browser.test.ts"
  - "tests/browser/signature-pad.browser.test.ts"
  - "tests/browser/signature-sources.browser.test.ts"
  - "tests/browser/signature-import.browser.test.ts"
  - "tests/browser/signature-scan.browser.test.ts"
  - "tests/security/csp.test.ts"
  - "src/utils/signatureInk.ts"
  - "src/ui/signatureInkBoxes.ts"
  - "tests/utils/signatureInk.test.ts"
  - "tests/ui/signatureInkBoxes.test.ts"
  - "tests/browser/pad-ink.browser.test.ts"
  - "tests/utils/i18nInitLang.test.ts"
---

# pdfturbo gotchas — signing

Moved verbatim from CLAUDE.md § Gotchas on 2026-09-28 (review-remediation 5.3, /rules-split). Scope: e-signing, PAdES and the ByteRange, signature placement, the Signers panel, the phone signature pad (added 2026-11-11). These entries are this project's decision register (the design docs they came from were removed in `ac4ef68`). New entries for this area go HERE, not into CLAUDE.md. A § "…" reference names a heading in CLAUDE.md or in another `.claude/rules/` file — CLAUDE.md § Gotchas lists every moved heading; a § that names a bold paragraph (e.g. "MD/TXT parity") or paraphrases a heading resolves by grepping the phrase in `.claude/rules/`.

### The RSA signature check is WebCrypto's, not node-forge's — GHSA-86w9-cpqp-85rv (2026-10-02)

node-forge <= 1.4.0 (the latest release; no patched one exists) never checks the element count inside the DigestInfo's
DigestAlgorithm sequence when it verifies an RSASSA-PKCS1-v1_5 signature, so a signature carrying garbage there is ACCEPTED, which
lets an attacker forge one for a low-exponent key. **Measured on the installed 1.4.0, not read:** a signature built with a real
1024-bit private key over `SEQ{ SEQ{ OID sha256, NULL, OCTET 'garbage-element' }, OCTET digest }` with correct padding verified `true`
through forge (`tests/signing/rsaVerify.test.ts`, red first: `expected true to be false`), and the same signature through WebCrypto is
`false`. `src/signing/cmsVerify.ts` now exports `verifyRsaSha256`, which DER-encodes the forge key as an SPKI and calls
`crypto.subtle.verify('RSASSA-PKCS1-v1_5', …)` (SHA-256, as before); forge still PARSES the CMS and the certificate, and still
CREATES every signature (`cms.ts`, `p12.ts`, `certGen.ts` — the advisory is about verification only). It returns false and never throws.

**Fixed upstream 2026-11-04 (node-forge 1.4.3), adopted 2026-11-10:** the audit exemption below was removed as STALE
(`.claude/rules/audit-gate.md`, seventh occurrence). The WebCrypto verify and its source guard STAY — they keep any forge
`.verify(` from shipping, whatever forge's next advisory is.

**Scope, so this is not read as more than it is:** `verifyAllSignatures` has no production caller — `multiSign.ts` and the tests only,
kept out of the barrel — so the shipped app never verifies a signature with forge; the swap is hardening for the day someone wires
it. The advisory itself stays in `npm audit`, which is why `scripts/audit-gate.mjs` exempts that one id until a patched release
(`.claude/rules/audit-gate.md` § "Supply chain (#37)", fifth occurrence). Guards: `tests/signing/rsaVerify.test.ts` (8) — correct signature, the hand-built
DigestInfo without the extra element (the builder is sound), different data, the advisory shape, garbage input, and a source-level
guard that allows no `.verify(` call except WebCrypto's in what ships: every code file under `src/` at any depth plus `index.html` and
`public/*.html` (it scanned `src/signing`, flat, until the 2026-10-06 audit), with a fixture control that plants a forge verify in
`src/handlers/`, in `src/signing/<sub>/` and in a page script and requires all three caught. Sabotage, each restored with `cmp`: helper always
true → 4; hash SHA-1 → 4 (with the two `verifyAllSignatures` cases); wired back to forge's `verify` with a correct digest → exactly the
source guard (the behavioural suite stays green with either, so the guard is the only thing that notices). Real Chrome:
`tests/browser/signing.browser.test.ts` still passes (`crypto.subtle` needs a secure context; localhost is one).
**Bound:** a 1024-bit key was used for speed; 2048 is what the app generates and the existing signing tests cover.

### The drag-placed signature rect was crop-relative while `/Rect` is absolute (2026-08-29)

> **[Re-checked 2026-09-28]** the `exportPipeline.ts` line citations below have drifted — the render viewport is the `pointViewport(renderPage, …)` call and the page add is `targetPdfDoc.addPage(`.

The 4th instance of the CropBox frame mismatch, and the only one that is not a leak — it MISPLACES a
signature. The sign modal's X/Y/W/H go verbatim into the signature annotation's `/Rect`, which PDF
defines in ABSOLUTE user space, and `PdfSigner` bounds-checks them against pdf-lib's `getSize()` (the
MEDIA box). The prefill mapped the drawn rect through the pdf.js viewport's dimensions alone, i.e.
relative to the CROP box. On a page with an inset CropBox the visible signature landed displaced by
exactly the origin; with a deep enough inset, outside the visible area entirely.

Fixed as the redaction fix's sibling: `displayRectToPageUserSpaceRect` is to
`displayRectToUserSpaceRect` what `redactionRectToPageSpace` is to `redactionRectToContent`, and
`_pageGeomForSign` now returns the page's `viewBox` instead of bare `W`/`H` — the viewBox is what
carries the origin, and it is rotation-invariant so it stays correct under `rotation: 0`.
`validateRect` was initially left alone on the reasoning that its MediaBox-from-(0,0) check was
already the right frame for absolute coordinates. **That was wrong and it HAS since changed** — see
the paragraph below; this sentence is kept only because a reader who remembers the original ruling
needs to see it superseded rather than silently gone.

**Two consequences of moving to absolute coordinates, both found by the panel.** `validateRect`
bounded them against `getSize()` — a *dimension*, not an extent — so on a page whose MediaBox origin
is non-zero a legitimate placement near the far edge was refused with `INVALID_RECT`. `PageSize` now
carries an optional origin (defaulting to 0, so every existing caller is unchanged) and both signers
pass `getMediaBox()`. Second, and NOT fixed: the signer signs `assemblePdfBytes()`, and in that
assembly a redaction-bearing page is replaced by a fresh raster page at origin (0,0) sized to the
crop box — so for that one page the absolute prefill is off by the crop origin, where the old
crop-relative number happened to be right. Left alone deliberately: making the prefill depend on
which assembly branch a page will take couples the UI to export internals, which is how this family
of bug breeds. Recorded as a bound rather than papered over. **Superseded — closed by limits row 16; see the
**CLOSED by limits row 16** paragraph below the WS4-E measurement.**

**WS4-E re-examined it on 2026-09-04, and the sentence above UNDERSTATED it — "off by the crop
origin" is true only at rotation 0.** Measured from the real assembly: at `/Rotate 0` the assembled
page is the crop box (300×240) at origin (0,0), so the error is exactly the origin, as recorded. At
`/Rotate 90` it is **240×300 — the dimensions SWAP**, because `rasterizePageWithRedactions` bakes
the rotation into the pixels and adds a page carrying no `/Rotate` of its own
(`exportPipeline.ts:511-512` renders the rotated viewport, `:559` adds the page from its pixel size). `_pageGeomForSign` reports the unswapped `viewBox` and lets the
caller apply `totalRot`, so the two mappings differ in SHAPE and no origin translation can reconcile
them. A bound stated smaller than it is, is the thing that stops the next person looking.

**Still refused, and now for a measured reason rather than a stylistic one.** The correct frame for
a redacted page is `displayRectToUserSpaceRect(rect, w_eff, h_eff, 0)`, which is easy — *until the
page is also cropped*, where the assembled dimensions are the crop WINDOW derived from
`convertToViewportPoint` and `Math.round` at `SCALE = 2` inside the rasteriser. Reproducing that at
sign time means replicating the rasteriser's pixel rounding in the UI path, and NOT reproducing it
buys a fix that is right for redacted-uncropped and wrong for redacted-cropped — a
combination-dependent failure, strictly worse than one uniform bound. Guard:
`tests/browser/sign-assembled-frame.browser.test.ts` (2), which pins the assembled FRAME rather than
a fix, so a future attempt starts from the measurement instead of from this prose.

**CLOSED by limits row 16 (2026-09-26, C9) — by reading the box, not reproducing the rounding.** The objection
above was to REPRODUCING the rasteriser's rounding in the UI. The ruling was to read the box instead: on a page
`pageIsRasterised` (exportPipeline — the one predicate the assembly, `downloadPage` and the prefill all ask)
`onSignRectPicked` calls `ExportService.assembledPageBox(i)`, which assembles THAT PAGE ALONE through the same
`_assemblePdfDoc` and reads its box, then maps the drawn rect onto it PROPORTIONALLY from the window the page shows
(`displayRectOntoBox` — the crop window via `contentRectToDisplay` when cropped, gated like the export, else the whole
rotated view). Proportional absorbs the rounding, so cropped and uncropped get the same treatment. Every other page
keeps the exact absolute mapping. An assembly failure leaves the fields and reopens the modal; pressing Sign runs the
same assembly and reports it. **One page, not `assemblePdfBytes()`**: the first version read the whole assembled
document, which rasterises every redaction-bearing page and saves — measured at load 31, 0.5–1.8 s per raster page
warm (13 s cold) plus 7 s to save ten of them — and runs `cleanEmptyTextElements`, a model mutation a sign pick has
no business making. A page's frame depends only on that page, so the one-page assembly is the same box. The one side
effect left is the one any assembly has: a form value that cannot be applied still raises `toast.formValueDropped`.
Guards: 6 cases in `tests/core/signRectPrefill.test.ts` (whose harness rejects any `assemblePdfBytes` call) and
`tests/browser/sign-assembled-prefill.browser.test.ts` (7), whose oracle assumes no frame — a green square drawn
over, the REAL `assemblePdfBytes()` rendered through a real `ExportService`, green sampled at five points inside the
prefilled `/Rect` — at /Rotate 0/90/180/270 with an inset CropBox, user rotation 90, and a #G23 crop, plus a
copied-page control; its `cleanEmptyTextElements` throws until the oracle's own assembly runs. Sabotage, re-measured
on the reworked harness: the old mapping forced → the 6 raster cases in Chrome and 5 in jsdom; the crop window ignored
→ exactly the crop case in each; `assembledPageBox` returning the SOURCE page's box → the 6 raster cases, control
green; the prefill calling `assemblePdfBytes()` first → the 6 raster cases in Chrome and 4 in jsdom (the failure case
stays green — its fields are untouched either way). Cost: one single-page assembly per pick, on redaction-bearing
pages only.

**Do not cite a count here** — it has been wrong at three surfaces simultaneously. Enumerate the instances from this section instead (`pdfElementRenderer`'s `cropOriginX/Y`, the OCR burn, the redaction text
filter, this, and the flow-export LAYOUT closed as C22 on 2026-09-02) — so when touching anything that
converts between what is DRAWN and what is STORED, `grep -rn "cropOrigin\|viewBox\[0\]\|cropOriginX" src/`
first and assume the frame is wrong until checked.

Guards: `tests/utils/signRectPageSpace.test.ts` (8 — 5 pure mapping cases with a non-square crop and
an asymmetric origin on both axes, plus 3 for the `validateRect` origin below) and, since
2026-09-02, `tests/core/signRectPrefill.test.ts` (7 — the WIRING).
Sabotage-verified: dropping the origin term fails 4 of the 5 mapping cases — the survivor being the zero-origin
case where both mappings agree by construction, which is exactly why this shipped undetected.

**The wiring was UNCERTIFIED-BY-EXECUTION until 2026-09-02 and no longer is.** The mapping had only
ever been pinned as a pure function, so reverting the fix's *effect* in `onSignRectPicked` — its
only production caller — left the whole jsdom suite green; the sole test touching that path stubs
the method with `vi.fn()`. The harness that was said not to exist turned out not to need building:
`src/core/pdfTurboApp.ts` **imports cleanly under jsdom**, so
`Object.create(PDFTurboApp.prototype)` plus own-property stubs shadowing `setMode` and
`_reopenSignModal` drives the real method and the real `_pageGeomForSign`. **Check whether the
untouched code can be driven before reshaping it for testability** — the plan's fallback was to
extract a seam, and that would have been the worse trade. One trap: `ui` is a prototype GETTER, so
it needs `Object.defineProperty`, not assignment. Sabotage-verified three ways, each landing
exactly where predicted: the crop-relative mapper fails only the origin case; dropping
`page.rotation` from `totalRot` fails only the rotation-composition case; returning
`[0, 0, vp.width, vp.height]` fails the `_pageGeomForSign` contract case *and* the origin case.

**`_pageGeomForSign`'s `rotation: 0` is pinned as a CONTRACT, not as a call.** It reads only
`vp.viewBox`, and pdf.js stores `viewBox` verbatim whatever the rotation — so no input makes
`rotation: 0` change today's result, and an assertion on the call arguments alone would be a guard
that fails on a harmless edit and passes on a harmful one (the "two guards that could not fail"
shape this repo has already had to correct once). What the caller actually depends on is that the
returned box is the UNROTATED content box *carrying its origin*, and that is what is asserted, at
`/Rotate 90` where both wrong answers are distinguishable. The call-argument assertion is kept
beside it and **labelled in the test as intent documentation** — it exists so that a refactor to
`vp.width`/`vp.height`, the only way `rotation: 0` ever becomes load-bearing, has to change that
line deliberately.

### E-signing (Sprint 4, 2026-06-15)

`src/signing/*` produces a single visible PKCS#12/CMS signature
via **node-forge@1.3.1** [2026-09-28: `package.json` pins `^1.4.0`, and has since the first commit] (dynamically imported; pure-JS, runs in jsdom AND browser). `PdfSigner.sign`
reserves a fixed `/Contents` hex slot + `/ByteRange`, serialises without object streams, then splices the
detached CMS. **"Sign WITH edits"**: `signingHandler.ts` signs `app.assemblePdfBytes()` (the shared
downloadPDF assembly — edits/annotations/redactions/form-fills baked in — exposed on `exportService`),
NOT the raw source. Encryption is intentionally NOT applied to the assembled bytes (the signer needs a
plain stream for its ByteRange; encrypt-then-sign is out of v1 scope). Output is **download-only**
(`<base>-signed.pdf`) — NO auto-resign (rejected as a security/trust anti-pattern: re-editing a signed
PDF must visibly invalidate the signature, never silently re-sign). **Re-signing an already-signed PDF
is refused (S3, 2026-06-15)**: the exported `isPdfSigned(bytes)` detects a `/ByteRange` + sig SubFilter and
`PdfSigner.preflight` throws a typed `ALREADY_SIGNED` SignError (pdf-lib's full re-save would otherwise
corrupt the existing ByteRange with an opaque crash). `.p12` bytes are zeroed after signing;
the password field is cleared on close. `buildSignOptions` is the pure 1-based-UI→0-based-signer map.
**S-FLOW cert-free pre-flight (2026-06-15)**: `PdfSigner.preflight(bytes, page, rect)` runs the
cert-INDEPENDENT checks (already-signed + page-index + rect-bounds) and is called by `pdfTurboApp.signPdf` [2026-09-28: now by `SigningHandler.runSignFlow`, since `dfbe86b`]
**BEFORE** any certificate is generated/loaded — so an off-page rect or already-signed PDF shows the error
and bails WITHOUT downloading an orphan generated `.p12`/`.pem` (the prior bug). `sign()` reuses `preflight`
internally (DRY; standalone API stays safe). The generate-mode password is **no longer wiped in the
`finally`** (only on `closeSignModal`) — wiping it made a naive retry silently bail at the `if (!genPw)`
guard while a stale error stayed on screen. `signingHandler.sign(form, preassembled?)` accepts the
already-assembled bytes so the app preflights and signs the SAME bytes (one assembly). Guard:
`tests/signing/preflight.test.ts`.
Wired: `signBtn` + `signModal`; `SignErrorCode`→`sign.error.<CODE>` i18n.
**Generate-a-cert-on-the-spot (2026-06-15)**: the sign modal has a source toggle —
"Use my .p12" vs "Generate one now". `src/signing/certGen.ts` `generateSelfSignedP12`
(node-forge, lazy) makes an RSA-2048 key + self-signed X.509 (full subject: CN/O/email/C)
packaged as PKCS#12, feeds the SAME `PdfSigner` (no signer change — it only wants
`{p12,passphrase}`), and the app downloads the `.p12` + `.pem` for reuse/sharing. Self-signed
⇒ readers show "validity unknown" until trusted (surfaced via `modal.sign.genTrustNote`).
Guards: `tests/signing/certGen.test.ts` (round-trip: generated p12 actually signs) +
`tests/browser/cert-gen.browser.test.ts` (real-Chrome keygen+sign).
**NOT yet supported**: TSA timestamp, LTV/DSS, multi-signature rounds. A CA-trusted signature needs no
code: it comes from a CA-issued `.p12` on the "Use my .p12" path; only a GENERATED cert is self-signed.
PAdES-B-B exists since limits row 24 — see § "PAdES-B-B, and the ByteRange hole that failed every signature".

### PAdES-B-B, and the ByteRange hole that failed every signature — limits row 24 (2026-09-27)

`SignOptions.profile: 'pades'` writes `ETSI.CAdES.detached`; the default stays `adbe.pkcs7.detached` until the
developer's Adobe Reader check (limits row 29 — both samples are in `var/claude/acrobat-pack/row24/`). node-forge's
`_attributeToAsn1` encodes only contentType, messageDigest and signingTime, so `cms.ts` `buildPadesDer` builds the
SignedData from forge's ASN.1 primitives: signed attributes contentType, messageDigest and ESS signing-certificate-v2
(RFC 5035: the SHA-256 of the embedded certificate, `hashAlgorithm` OMITTED because DER forbids encoding its DEFAULT,
and `issuerSerial` with the issuer as `[4] EXPLICIT` Name), DER-sorted, and NO signingTime (ETSI EN 319 142-1 — the
claimed time is `/M`, which the dictionary already carries). Issuer and serial are copied from the certificate's own
ASN.1, never rebuilt. `cmsVerify` and forge's `messageFromAsn1` still parse the result.

**Measuring it found a defect in EVERY signature this app had ever produced.** `computeByteRange` covered the
`/Contents` string's `<` and `>`, so the hole was the hex digits only. pyHanko sizes the hole as the whole string
(`len(contents) * 2 + 2`) and judged both profiles "does not cover the entire file" → INVALID, while calling them
cryptographically sound [Verified: its `evaluate_signature_coverage` and the measured verdict]. That the spec and
other signers leave the delimiters out is [Unverified: recalled, not read here]. Fixed at the origin, so the default
profile, PAdES and the unwired incremental signer all changed; both profiles now read `ENTIRE_FILE`, bottom line valid,
and an incremental double-sign reads signature 1 `ENTIRE_REVISION` (form filling — the second field) and signature 2
`ENTIRE_FILE`, both valid [Verified 2026-09-27, one probe run, not a committed test]. The old hole signed MORE bytes
than required, never fewer, so it was a conformance failure, not a tamper gap; `SECURITY.md` discloses it for files
already signed. [Unverified: whether Adobe Reader accepted the old hole — no Reader here; row 29 checks the new one.]

Evidence, and what each piece can see. `tests/signing/pades.test.ts` (6) reads the structure back from the signed
bytes. `tests/tools/padesPyhanko.test.ts` runs pyHanko and `openssl cms -verify -cades` and is inert unless
`PYHANKO_PYTHON` names a Python with pyHanko (not in CI; its header has the two-line setup). `-cades` matters: plain
`openssl cms -verify` never reads the ESS attribute — the default profile fails `-cades` with "missing signing
certificate attribute", which is the proof the check exists. `cmsVerify` reads only messageDigest and the RSA
signature, so it is not a check of the ESS half. A real-browser case in `signing.browser.test.ts` covers the bundle.
Sabotage, predicted first, each landed and restored with `cmp`: ESS hash over wrong bytes → the ESS case + the gated
test; signingTime kept → the attribute case only (neither validator checks the PAdES baseline); attributes unsorted
AND reversed → the attribute case only (openssl and pyHanko both accept an unsorted SET — only the byte pin sees it);
explicit `hashAlgorithm` → the ESS case only; `[4]` implicit → the ESS case + the gated test (pyHanko throws matching
issuer and serial); the old hole → 2 jsdom + the browser case + the gated test; SubFilter ignoring the profile → the
SubFilter case only; the profile not reaching the CMS → 2 + the gated test (`-cades`). Removing the sort alone is
EQUIVALENT: the builder already lists the attributes in DER order, so no byte changes — keeping the sort with the
ESS attribute listed first stays green, which is what shows the sort works.

**TSA, probed and not wired.** 12 public RFC 3161 servers, POSTed a real `application/timestamp-query` with the
production `Origin` [Verified 2026-09-27, curl]: 9 answered with a token and NO `Access-Control-Allow-Origin`, so a
browser cannot read the reply; two did not answer. The tenth, the only one with CORS, `rfc3161.ai.moda` — an aggregator proxy, not a CA's TSA —
echoes ANY origin. 8 of the 12 are `http://`, which an `https` page may not fetch anyway [Inferred: mixed-content
policy, not run in a browser]. Wiring any TSA needs two rulings: the CSP `connect-src 'self'` and a document HASH
leaving the device (the nothing-uploaded promise). LTV needs revocation fetches — the same two.


### Approval caption + guided Signers panel (F-D D1/D2)

> **[Re-checked 2026-09-28]** the `locales/ar.json` and `placementManager.ts` line citations below have drifted — cite the key (`mentionDefault`) and the method (`commitPlacement`).

A drawn `SignatureElement` carries an OPTIONAL
caption (`signer`/`mention` default "Lu et approuvé"/`signedDate`); `buildSignatureCaptionLines` (pure) is
shared by the DOM render and the export bake (`pdfElementRenderer`) — caption ABSENT ⇒ byte-identical, and
`toJSON` omits the keys unset (NO schema bump). D2 = `src/ui/signersPanel.ts` (👥 `signersBtn`, gated
`VITE_FEATURE_SIGNERS`; mirrors batesPanel — own focus-trap/Esc/backdrop, no preview) is a **guided wizard**:
fill name+mention(+date) → `buildSignerCaption` → arms `pendingSignatureCaption` → `setMode('addSignature')`
opens the pad → `commitPlacement` (placementManager.ts:196) reads/applies `{...caption}` then CLEARS it.
Repeat per signer — the PAGE is the roster (no separate list). **Non-obvious leak guard:** the plain ✍ click
(toolBinder) + `S` shortcut (keyboardBinder) + pad-cancel (`SignatureManager.closeModal`) ALL clear
`pendingCaption` first, so a plain signature can NEVER inherit a panel caption (provable invariant; guards in
`tests/ui/signersPanel.test.ts`, `placementSignatureCaption.test.ts`, `keyboardBinder.test.ts`,
`signatureManager.test.ts`). **Remote round-robin**: each signer draws → exports (D1 bakes the sig into page
content) → sends to the next, who opens it and adds theirs; the 🔏 crypto seal applies ONCE, LAST (re-export
after sealing invalidates it — `ALREADY_SIGNED`). Visible sigs = approval-stamp grade, NOT tamper-evident.
**D3 spike (2026-06-18) — true N-party CRYPTO co-signing is REACHABLE, NOT a structural ceiling.**
`src/signing/incrementalSigner.ts` (EXPERIMENTAL, **unwired**, `ALREADY_SIGNED` guard untouched) proves a 2nd
independent CMS signature can be appended via a hand-built **append-only incremental update**: read structure
with pdf-lib (never re-save) → append new sig dict + field + new-revision page/AcroForm + classic incremental
`xref`/`trailer << … /Prev >>` → reuse `byteRange.ts` primitives + `buildDetachedCms`. The prior "ceiling" was
mis-attributed: pdf-lib's `save()` renumbers objects (kills sig-1), but that's the *tool's serialiser*, not the
PDF format. Sig-1 survives because its `/ByteRange` ends at the original EOF (untouched by the append). Guarded
by `tests/signing/incrementalSigner.test.ts` (append-only prefix byte-identical, BOTH `/ByteRange` digests
validate, pdf-lib re-parses). **Caveat:** proves ByteRange-digest correctness + append-only preservation;
Adobe/DSS acceptance is UNVERIFIED in-repo (no Acrobat) → keep `ALREADY_SIGNED` until manual verification.
**In-repo hardening H1–H4 DONE (2026-06-18, still unwired, `ALREADY_SIGNED` untouched):** **H1** NEW
`src/signing/cmsVerify.ts` `verifyAllSignatures(bytes)` cryptographically re-checks EVERY embedded sig via
node-forge `rawCapture` (no brittle `p7.verify()`) — messageDigest authAttr === SHA-256(ByteRange span) AND
the authAttrs RSA-verify against the **CMS-embedded** signer cert (`p7.certificates[0]`); the auth-attrs are
re-DER'd wrapped in a **UNIVERSAL SET (0x31)**, NOT the `[0]` IMPLICIT tag (the classic forge-verify trap) —
a tamper test (flip a covered byte → `digestMatches:false`) proves it's real, not rubber-stamp. Kept OUT of
the `index.ts` barrel (mirrors `incrementalSigner`). **H2** `addIncrementalSignature` now preflights via the
shipped `validatePageIndex`/`validateRect` (typed `INVALID_PAGE`/`INVALID_RECT`) but deliberately does NOT
call `isPdfSigned` (it MUST accept an already-signed PDF — that's the point). **H3** exported
`assertClassicXref(bytes, startxrefOffset)` refuses xref-STREAM / hybrid inputs (peek at the offset, require
the literal `xref` keyword) with NEW typed `SignError('UNSUPPORTED_XREF')` (added to the union + 3 locales,
ar reviewed 2026-07-30; `signingHandler` maps `sign.error.${code}` dynamically so it's additive). **H4** coverage:
two DISTINCT certs (each sig verifies against its own embedded cert), triple-sign N>2 (3 ByteRanges valid,
append-only prefix preserved), multi-page. `beforeAll` gets 60s (two RSA-2048 keygens; hookTimeout ≠ the 30s
testTimeout). Classic-xref + ASCII-object only remains the documented input contract. **Approval model B (D1/D2) stays the default**
for the no-backend tool; D3 is now an opt-in productionisation candidate. Editable free-text caption date = v1b.
**Arabic `modal.signers.mentionDefault`/labels: accepted by the 2026-09-13 WS3 closure ruling** — see
§ i18n. The key has an Arabic value (`locales/ar.json:442`) and predates the 2026-07-30 sign-off; whether
that pass covered it was never provable, and the ruling closed the question rather than re-reading it. Note the prose said `mentionDefault` for two years — the actual key
is `modal.signers.mentionDefault`, which is why a grep for the short name finds only `signersPanel.ts`.

### The phone signature pad — sign on the phone, scan it back, no server (2026-11-10/11)

Plan `docs/plans/phone-signature-pad.plan.md` (its Decisions Log is the ruling record). **Shape:** the ✍ modal's *Sign on
phone* panel shows a QR of the `pad.html` URL (built from `location` + base; parameters only in the `#fragment`, so a
cached page still matches); the phone draws on `pad.html` — its own Vite entry, same CSP, registers NO service worker,
a tap draws a dot (`dotOnTap`, phone only), ink from the PC (below) — and *Done* shows the signature as PTSIG v1
QR codes (1–4 frames, cycled every 1 s). *Start camera* on the PC reads them in any order; the strokes are replayed onto
`signatureCanvas` and **wait for Save** (no auto-save). *Import image* (the no-webcam route, fed by the phone's
*Download PNG*): `createImageBitmap`, size and pixel caps, the paper keyed out, ink colour kept, re-encoded to PNG (EXIF
dropped). **An image with at least 5% of its pixels fully transparent keeps its own alpha** (7b A2, ruling 2026-11-12 10:25; `hasOwnTransparency`,
≥ 5% of pixels fully clear, measured: the phone's PNG 73–95% for a signature, 8.5% for a pad-filling scribble; a paper
sheet with transparent rounded corners 0.2%): keyed on white, a yellow ink (luminance 226, 29 below the paper, `KEY_LO`
30) vanished and the import said "no ink found". Bounds: such a PNG carrying an opaque white box keeps
the box; a cross-hatch denser than 95% ink falls back to keying, where a light ink fades.
**A transparent PNG flattened on BLACK is keyed in reverse** (7b W22-F, ruling 2026-11-12 13:55; `isFlattenedOnBlack`,
`keyOutBlackSheet`). Found on the real phone: WhatsApp's photo mode re-encodes the pad's PNG as a JPEG, its clear
pixels black (848×339, no alpha, 94.5% near-black; the border's max channel ≤ 16 on 99.87%, 29 at most); keyed as
paper, the black round the strokes was kept and the yellow removed. Sent as a DOCUMENT it stays a PNG (W22). Detection:
≥ 90% of the border opaque with a max channel ≤ 32 (a flattened pad-filling scribble keeps 95.1% ≤ 24 at JPEG quality
0.5; an alpha-0 border never counts, so a dense PNG under the 5% share is not caught). The ink is what is BRIGHTER than
the black **by its max channel** — by luminance, pure blue (29) sits in the noise; alpha is the coverage `max channel /
the ink's` (flattening left `ink × coverage`), floored at 40 so JPEG noise never becomes faint ink and the trim stays on
the strokes; every kept pixel takes the ONE ink colour (the mean of the brightest tenth) — dividing pixel by coverage
blew up the JPEG's colour error at the edges. No ink brighter than 64 (fewer than 20 pixels: black ink sent as a photo,
nothing left to rescue) → refused as `flattened`, "send the PNG as a file". **Bound, pinned by a test:** a light sheet
framed in PURE black (a scanner's black lid, a screenshot with black bars round a photo of paper) passes the detection and its sheet is kept as the ink, the ink a hole; a
photo's surround is noisy and fails it. It was unusable BEFORE too, differently — measured on the same fixture through
the 2bd36d9 code: the ink kept, inside a thick black frame (box 484×294 for a 400×240 sheet); so the rescue traded no
working input. The ink colour is found with a 256-bin histogram of the max channel, not a sort (up to 4 M pixels).
Measured on the real file through the REAL Import of a running dev server: 4,679 opaque pad pixels, all yellow, none
near-black, no console error (`var/claude/w22/after-real*`, gitignored; before: the developer's desktop screenshot of
the black blobs, `before-desktop.png`). Sabotage, 9 mutants, each red where predicted.
**Only a FULLY opaque image is tested for flattening** (panel round 4 C1, ruled 2026-11-12 15:37; `isOpaque`). The
border test alone took a transparent PNG with an opaque black frame for a flattened one: a black stroke inside was
refused as `flattened`, a 50%-alpha yellow came back at alpha 255 (the reviewer's probe4, re-run through the real
Import before the fix — `var/claude/r4fix/`, gitignored). A flattened image has no alpha at all, so one pixel under 255
sends the image to the own-alpha rule instead. Guards: the `isOpaque` jsdom cases and the Chrome "own alpha is never read
as flattened" block, which also proves a flattened JPEG over the 2048 px cap stays opaque through the downscale and is
still rescued; the decoded bitmap is closed in a `finally`, the `flattened` refusal included (C5, a Chrome spy). Re-run
after the fix through the real Import: the WhatsApp yellow file 4,679 yellow pixels, none dark; the black one refused.
**Bounds, pinned in `signature-import.browser.test.ts` § "BOUNDS" and listed in KNOWN_ISSUES:** a paper scan saved with
clear corners (≈ 10%) keeps its sheet (C2); a 1 px straight stroke in a saturated non-yellow colour along the top or
left edge, sent as a photo, leaves about half the border black and is not detected (C3 — the pin asserts the border
SHARE, not pixel counts, which differ across Chrome builds); a white box inside a transparent PNG is kept, and a light
ink over more than 95% of an image under the 5% share is keyed away (K9).
**A refused import leaves a finished scan's status** (panel round 4 C4, ruling 19:57, which reversed the 10:33 plan):
"Signature scanned" clears only once an import has been DRAWN on the pad; a refused one leaves the scan on the pad, so
its status stays beside the refusal.
The result enters `currentSignature` through the EXISTING modal, so export, redaction and signing code are
untouched: no persisted field, no `SCHEMA_VERSION` change.

**The ink — the PC hands it over, the phone can change it, the PC's boxes follow the scan** (7b commit B, rulings
2026-11-12 09:56 / 10:15; `src/utils/signatureInk.ts`). The link's fragment carries `c` (6 hex), `w` (the PC's width box,
a whole 1–10, in PC canvas px) and `cw` (the PC canvas width, 200–4000); the phone draws at `w × padWidth / cw` CSS px,
so the PC's replay — which fits the phone's grid to `cw` — comes back at `w` (pixel-measured in Chrome: 6 ± 0.5). The
`cw` floor 200 is PTSIG's: the width travels in quarter grid units capped at 255, and at w = 10 a `cw` under 162 passes
it. The phone reads the fragment strictly (each bad field → its default: black, 2, 500) and NEVER offers EXACT white (`#ffffff`) — not
from the link (`c=ffffff` → black), nor the recents, nor a custom pick; a near-white such as `#fefefe` passes (panel round 4
S4, a bound by ruling 09:56). One PTSIG ink per signature, so every ink change
repaints every stroke: on the phone always (`SignaturePad.repaint()`, never through `clear()`), on the PC only while
the pad shows a scan (`inkFollows`, set by `replay`, which now TAKES the replayed ink — the exact width, not a rounded
one). After a scan the boxes are written (`#sigLineWidth` = the width rounded and clamped) and the QR re-drawn — a
programmatic `.value` fires no `input`/`change` (only `INK_SET_EVENT`, for the swatch row: row 10 below). **The replayed width must not outlive the scan:** it comes from an untrusted QR
(up to about 31 px on a 500 px canvas) while the box shows at most 10, so `clear()` and `drawImage()` end following and
reset the pad's ink FROM THE BOXES (`onFollowEnd`). The boxes drive the pad on `input` with a clamped value and are
written back only on `change` (`signatureInkBoxes.ts`, bound in `modalBinder` for every user — the old bare `parseInt`
let NaN and 50 reach the pad). A tap on the ✍ pad (no `dotOnTap`) is no longer recorded: a repaint would make it a dot.
`hashchange` on the phone re-applies language and ink, and from the QR view returns to the draw view; the pad never
STORES a language (`initI18n({ store: false })`: a stored one would switch the editor's language on that phone).
**The visible default changed:** a link without ink (an old QR) draws black at 2 PC px — 2.5 phone px on a 368 px pad
used to replay at about 3.4.

**The ✍ modal's colour swatch row** (plan row 10, ruling 2026-11-12 09:56, plan approved 2026-11-16 08:38;
`src/ui/signatureSwatches.ts`). `#sigSwatchRow` sits BESIDE `#sigColor`'s `<label>`, never inside it (a button is a
labelable element, invalid there, and a click on a label's content opens the native picker); `#sigColor` stays visible,
as the toolbar's box does. The swatches: `COLOR_PRESETS`, then the shared recent colours, then the box's own colour when
it is none of them, never exact white (the phone pad's rule), then a custom swatch that clicks the native picker; the
box's colour carries `aria-pressed="true"` and a blue ring (`editor.css` `#sigSwatchRow …[aria-pressed="true"]`, as `pad.css` `.pad-swatch`; the first
screenshots showed the mark was only announced), and the group is named by the "Color:" span (`aria-labelledby="sigColorLabel"`).
A swatch click sets `#sigColor` and dispatches its `input` and `change`, so the pad and the phone link follow through
their existing listeners — the phone link only through `change` (`inkBoxes.onChange`, while the phone panel is open). Like
the native box, a swatch sets the ink of the NEXT stroke: a hand-drawn stroke is not repainted (only a followed scan
is). Only a native-picker pick joins `pdfturbo.recentColors` (a synchronous `picking` flag keeps the swatch's own
`change` out), as on the phone pad; the toolbar's and the text-background rows, unlike these two, also record preset clicks (`main.ts`, `textOptionsPopover.ts`). The row re-renders on the box's
`input`/`change`, on `INK_SET_EVENT` (fired by `inkBoxes().set`, a scan) and on every open (`onSignatureModalOpened`, so
a recent colour picked in the toolbar meanwhile shows). **Focus survives a re-render** (6C advisor finding): every re-render replaces every button, and the swatch just clicked
(or the custom swatch while the native picker fires `input`) held keyboard focus — it fell to `<body>`, outside the
dialog's focus trap, whose keydown listener is ON the dialog (`focusTrap.ts`), so Tab could leave the dialog (inferred from
`focusTrap.ts`, not observed: the guards pin that focus stays on the swatch). `render()` hands
focus to the replacement of the same colour (the custom swatch if that colour is gone) and never pulls focus in from
elsewhere. Guards: `tests/ui/signatureSwatches.test.ts` (13), the
`onOpened` case in `tests/core/signatureManager.test.ts`, and the row-10 case in `tests/browser/pad-ink.browser.test.ts`
(pixels: the next stroke red; the open phone link's `c=ff0000`; the mark follows a scan) and its 6C case (REAL Enter
on a swatch under the real `trapFocus`: focus stays on the swatch; its Tab lines did not run under the mutant). Sabotage, each restored
byte-exact (`var/claude/pp-row10/sab-*.log`): no `change` dispatch → 1 jsdom + the Chrome case (its first draft opened
the phone panel AFTER the click and stayed green: the link then reads the box whatever fired); white kept → 3; a
preset click recorded as recent → 2; no `INK_SET_EVENT` → 1 + the Chrome case; no open listeners → 1; `aria-pressed`
always false → 5; the refocus off → 2 jsdom + the Chrome 6C case (focus `''`, not `#ff0000`); the ring's selector
made `"false"` → the CSS pin. No `input` dispatch reds only the jsdom event-order case: the box's `change` listener also sets the
pad's colour. **An empty canvas column reads rgb [0,0,0]**: `measure()`'s colour proves black ink only with a thickness
above 0 — the first draft's control "passed" with strokes that missed a canvas the open phone panel had moved.

**Full screen on the phone pad** (plan row 11, phone half; rulings 2026-11-12 19:09 / 23:09 / 23:15). ⛶ puts `pad-full`
on the root: the title, hint and ink controls hide (pad.css), the column takes a FIXED height (`100vh`, then `100dvh`,
safe-area padding: `viewport-fit=cover`), and the pad is sized from a MEASURED drawing box — `min(box width, box height ÷
0.4)`, no 600 px cap — with the canvas positioned inside the box so it cannot feed that measurement. Full mode re-lays
out on a height change too (it shows no text input; normal mode stays width-only for the keyboard). The rotate hint
(upright only) is hidden or shown BEFORE the box is measured. Where `document.fullscreenEnabled`, the page also asks for
fullscreen and then `screen.orientation.lock('landscape')`; the grant reads the state AT the grant — left meanwhile → it gives the fullscreen back, in full
mode (still, or entered again before it) → it locks; only a stay that ASKED for fullscreen undoes it on leaving (`requested`:
the CSS-only path never calls `unlock`/`exit`, 6C round 2), and `unlock` follows only a lock that RESOLVED (`locked`; a lock landing
after the pad left is released then; in `browserFullscreen` a MISSING `lock` resolves too, and its `unlock` is missing
as well) — Done leaves before the QR shows, and `unlock()` after a refused lock was measured only on desktop Chrome (no
throw, the Chrome file through `365470d`), never on Safari, which refuses `lock()` (6C round 3). The `.catch` on that chain is the CSS-fill fallback and is MEASURED in Chrome
(`pad-fullscreen.browser.test.ts`): a request without a gesture rejects `TypeError: Permissions check failed`, the lock
on a desktop `NotSupportedError`; the runner's iframe allows fullscreen, so the Chrome file takes the real default
path (pinned: `fullscreenElement` is `HTML`, the iframe stays 800 × 360). **`active()` is `Boolean(fullscreenElement)`,
not `!== null`:** the property does not exist where the API does not (iPhone Safari — jsdom likewise), and `undefined
!== null` made Exit and Done call a missing `exitFullscreen` and throw, leaving the pad at its full size (6C round 1;
the jsdom default-wiring case, red first, and its mutant); `leaveFull` also lays out BEFORE the platform calls. Exit, Done and a `fullscreenchange` with no element (Android back, Esc) leave; Done
leaves FIRST, so the QR — and a too-large error — show on the normal page. **The QR fits the height too** (`qrSide`:
the room below its top, 12 px kept): measured on a 915 × 412 phone the old 469 px QR ran to 519 px; now 344 px, read back
by zxing, and a full 909-character frame reads at that side at dpr 1. It is re-fitted on ANY resize that changes
its side (`onResize`), not only through the pad's width-keyed layout: after a Done from real fullscreen the bars come
back and only the height shrinks (6C round 2) — pinned in real Chrome (800 × 360 → 800 × 300: the QR smaller, whole and read
back) and measured on a 915 × 412 phone: 344 px ending at 394, then at 356 px high 281 px ending at 331. PTSIG never sees the pad size (the grid's longer
side is always 1023), pinned at 1150 × 460. Two buttons with their own keys, not a text swap, so a language change while
full re-translates both; focus moves to the counterpart. Sabotage: 16 mutants (9, then 1, 4 and 2 in 6C rounds 1–3), each
red where predicted (read off the console; the output was not retained — panel round 5 K5). **A box with no room never sizes the pad** (row 8, panel round 5's lead, 2026-11-15). `padWidth()` floors at 1 px, so a
drawing box that measured 0 high (a viewport too short for the buttons — reproduced in real Chrome at 800 × 40 in full
mode) gave `setSize(1, 0)`, and `setSize` rescales the strokes by `min(w/old.w, h/old.h)` = 0: every stroke one point,
for good, while Done stayed enabled. Normal mode had the same hole for a root of width ≤ 0. `layout()` now skips any
size under 1 px in either dimension (both modes) and leaves `laidOutWidth`, so the next resize with room lays out;
`setSize` itself refuses such a size (a no-op — the PC modal half of row 11 will be its second caller); and the pad's
line width before any layout is the PC width, never negative. **Bound:** a tiny DRAWABLE size (box 776 × 1 → pad 2 × 1)
is laid out, and its rounded aspect (0.5, not 0.4) moves the strokes off centre on the way back. Guards: 3 cases in
`tests/pad/padPage.test.ts` and 1 in `tests/utils/signaturePad.test.ts` (red first), and one real-Chrome case in
`pad-fullscreen.browser.test.ts` that asserts the box really measured 0 and the stroke's ink spans > 400 px after the
room returns. Its before/after screenshots (`var/claude/qa-shots/row8/`) were taken ONCE and the committed case takes
none: with its two `page.screenshot` calls, every cold full browser run that executed tests went red — 3 of 3, starting
at load ≈ 31, 23 and 7.9, OTHER files failing to import (a fourth aborted before any test, an iframe never ready, and
proves nothing). Without them: 4 green (load 13 and 16.5 locally, CI on `a2863a7`, a cold run at load 12→25 on 2026-11-16)
and 1 red — the row-9 gate, ONE file (`ceilings`) at load 23 (`var/claude/pp-row8/{gate,ab-A2,ab-A4,ab-B,ab-A3}.log`,
`var/claude/pp-row9/{gate,br-cold}.log`). So the screenshots are not shown to be the trigger — the counts only lean that
way; the shape is the same as the dropped `prune-flate` file's (`redaction.md`), and the mechanism is not traced. Sabotage, each restored byte-exact
(`var/claude/pp-row8/sab-*.log`): no layout guard → 2 (the line width, re-scaled to a pad never laid out); no `setSize`
guard → 1; the guard testing the width only → 1; no line-width floor → 1; both guards off → the Chrome case
(`['1px','0px']`). **Walked on a real Android phone 2026-11-13** (Chrome, LAN dev server at the R4-3 6C commit; plan
W24–W30, the developer's report): the ⛶ glyph renders; ⛶ goes real fullscreen and turns to landscape; Exit and Done EACH
release the lock (the page follows to portrait); after a landscape Done the QR is whole, stays whole while the URL bar
hides and shows, and the PC webcam reads it. **Not walked: iPhone Safari (the CSS fill, the rotate hint — on Android the lock
turns the page, so the hint never shows), iPad, and Android's back gesture out of full screen** (W31).

**Full screen in the PC ✍ dialog** (plan row 11, PC half; rulings 2026-11-12 19:09, 2026-11-16 11:08: Save and an empty
Save leave full screen FIRST, ⛶ at every width). `src/ui/signatureFullscreen.ts`, wired in `modalBinder.ts`. ⛶ (in the
actions row, the phone pad's `pad.fullscreen` / `pad.exitFullscreen` keys) sets `sig-full` on the modal: the content
fills the viewport, the h2, ink settings, sources and Cancel are hidden by CSS AND made `inert` (the attribute: jsdom has
no `inert` property, and `focusTrap.ts` reads `[inert]`), focus moves to Exit, the phone panel is closed through its own
button (that stops the camera, so no scan lands mid-stay). The browser half is the phone pad's, extracted to
`src/utils/fullscreenSession.ts` (stale-grant guard, unlock only after a resolved lock, the CSS-only path undoes nothing;
`tests/utils/fullscreenSession.test.ts`, the phone cases ported; `padPage.ts` re-exports its names).
- **dpr 1, and the normal size restored exactly.** The pad gets `setSize(w, round(0.4w), 1)`, `w = floor(min(box width,
  box height ÷ 0.4))` from `#sigCanvasBox` (the canvas absolute inside it, so it does not feed its own measurement), on
  entry and on every `resize` while full. dpr 1 because the phone link's `cw` (`inkBoxes.get`) and Save's
  `signatureNatural` read `canvas.width`; leaving restores the size captured at entry, then `resetSize()` drops `_size`
  and the inline px so the next `openModal` assignment is the size again.
- **Width scale k = full width ÷ normal width, re-derived at every fit** (`lineWidth × next / k`, never compounded), so a
  scan's 3.4 comes back 3.4. `bindSignatureInkBoxes` takes a `scale()` hook and applies it to EVERY width it hands the
  pad — `onFollowEnd` (Clear after a scan) included, which the first design missed (3C advisor) — and an emptied box
  takes back `pad.lineWidth ÷ k`. The box always shows normal-size px.
- **An imported image survives a re-size:** `SignaturePad` keeps it (`_image`), `setSize` and `repaint` paint it
  (contain, centred) before the strokes, and `_wipe` (clear, replay) forgets it.
- **Leaving:** Exit, Esc, a `fullscreenchange` with no element, Save (`SignatureManager.onBeforeSave`, before the
  empty check — one path, the empty warning then shows on the normal dialog) and every close (`onSignatureModalClosed`,
  a backstop). **Esc in full leaves full screen and never closes the dialog** (`keyboardBinder.ts`: Exit visible →
  click it, before the close) — closing would throw the signature away.
- **Two layout traps, both measured in real Chrome.** (1) `base.css` makes every box `border-box`, so the inline width
  `setSize` writes included the 2 px border and the W px buffer was drawn into W − 4 px, off the pointer: full mode sets
  `content-box` (the normal dialog is untouched — its pre-existing 4 px scale is not this row's). `max-width: none`
  lifts `overlay.css`'s 500 px cap for the same reason. (2) **The first-visit storage notice (`#storageBanner`, fixed at
  the bottom, z-index 9000) covered the full-screen action row** — Save unclickable, found by the real-app drive, not
  by the geometry checks (the buttons were "inside the viewport", just under the notice). Full mode is `z-index: 9998`:
  over both notices (9000, 9100) and the DOCX editor (9500), under the timed toasts (9999; an info toast, 2.5 s, can
  cover the Save corner briefly — the mode hint shows at open; `#toast` is `pointer-events: none`, so it hides Save for
  that time but never takes its click). The ruled 414 px normal-dialog overlap (the Known
  issues line below) is unchanged.
- **`focusTrap.ts` now skips controls inside an `[inert]` or `[hidden]` ancestor:** it filtered each control on its OWN
  computed display, so the hidden settings still counted and Tab from Save went nowhere (3C advisor;
  `tests/utils/focusTrap.test.ts`, the first test of that file).
- **Measured** (`var/claude/pp-row11pc/full.mjs` on the built app, `var/claude/qa-shots/row11pc/`; before =
  `qa-shots/row10/final-*.png`): 1280 × 900 pad 500 → 1236 × 494, real fullscreen granted; 414 × 860 333 → 370 × 148
  (portrait is width-bound: only a landscape lock widens it). Drawn box = buffer, Clear / Exit / Save on top with the
  notice up, Esc → dialog open at its normal size, Save from full → normal width, closed, the signature placed, 0
  console errors. **Bound:** at 414 px the normal dialog's "⛶ Full screen" wraps to two lines (legible, no overflow).
- **Guards:** jsdom `tests/ui/signatureFullscreen.test.ts` (14: the real dialog markup, and two source pins on the `modalBinder` wiring), `tests/utils/focusTrap.test.ts`
  (3), cases in `signaturePad`, `signatureInkBoxes`, `signatureManager`, `keyboardBinder` tests; real Chrome
  `tests/browser/signature-fullscreen.browser.test.ts` (4: layout + `elementFromPoint` + axe at 1280 and 414 with the
  notice shown, the stroke width 4·k → 4 px and its place, real Tab/Shift+Tab). Sabotage, each restored byte-exact
  (`var/claude/pp-row11pc/sab-*.log`): trap inert filter → 2; `onBeforeSave` loop → 1; `onFollowEnd` unscaled → 2; the
  emptied box not divided → 1; k compounded → 1; no `resetSize` → 1; Esc check → 1; image not repainted by `setSize` →
  2; image kept by `_wipe` → 1; `content-box` → 2 (Chrome); `max-width: none` → 2 (Chrome); the `onSignatureBeforeSave` wiring → 1; the phone panel clicked even when shut → 1. **The deploy gate drives it too:** the crawl finds ⛶ hidden (its unwind's
  Escape closed the dialog, as for Clear and Cancel — `ui.md` § "`/pdf-qa-sweep` reaches 66 of 141 controls"), so the
  QA sweep's signature scenario is now `draw → full screen → exit → clear → cancel`: ⛶ must widen the pad with the ink
  kept, Exit must restore the normal width with the dialog open (61 of 146 controls, was 59). Sabotage on a rebuilt app
  (`leave` restoring normal + 10 px): `FAIL sigExitFullBtn — Exit did not restore the 500 px pad (now 510 px)`, ⛶
  still PASS (`var/claude/pp-row11pc/sab-S14-sweep-exit.log`). **Not walked:** a real
  Esc/F11 on desktop Chrome and Firefox out of real fullscreen (plan walk item; Playwright's Escape exercised the
  `keydown` path with fullscreen granted).

- **Nothing is uploaded:** the only phone → PC channel is QR codes on the phone's screen, or the PNG the user moves by hand (*Download PNG*); `zxing-wasm`'s reader wasm is
  self-hosted (`locateFile` → the bundled URL), never its CDN default, which `connect-src 'self'` would block anyway.
- **The PTSIG CRC-32 detects misreads; it authenticates NOTHING.** A scanned QR is untrusted input: the PTSIG decoder is strict
  (length cap before base45, ≤3-byte canonical varints, 256 strokes / 1024 points checked before reading, every point on
  the grid, no trailing bytes, a typed error code per failure), fuzzed with re-sealed mutated bodies, and its output is
  only ever drawn onto a canvas. A frame of another format asks the user to refresh the phone page. zxing-cpp's reader,
  which turns a camera frame into that text, is third-party and NOT fuzzed here: it runs in its wasm sandbox and returns
  only text (milestone panel round 1, 2026-11-11 — `SECURITY.md` said "the QR decoder is fuzzed").
- **Budget:** one QR of version 19 at EC M (909 alphanumeric chars = 606 bytes), measured on the developer's
  1280×720 webcam; a bigger signature is simplified (Ramer–Douglas–Peucker, 1–4 grid units), then split, up to 4 frames.
- **Camera:** `getUserMedia` FIRST, the lazy wasm after (a refusal costs no download); one `finish()` stops every track
  on every exit — Stop, modal close, panel collapse, an import, a hidden tab, a track that ends. A refused or missing
  camera is shown in the panel and NEVER logged with `console.error`: the QA sweep fails on a console error. (zxing
  ITSELF logs one when its wasm fails to load — a real failure, reported as 'failed', so the sweep should flag it.)
- **Flag `phonePad` is ON by default since step 7b commit C (2026-11-12)**, after the walk on the developer's phone and
  the PC webcam (W6–W15 on 2026-11-11, W17–W23 on 2026-11-12; W16, a native Arabic read, stays open). It defaulted OFF through a per-key `DEFAULT_OFF` set in `isEnabled` until then; that set is
  gone, so every flag defaults ON again and `VITE_FEATURE_PHONE_PAD=false` is the deploy kill-switch. **Its scope
  (panel round 4 K1/S3, ruled 15:37 — documented, not widened):** it removes the PC's entry points (Sign on phone,
  Import image, the camera); `pad.html` is its own Vite entry and stays built and served, so an old QR still opens
  it. No deploy path sets the variable today — to pull the feature, add it to the build env in `deploy.yml`.
- **Offline and an outdated phone:** `toolchain.md` § "PWA is `registerType: 'prompt'`" (the 5c paragraph). Known, left
  as is by ruling: at 414 px on a first visit the cookie banner covers the modal's Save row (plan § Known issues).
- **Guards:** jsdom `tests/utils/{signatureStrokes,ptsigCollector,qrCanvas,signatureImage,signaturePad,signaturePng,signatureInk,i18nInitLang}.test.ts`,
  `tests/ui/{qrScanner,qrScannerZxing,signatureSources,signatureInkBoxes,phonePadGate}.test.ts`, `tests/pad/padPage.test.ts`, the CSP's
  `connect-src 'self' blob:` pin in `tests/security/csp.test.ts`, `tests/infra/{pwaOcrCaching,qaSweepRequireSw}.test.ts`; real Chrome
  `tests/browser/{pad-page,pad-fullscreen,pad-ink,signature-pad,signature-sources,signature-import,signature-scan}.browser.test.ts` (QR round trip,
  a fake camera with real zxing, image-import pixels, the ink PC → phone → PC measured in pixels); the QA sweep's phone
  pad pass on every deploy. 7b B was sabotage-checked 20 ways (each of the plan's eight mutants plus twelve more), each
  red where predicted. Its wiring in `modalBinder.ts` and `main.ts` (imported by no test) is pinned by a source check.
- **Not certified by execution:** the walk (W6–W15 2026-11-11, W17–W23 2026-11-12) drove the flag-ON DEV server over
  plain HTTP on the LAN, with the PC's test Chrome told to treat that origin as secure. The deployed HTTPS build was
  walked on 2026-11-12 (plan R4-4.1–4.7, developer-reported): the worker controlling `pad.html`, the pad offline, a scan
  from the offline phone, and the editor's Update prompt accepted then a fresh scan — that update changed no pad file,
  so it is NOT the two-build case. Never walked: a phone on an OLDER worker loading a NEWER pad offline, and the
  reverse (KNOWN_ISSUES § "From the phone signature pad"). The 41 Arabic keys
  (in the pending count, `toolchain.md` § i18n) have no native read.

### Names, boxes and certificates in a signature (whole-app audit, 2026-12-22)

- `node-forge` writes DN strings as PrintableString unless valueTagClass is UTF8, and when it PARSES a UTF8String it
  keeps raw UTF-8 bytes that its DN serialiser encodes again. Never rebuild SignerInfo's issuer from
  cert.issuer.attributes: copy the certificate's own issuer/serial ASN.1 (cms.ts issuerAndSerial). A CMS can pass a
  digest check and still match no certificate; tests/signing/identities.ts signerCertificateIndex checks that match.
- The signer certificate in a .p12 is the one whose modulus and exponent match the private key, never bag order
  (p12.ts). A key bag with a null key is a non-RSA key: UNSUPPORTED_KEY.
- The signature slot is found by identity (sentinel ByteRange directly followed by an all-zero /Contents of the
  reserved length), never as the first hex /Contents: annotations carry hex /Contents too. cmsVerify reads each CMS
  from its own ByteRange hole.
- Text in the signature dictionary goes through PDFHexString.fromText: PDFString.of does not escape parentheses or a
  trailing backslash.
- The slot is max(8192, cmsSizeBound(material)) bytes.
- The visible box is laid out in an upright frame (appearance.ts uprightFrame: on a /Rotate R page upright content is
  drawn at R degrees counter-clockwise). Three pens (appearanceDraw.ts): Helvetica for WinAnsi, arabicOverlay for
  Arabic it fully covers, else a picture of the line. The pdf-lib fork silently writes '?' for a character outside
  WinAnsi, and Noto Naskh has no Latin glyphs.
- Signing is refused while a Lock PDF password is set (sign.error.LOCK_ACTIVE): signed bytes are never encrypted.
- Pad: pointer coordinates are scaled by drawing size / client size, border excluded. The normal dialog re-fits on a
  width-only resize and at the end of leave() (signatureFullscreen.ts refit); a height-only resize (keyboard, URL bar)
  must change nothing. Hand-drawn strokes each store colour and width; the phone pad and a followed scan are one ink
  (_oneInk) because PTSIG carries one.
- PTSIG: pointer capture records points past the pad edge while the canvas hides them; the encoder cuts strokes at the
  edge (clipStroke), never clamps them.
- The signature box picks a pen per ROW, not per line (2026-12-22). The Arabic pen (arabicOverlay.ts) is used only
  when canDraw() holds for that exact piece of text: no bracket at a right-to-left level, the same order under the
  pen's first-letter direction as under the box's left-to-right one, and every left-to-right run encodable in
  Helvetica. Everything else is a canvas picture. Bound: a pictured row cannot be selected or searched.
- pdf-lib writes '?' for a character its font lacks and does not throw, so a try/catch around widthOfTextAtSize is not
  a coverage check.
- A test for Arabic drawing needs digits (U+0660 and U+06F0 ranges), a bracket, a trailing Arabic comma and a wrapped
  row. Plain words pass on a broken pen. A whole-row fontkit layout writes Arabic-Indic digits backwards.
- The Arabic font is not precached, so getArabicFont can reject offline. Signing must not depend on it.
- A signing run belongs to the open dialog. closeSignModal calls SigningHandler.cancelSignFlow. After every await in
  _assembleAndSign, check stopped() before downloading, showing or clearing anything. A disabled button is not a lock,
  because openSignModal re-enables it.
- The phone pad encoder cuts strokes half a line width OUTSIDE the pad (the ink still shows there), then moves those
  points onto the edge.
