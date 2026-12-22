/**
 * Signing handler — wires the e-signing core (src/signing) into the app.
 *
 * Flow (decision 2026-06-15, "sign WITH edits"): assemble the user's EDITED
 * document via app.assemblePdfBytes() (annotations/overlays/redactions/form-fills
 * baked in — NOT the raw source), produce a single visible PKCS#12/CMS signature
 * with PdfSigner, and download `<base>-signed.pdf`. Output is download-only — no
 * auto-resign (rejected as a security/trust anti-pattern: re-editing a signed PDF
 * must visibly invalidate the signature, never silently re-sign behind the user).
 *
 * 100% client-side: the .p12 bytes + passphrase only ever reach forge in memory;
 * nothing is uploaded. The cert bytes are zeroed in a finally block.
 */
import { PdfSigner, SignError, type SignOptions } from '../signing';
import { generateSelfSignedP12 } from '../signing/certGen';
import { t } from '../utils/i18n';
import { isPdfLoadRefusal } from '../utils/pdfLoadGuard';
import type { AppDOMRefs } from '../contracts/appDomRefs';
import type { IErrorReporter } from '../contracts/errorReporter';

/**
 * The sign modal's message for a failure. A load-guard refusal — thrown raw by the assembly, or wrapped by the
 * signer in `PDF_PARSE_FAILED` — is deterministic, so it is not shown as "Signing failed. Please try again."
 * (WS7 round 15).
 */
function signErrorKey(err: unknown): string {
  if (isPdfLoadRefusal(err)) return 'toast.pdfLoadRefused';
  if (err instanceof Error && err.name === 'ExportLayersConflictError') return 'toast.exportLayersConflict';
  if (err instanceof Error && err.name === 'ExportResourcesUnreadableError') return 'toast.exportResourcesUnreadable';
  return `sign.error.${err instanceof SignError ? err.code : 'SIGN_FAILED'}`;
}

/**
 * Role-interface the signing handler requires from the app (M2 #18/#19). Decouples
 * it from the concrete PDFTurboApp god-class — it owns the whole sign-modal flow
 * and reaches the app only through this seam. Mirrors the per-component context
 * convention (`ISignatureContext`).
 */
export interface ISigningContext {
  /** Current document filename (drives the `<base>-signed.pdf` output name). */
  readonly currentFilename: string | null;
  /** Drawn-signature data URL (✍ tool), or null — embedded into the appearance (F-C). */
  readonly currentSignature: string | null;
  /** The active Lock PDF password, or null. A signed file cannot carry it, so signing is refused while it is set. */
  readonly exportPassword: { user: string; owner: string } | null;
  /** Read-only DOM handles (sign-modal fields live here). */
  readonly ui: AppDOMRefs;
  /** Structured error reporter (toasts). */
  readonly reportError: IErrorReporter;
  /** Assemble the EDITED document (annotations/redactions/form-fills baked in). */
  assemblePdfBytes(): Promise<Uint8Array>;
  /** Close the sign modal + scrub credential fields. */
  closeSignModal(): void;
}

/** Raw values read from the sign modal. `page` is 1-based as shown in the UI. */
export interface SignFormInput {
  /** PKCS#12 (.p12 / .pfx) container bytes. */
  p12: Uint8Array;
  /** Passphrase protecting the container ('' for none). */
  passphrase: string;
  /** 1-based page number on which to draw the signature (UI-facing). */
  page: number;
  /** Appearance rect, PDF points, bottom-left origin. */
  x: number;
  y: number;
  width: number;
  height: number;
  reason?: string;
  location?: string;
  name?: string;
  /** Optional drawn-signature PNG bytes embedded into the appearance (F-C). */
  appearanceImage?: Uint8Array;
}

/**
 * Pure mapping: UI form values → signer {@link SignOptions}. Converts the
 * 1-based UI page number to the signer's 0-based index (clamped ≥ 0) and trims
 * optional strings (empty → undefined). No DOM, no crypto — jsdom-unit-testable.
 */
export function buildSignOptions(form: SignFormInput): SignOptions {
  const clean = (s?: string): string | undefined => {
    const trimmed = (s ?? '').trim();
    return trimmed.length ? trimmed : undefined;
  };
  return {
    p12: form.p12,
    passphrase: form.passphrase,
    page: Math.max(0, Math.floor(form.page) - 1),
    rect: { x: form.x, y: form.y, width: form.width, height: form.height },
    reason: clean(form.reason),
    location: clean(form.location),
    name: clean(form.name),
    appearanceImage: form.appearanceImage,
  };
}

/**
 * Decode a `data:image/png;base64,…` URL (the drawn-signature pad output) to raw
 * PNG bytes for embedding (F-C). Returns undefined for null / non-data-url / a
 * non-PNG mime — pdf-lib's appearance path embeds PNG only.
 */
export function dataUrlToBytes(dataUrl: string | null): Uint8Array | undefined {
  if (!dataUrl) return undefined;
  // #QA-2026-06-23 P3 #25 — accept PNG data URLs robustly: case-insensitive mime, optional
  // media-type params (e.g. `;charset=…`), and whitespace inside the base64 payload. Still
  // PNG-only (pdf-lib's appearance path embeds PNG); a non-PNG drawn signature returns
  // undefined → caller falls back to text-only, never a corrupt embed.
  const m = /^data:image\/png\b[^,;]*(?:;[^,]*?)?;base64,([A-Za-z0-9+/=\s]+)$/i.exec(dataUrl.trim());
  if (!m) return undefined;
  const bin = atob(m[1].replace(/\s+/g, ''));
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes;
}

export class SigningHandler {
  /** The run the open dialog is waiting for; null once the dialog was closed. */
  private _run: symbol | null = null;

  constructor(private readonly app: ISigningContext) {}

  /** The dialog was closed: a run still at work downloads nothing more and no longer touches the dialog. */
  cancelSignFlow(): void { this._run = null; }

  /**
   * Drive the whole sign-modal flow (moved out of PDFTurboApp.signPdf — M2 #19):
   * read the form, run cheap required-field guards, assemble the edited document
   * ONCE and run the cert-free preflight BEFORE any certificate work (S-FLOW: a
   * placement / already-signed failure must NOT generate a key or download an
   * orphan .p12), resolve the PKCS#12 material from the chosen source (upload or
   * generate-on-the-spot, downloading the generated .p12/.pem), then sign + close.
   */
  async runSignFlow(): Promise<void> {
    const ui = this.app.ui;
    ui.signError.style.display = 'none';
    const generate = ui.signSourceGenerate.checked;

    // The signed bytes are never encrypted, so a locked document would come out open (privacy-6).
    if (this.app.exportPassword) { this._showSignError('sign.error.LOCK_ACTIVE'); return; }

    // Cheap source-specific required-field checks first (no work to undo).
    const cn = ui.signGenCN.value.trim();
    const genPw = ui.signGenPassword.value;
    const certFile = ui.signCertInput.files?.[0] ?? null;
    if (generate) {
      if (!cn) { this._showSignError('sign.error.NO_CERTIFICATE'); return; }
      if (!genPw) { this.app.reportError.warn('toast.passwordRequired'); return; }
    } else if (!certFile) {
      this._showSignError('sign.error.INVALID_P12');
      return;
    }

    // Busy from the first click: assembling a large document takes seconds, and a second click signed it twice.
    ui.runSignModal.disabled = true;
    ui.signProgressRow.style.display = '';
    const run = this._run = Symbol('sign run');
    const stopped = () => this._run !== run;
    try {
      await this._assembleAndSign(generate ? { cn, genPw } : { certFile: certFile as File }, stopped);
    } finally {
      if (!stopped()) {
        ui.runSignModal.disabled = false;
        ui.signProgressRow.style.display = 'none';
      }
    }
  }

  /**
   * The part of {@link runSignFlow} that does work; every failure is shown in the modal, none is thrown. Once `stopped()`
   * the modal is closed, or open again for another run: nothing is downloaded, shown or read from it any more.
   */
  private async _assembleAndSign(
    source: { cn: string; genPw: string } | { certFile: File }, stopped: () => boolean,
  ): Promise<void> {
    const ui = this.app.ui;
    // The document being signed can be replaced during the waits below: its name and drawn signature are read now.
    const fileName = this._signedName(), drawn = this.app.currentSignature;
    // Parse placement ONCE; reused for both the preflight and the signer form.
    const page1 = parseInt(ui.signPage.value, 10) || 1;
    const rect = {
      x: parseFloat(ui.signX.value) || 0,
      y: parseFloat(ui.signY.value) || 0,
      width: parseFloat(ui.signW.value) || 0,
      height: parseFloat(ui.signH.value) || 0,
    };

    // Assemble + cert-free preflight BEFORE any certificate work (S-FLOW). On a
    // placement / already-signed (or assembly) failure: show the error and bail
    // with the typed passwords still intact for an immediate retry.
    let assembled: Uint8Array;
    try {
      assembled = await this.app.assemblePdfBytes();
      await new PdfSigner().preflight(assembled, Math.max(0, page1 - 1), rect);
    } catch (err) {
      if (!stopped()) this._showSignError(signErrorKey(err));
      return;
    }
    if (stopped()) return;

    // Placement is valid — now resolve PKCS#12 material from the chosen source.
    let p12: Uint8Array;
    let passphrase: string;
    let genName: string | undefined;

    if ('genPw' in source) {
      const { cn, genPw } = source;
      try {
        const gen = await generateSelfSignedP12({
          commonName: cn,
          organization: ui.signGenOrg.value,
          email: ui.signGenEmail.value,
          country: ui.signGenCountry.value,
          validityYears: parseInt(ui.signGenValidity.value, 10) || 1,
        }, genPw);
        if (stopped()) { gen.p12.fill(0); return; }
        // Download the .p12 (key + cert) and .pem (public cert) for reuse / sharing.
        const base = cn.replace(/[^\p{L}\p{M}\p{N}_.-]+/gu, '_');
        this._downloadBytes(gen.p12, `${base}.p12`, 'application/x-pkcs12');
        this._downloadBytes(new TextEncoder().encode(gen.pem), `${base}.pem`, 'application/x-pem-file');
        p12 = gen.p12; passphrase = genPw; genName = cn;
      } catch (err) {
        if (!stopped()) this._showSignError(signErrorKey(err));
        return;
      }
    } else {
      try {
        p12 = new Uint8Array(await source.certFile.arrayBuffer());
      } catch {
        // The file was moved, or its drive went away, since it was chosen.
        if (!stopped()) this._showSignError('sign.error.INVALID_P12');
        return;
      }
      if (stopped()) { p12.fill(0); return; }
      passphrase = ui.signPassword.value;
    }

    try {
      const signedCn = await this.sign({
        p12,
        passphrase,
        page: page1,
        x: rect.x,
        y: rect.y,
        width: rect.width,
        height: rect.height,
        reason: ui.signReason.value,
        location: ui.signLocation.value,
        name: genName ?? ui.signName.value,
        // F-C: embed the drawn signature (✍) if one exists and wasn't removed.
        appearanceImage: dataUrlToBytes(drawn),
      }, assembled, stopped, fileName);
      if (stopped()) return;
      this.app.closeSignModal();
      this.app.reportError.info('toast.signed', { name: signedCn ?? '' });
    } catch (err) {
      if (!stopped()) this._showSignError(signErrorKey(err));
    } finally {
      // Clear only the uploaded-cert passphrase here. The generate-mode password is
      // NOT wiped on a failed attempt (S-FLOW): wiping it made a naive retry bail at
      // the `if (!genPw)` guard in runSignFlow while the stale error stayed on screen. It is
      // scrubbed in closeSignModal() on success / modal close instead.
      // A stopped run's passphrase went with the dialog; what is there now was typed since.
      if (!stopped()) ui.signPassword.value = '';
    }
  }

  private _showSignError(key: string): void {
    this.app.ui.signError.textContent = t(key);
    this.app.ui.signError.style.display = '';
  }

  /** Trigger a browser download of in-memory bytes (used for generated .p12 / .pem). */
  private _downloadBytes(bytes: Uint8Array, filename: string, mime: string): void {
    const blob = new Blob([bytes.buffer as ArrayBuffer], { type: mime });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    link.click();
    URL.revokeObjectURL(url);
  }

  /**
   * Assemble the edited document, sign it with the supplied PKCS#12 material,
   * and download `<base>-signed.pdf`. The .p12 bytes are zeroed in a finally
   * block; the passphrase string cannot be scrubbed (JS strings are immutable) —
   * the caller clears the password input field after this resolves.
   *
   * @param preassembled  Already-assembled document bytes — passed by the app so
   *   it can preflight the SAME bytes before cert generation (S-FLOW) without
   *   re-running `assemblePdfBytes()`. Omitted callers assemble here.
   * @param stopped  Asked once the file is signed: true drops it instead of downloading it.
   * @param fileName  The download's name; omitted, it is read here, before the first wait.
   * @returns the signer common name (CN) on success.
   * @throws {import('../signing').SignError} on any validation/crypto failure.
   */
  async sign(form: SignFormInput, preassembled?: Uint8Array, stopped?: () => boolean, fileName = this._signedName()): Promise<string | undefined> {
    try {
      const assembled = preassembled ?? (await this.app.assemblePdfBytes());
      const { bytes, signerCommonName } = await new PdfSigner().sign(
        assembled,
        buildSignOptions(form),
      );
      if (stopped?.()) return undefined;
      this._download(bytes, fileName);
      return signerCommonName;
    } finally {
      form.p12.fill(0); // scrub cert material from memory
    }
  }

  private _signedName(): string {
    const base = (this.app.currentFilename || 'document').replace(/\.pdf$/i, '');
    return `${base}-signed.pdf`;
  }

  private _download(bytes: Uint8Array, filename: string): void {
    this._downloadBytes(bytes, filename, 'application/pdf');
  }
}
