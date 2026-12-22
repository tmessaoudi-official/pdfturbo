// @vitest-environment jsdom
/**
 * M2 #18/#19 — SigningHandler depends on a NARROW role-interface (ISigningContext)
 * and OWNS the full sign-flow orchestration (`runSignFlow`), which previously lived
 * inline in the PDFTurboApp god-class (untestable: needed a full app + real crypto).
 *
 * Here we build a fully-typed ISigningContext mock and unit-test:
 *   - sign(): preassembled-bytes path + p12 scrub (the #18 narrow surface)
 *   - runSignFlow(): required-field guards, the S-FLOW cert-free preflight bail
 *     (no orphan cert generation), and the generate→download→sign→close→toast path.
 * Crypto + cert generation are mocked; the real end-to-end path is the browser harness.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const preflightMock = vi.fn();
const signMock = vi.fn();
const generateMock = vi.fn();

vi.mock('../../src/signing', () => {
  class SignError extends Error {
    code: string;
    constructor(code: string) {
      super(code);
      this.code = code;
    }
  }
  return {
    PdfSigner: class {
      preflight(...args: unknown[]) {
        return preflightMock(...args);
      }
      sign(...args: unknown[]) {
        return signMock(...args);
      }
    },
    SignError,
  };
});
vi.mock('../../src/signing/certGen', () => ({ generateSelfSignedP12: (...a: unknown[]) => generateMock(...a) }));
vi.mock('../../src/utils/i18n', () => ({ t: (k: string) => k }));

import { SignError } from '../../src/signing';
import { PdfObjectDroppedError, PdfXrefMismatchError } from '../../src/utils/pdfLoadGuard';
import { SigningHandler, type ISigningContext, type SignFormInput } from '../../src/handlers/signingHandler';
import type { AppDOMRefs } from '../../src/ui/uiController';
import type { IErrorReporter } from '../../src/contracts/errorReporter';

function inp(value = ''): HTMLInputElement {
  const e = document.createElement('input');
  e.value = value;
  return e;
}

interface SignUi {
  signError: HTMLElement;
  signProgressRow: HTMLElement;
  signPage: HTMLInputElement;
  signX: HTMLInputElement; signY: HTMLInputElement; signW: HTMLInputElement; signH: HTMLInputElement;
  signReason: HTMLInputElement; signLocation: HTMLInputElement; signName: HTMLInputElement;
  signPassword: HTMLInputElement; signCertInput: HTMLInputElement;
  runSignModal: HTMLButtonElement;
  signSourceGenerate: HTMLInputElement;
  signGenCN: HTMLInputElement; signGenPassword: HTMLInputElement; signGenOrg: HTMLInputElement;
  signGenEmail: HTMLInputElement; signGenCountry: HTMLInputElement; signGenValidity: HTMLInputElement;
}

function makeUi(): SignUi {
  const cert = document.createElement('input');
  cert.type = 'file';
  const gen = document.createElement('input');
  gen.type = 'checkbox';
  return {
    signError: document.createElement('div'),
    signProgressRow: document.createElement('div'),
    signPage: inp('1'),
    signX: inp('10'), signY: inp('10'), signW: inp('100'), signH: inp('40'),
    signReason: inp(''), signLocation: inp(''), signName: inp(''),
    signPassword: inp(''), signCertInput: cert,
    runSignModal: document.createElement('button'),
    signSourceGenerate: gen,
    signGenCN: inp(''), signGenPassword: inp(''), signGenOrg: inp('Acme Inc'),
    signGenEmail: inp('a@b.c'), signGenCountry: inp('FR'), signGenValidity: inp('2'),
  };
}

function makeCtx(ui: SignUi) {
  const reportError: IErrorReporter = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), silent: vi.fn() };
  const assemblePdfBytes = vi.fn<ISigningContext['assemblePdfBytes']>().mockResolvedValue(new Uint8Array([1]));
  const closeSignModal = vi.fn();
  const ctx: ISigningContext = {
    currentFilename: 'doc.pdf',
    currentSignature: null,
    exportPassword: null,
    ui: ui as unknown as AppDOMRefs,
    reportError,
    assemblePdfBytes,
    closeSignModal,
  };
  return { ctx, reportError, assemblePdfBytes, closeSignModal };
}

describe('SigningHandler.sign — narrow ISigningContext (M2 #18)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    signMock.mockResolvedValue({ bytes: new Uint8Array([9]), signerCommonName: 'CN=Test' });
    globalThis.URL.createObjectURL = vi.fn().mockReturnValue('blob:x');
    globalThis.URL.revokeObjectURL = vi.fn();
  });

  it('signs preassembled bytes via the narrow context and scrubs the p12', async () => {
    const { ctx, assemblePdfBytes } = makeCtx(makeUi());
    const handler = new SigningHandler(ctx);
    const form: SignFormInput = { p12: new Uint8Array([1, 2, 3]), passphrase: 'pw', page: 1, x: 0, y: 0, width: 10, height: 10 };

    const cn = await handler.sign(form, new Uint8Array([7, 7]));

    expect(cn).toBe('CN=Test');
    expect(assemblePdfBytes).not.toHaveBeenCalled();
    expect(Array.from(form.p12)).toEqual([0, 0, 0]);
  });

  it('assembles when no preassembled bytes are supplied', async () => {
    const { ctx, assemblePdfBytes } = makeCtx(makeUi());
    const handler = new SigningHandler(ctx);
    await handler.sign({ p12: new Uint8Array([1]), passphrase: '', page: 1, x: 0, y: 0, width: 1, height: 1 });
    expect(assemblePdfBytes).toHaveBeenCalledOnce();
  });
});

describe('another document opened while one is being signed', () => {
  it('the file keeps the name and the drawn signature of the document that was signed', async () => {
    vi.clearAllMocks();
    globalThis.URL.createObjectURL = vi.fn().mockReturnValue('blob:x');
    globalThis.URL.revokeObjectURL = vi.fn();
    const ui = makeUi();
    ui.signSourceGenerate.checked = true;
    ui.signGenCN.value = 'Jean'; ui.signGenPassword.value = 'pw';
    const { ctx, assemblePdfBytes } = makeCtx(ui);
    const app = ctx as { currentFilename: string; currentSignature: string | null };
    app.currentSignature = `data:image/png;base64,${btoa('A')}`;
    preflightMock.mockResolvedValue(undefined);
    generateMock.mockResolvedValue({ p12: new Uint8Array([5]), pem: 'PEM' });
    signMock.mockResolvedValue({ bytes: new Uint8Array([9]), signerCommonName: 'CN=Jean' });
    assemblePdfBytes.mockImplementation(() => {
      app.currentFilename = 'other.pdf'; app.currentSignature = `data:image/png;base64,${btoa('B')}`;
      return Promise.resolve(new Uint8Array([1]));
    });
    const names: string[] = [];
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) { names.push(this.download); });
    try { await new SigningHandler(ctx).runSignFlow(); } finally { click.mockRestore(); }
    expect(names).toEqual(['Jean.p12', 'Jean.pem', 'doc-signed.pdf']);
    expect(JSON.stringify(signMock.mock.calls[0][1])).toContain(JSON.stringify(new Uint8Array([65])));
  });
});

describe('SigningHandler.runSignFlow — orchestration moved out of the god-class (M2 #19)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    preflightMock.mockResolvedValue(undefined);
    signMock.mockResolvedValue({ bytes: new Uint8Array([9]), signerCommonName: 'CN=Acme' });
    generateMock.mockResolvedValue({ p12: new Uint8Array([5, 5]), pem: 'PEM' });
    globalThis.URL.createObjectURL = vi.fn().mockReturnValue('blob:x');
    globalThis.URL.revokeObjectURL = vi.fn();
  });

  it('upload mode with no cert file shows INVALID_P12 and never assembles/signs', async () => {
    const ui = makeUi();
    ui.signSourceGenerate.checked = false;
    const { ctx, assemblePdfBytes } = makeCtx(ui);
    await new SigningHandler(ctx).runSignFlow();
    expect(ui.signError.textContent).toBe('sign.error.INVALID_P12');
    expect(ui.signError.style.display).toBe('');
    expect(assemblePdfBytes).not.toHaveBeenCalled();
    expect(signMock).not.toHaveBeenCalled();
  });

  it('generate mode missing CN shows NO_CERTIFICATE and does not generate', async () => {
    const ui = makeUi();
    ui.signSourceGenerate.checked = true;
    ui.signGenCN.value = '';
    const { ctx } = makeCtx(ui);
    await new SigningHandler(ctx).runSignFlow();
    expect(ui.signError.textContent).toBe('sign.error.NO_CERTIFICATE');
    expect(generateMock).not.toHaveBeenCalled();
  });

  it('generate mode missing password warns and does not generate', async () => {
    const ui = makeUi();
    ui.signSourceGenerate.checked = true;
    ui.signGenCN.value = 'Acme';
    ui.signGenPassword.value = '';
    const { ctx, reportError } = makeCtx(ui);
    await new SigningHandler(ctx).runSignFlow();
    expect(reportError.warn).toHaveBeenCalledWith('toast.passwordRequired');
    expect(generateMock).not.toHaveBeenCalled();
  });

  it('S-FLOW: a preflight failure shows the typed error and skips cert generation', async () => {
    preflightMock.mockRejectedValue(new SignError('INVALID_RECT', 'rect out of bounds'));
    const ui = makeUi();
    ui.signSourceGenerate.checked = true;
    ui.signGenCN.value = 'Acme';
    ui.signGenPassword.value = 'pw';
    const { ctx } = makeCtx(ui);
    await new SigningHandler(ctx).runSignFlow();
    expect(ui.signError.textContent).toBe('sign.error.INVALID_RECT');
    expect(generateMock).not.toHaveBeenCalled(); // no orphan .p12/.pem download
    expect(signMock).not.toHaveBeenCalled();
  });

  it('generate happy path: preflight → generate → sign → close + toast, button re-enabled', async () => {
    const ui = makeUi();
    ui.signSourceGenerate.checked = true;
    ui.signGenCN.value = 'Acme';
    ui.signGenPassword.value = 'pw';
    ui.runSignModal.disabled = false;
    const { ctx, reportError, closeSignModal } = makeCtx(ui);
    await new SigningHandler(ctx).runSignFlow();
    expect(generateMock).toHaveBeenCalledWith(
      expect.objectContaining({ commonName: 'Acme', organization: 'Acme Inc', country: 'FR', validityYears: 2 }),
      'pw',
    );
    expect(signMock).toHaveBeenCalled();
    expect(closeSignModal).toHaveBeenCalled();
    expect(reportError.info).toHaveBeenCalledWith('toast.signed', { name: 'CN=Acme' });
    expect(ui.runSignModal.disabled).toBe(false); // finally re-enables
  });
});

describe('SigningHandler.runSignFlow — busy, unreadable and locked', () => {
  let downloads: string[];
  beforeEach(() => {
    vi.clearAllMocks();
    preflightMock.mockResolvedValue(undefined);
    signMock.mockResolvedValue({ bytes: new Uint8Array([9]), signerCommonName: 'CN=Acme' });
    generateMock.mockImplementation(() => Promise.resolve({ p12: new Uint8Array([5, 5]), pem: 'PEM' }));
    globalThis.URL.createObjectURL = vi.fn().mockReturnValue('blob:x');
    globalThis.URL.revokeObjectURL = vi.fn();
    downloads = [];
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) { downloads.push(this.download); });
  });

  function generateUi(cn = 'Jean'): SignUi {
    const ui = makeUi();
    ui.signSourceGenerate.checked = true;
    ui.signGenCN.value = cn;
    ui.signGenPassword.value = 'pw';
    ui.signProgressRow.style.display = 'none';
    return ui;
  }

  it('the button and the progress row answer the first click at once, and a second click signs nothing (signing-10)', async () => {
    const ui = generateUi();
    const { ctx, assemblePdfBytes } = makeCtx(ui);
    let assembled: (b: Uint8Array) => void = () => {};
    assemblePdfBytes.mockImplementation(() => new Promise((r) => { assembled = r; }));
    const handler = new SigningHandler(ctx);
    ui.runSignModal.addEventListener('click', () => void handler.runSignFlow());
    const first = handler.runSignFlow();
    expect([ui.runSignModal.disabled, ui.signProgressRow.style.display]).toEqual([true, '']);
    ui.runSignModal.click();
    assembled(new Uint8Array([1]));
    await first;
    expect(assemblePdfBytes).toHaveBeenCalledOnce();
    expect(downloads).toEqual(['Jean.p12', 'Jean.pem', 'doc-signed.pdf']);
    expect([ui.runSignModal.disabled, ui.signProgressRow.style.display]).toEqual([false, 'none']);
  });

  /** Let a run that is waiting only on already-settled promises get as far as it can. */
  const settle = () => new Promise((r) => { setTimeout(r, 0); });

  /** A step held open until the test answers it, one answer per call. */
  function held(mock: ReturnType<typeof vi.fn>): Array<{ resolve(v: unknown): void; reject(e: unknown): void }> {
    const calls: Array<{ resolve(v: unknown): void; reject(e: unknown): void }> = [];
    mock.mockImplementation(() => new Promise((resolve, reject) => { calls.push({ resolve, reject }); }));
    return calls;
  }

  it.each([
    ['assembly', new Uint8Array([1]), []],
    ['key generation', { p12: new Uint8Array([5]), pem: 'PEM' }, []],
    ['signing', { bytes: new Uint8Array([9]), signerCommonName: 'x' }, ['Jean.p12', 'Jean.pem']],
  ])('closing the dialog during the %s stops there: nothing more is downloaded, no message', async (step, value, before) => {
    const ui = generateUi();
    const { ctx, assemblePdfBytes, closeSignModal, reportError } = makeCtx(ui);
    const calls = held({ assembly: assemblePdfBytes, 'key generation': generateMock, signing: signMock }[step] as ReturnType<typeof vi.fn>);
    const handler = new SigningHandler(ctx);
    const run = handler.runSignFlow();
    await settle();
    expect(calls).toHaveLength(1);
    handler.cancelSignFlow();
    calls[0].resolve(value);
    await run;
    expect(downloads).toEqual(before);
    expect(closeSignModal).not.toHaveBeenCalled();
    expect(reportError.info).not.toHaveBeenCalled();
  });

  it('cancel, reopen and Sign again during a slow assembly signs once, for the second dialog (signing-10)', async () => {
    const ui = generateUi();
    const { ctx, assemblePdfBytes } = makeCtx(ui);
    const calls = held(assemblePdfBytes);
    const handler = new SigningHandler(ctx);
    const first = handler.runSignFlow();
    handler.cancelSignFlow();
    ui.runSignModal.disabled = false; // openSignModal()
    ui.signGenCN.value = 'Marie';
    const second = handler.runSignFlow();
    calls[0].reject(new Error('the first run may not write into the second dialog'));
    await first;
    expect([ui.runSignModal.disabled, ui.signProgressRow.style.display, ui.signError.style.display]).toEqual([true, '', 'none']);
    calls[1].resolve(new Uint8Array([1]));
    await second;
    expect(downloads).toEqual(['Marie.p12', 'Marie.pem', 'doc-signed.pdf']);
    expect([ui.runSignModal.disabled, ui.signProgressRow.style.display]).toEqual([false, 'none']);
  });

  it('a cancelled run leaves the passphrase typed into the reopened dialog alone', async () => {
    const ui = makeUi();
    Object.defineProperty(ui.signCertInput, 'files', { value: [{ arrayBuffer: () => Promise.resolve(new ArrayBuffer(2)) }] });
    ui.signPassword.value = 'old';
    const calls = held(signMock);
    const handler = new SigningHandler(makeCtx(ui).ctx);
    const run = handler.runSignFlow();
    await settle();
    handler.cancelSignFlow();
    ui.signPassword.value = 'typed after reopening';
    calls[0].reject(new SignError('WRONG_PASSPHRASE', 'x'));
    await run;
    expect(ui.signPassword.value).toBe('typed after reopening');
    expect(ui.signError.style.display).toBe('none');
  });

  it.each(['preflight', 'generate', 'sign'])('a failing %s gives the button back and hides the progress row', async (step) => {
    ({ preflight: preflightMock, generate: generateMock, sign: signMock })[step]?.mockRejectedValue(new SignError('SIGN_FAILED', 'x'));
    const ui = generateUi();
    await new SigningHandler(makeCtx(ui).ctx).runSignFlow();
    expect(ui.signError.textContent).toBe('sign.error.SIGN_FAILED');
    expect([ui.runSignModal.disabled, ui.signProgressRow.style.display]).toEqual([false, 'none']);
  });

  it('a certificate file that can no longer be read says so and gives the button back (signing-12)', async () => {
    const ui = makeUi();
    const file = { arrayBuffer: () => Promise.reject(new DOMException('gone', 'NotReadableError')) };
    Object.defineProperty(ui.signCertInput, 'files', { value: [file] });
    await new SigningHandler(makeCtx(ui).ctx).runSignFlow();
    expect(ui.signError.textContent).toBe('sign.error.INVALID_P12');
    expect([ui.runSignModal.disabled, ui.signProgressRow.style.display]).toEqual([false, 'none']);
    expect(signMock).not.toHaveBeenCalled();
  });

  it('refuses while a Lock PDF password is set: the signed file would open without it (privacy-6)', async () => {
    const ui = generateUi();
    const { ctx, assemblePdfBytes } = makeCtx(ui);
    await new SigningHandler({ ...ctx, exportPassword: { user: 'secret', owner: 'o' } }).runSignFlow();
    expect(ui.signError.textContent).toBe('sign.error.LOCK_ACTIVE');
    expect(ui.signError.style.display).toBe('');
    expect(assemblePdfBytes).not.toHaveBeenCalled();
    expect(downloads).toEqual([]);
    expect(ui.signGenPassword.value).toBe('pw');
  });

  it('names the generated files after a name in any alphabet (signing-1)', async () => {
    const ui = generateUi('محمد علي');
    await new SigningHandler(makeCtx(ui).ctx).runSignFlow();
    expect(downloads).toEqual(['محمد_علي.p12', 'محمد_علي.pem', 'doc-signed.pdf']);
  });
});

// WS7 round 15: a load-guard refusal is deterministic, so "Signing failed. Please try again." was wrong.
describe('SigningHandler.runSignFlow — a load-guard refusal is shown as a refusal', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    preflightMock.mockResolvedValue(undefined);
    signMock.mockResolvedValue({ bytes: new Uint8Array([9]), signerCommonName: 'CN=Acme' });
    generateMock.mockResolvedValue({ p12: new Uint8Array([5, 5]), pem: 'PEM' });
    globalThis.URL.createObjectURL = vi.fn().mockReturnValue('blob:x');
    globalThis.URL.revokeObjectURL = vi.fn();
  });

  function generateUi(): SignUi {
    const ui = makeUi();
    ui.signSourceGenerate.checked = true;
    ui.signGenCN.value = 'Acme';
    ui.signGenPassword.value = 'pw';
    return ui;
  }
  const wrapped = () =>
    Object.assign(new SignError('PDF_PARSE_FAILED', 'Could not load the PDF for signing.'), {
      cause: new PdfXrefMismatchError(['5 0 R']),
    });

  it('a refusal while assembling, before any certificate is generated', async () => {
    const ui = generateUi();
    const { ctx, assemblePdfBytes } = makeCtx(ui);
    assemblePdfBytes.mockRejectedValue(new PdfObjectDroppedError(['5 0 R']));
    await new SigningHandler(ctx).runSignFlow();
    expect(ui.signError.textContent).toBe('toast.pdfLoadRefused');
    expect(generateMock).not.toHaveBeenCalled();
  });

  it('a refusal the signer wraps in PDF_PARSE_FAILED during the preflight', async () => {
    preflightMock.mockRejectedValue(wrapped());
    const ui = generateUi();
    const { ctx } = makeCtx(ui);
    await new SigningHandler(ctx).runSignFlow();
    expect(ui.signError.textContent).toBe('toast.pdfLoadRefused');
    expect(generateMock).not.toHaveBeenCalled();
  });

  it('the same wrapped refusal from the final sign', async () => {
    signMock.mockRejectedValue(wrapped());
    const ui = generateUi();
    const { ctx } = makeCtx(ui);
    await new SigningHandler(ctx).runSignFlow();
    expect(ui.signError.textContent).toBe('toast.pdfLoadRefused');
  });

  it('an ordinary PDF_PARSE_FAILED keeps its own message (control)', async () => {
    preflightMock.mockRejectedValue(new SignError('PDF_PARSE_FAILED', 'truncated file'));
    const ui = generateUi();
    const { ctx } = makeCtx(ui);
    await new SigningHandler(ctx).runSignFlow();
    expect(ui.signError.textContent).toBe('sign.error.PDF_PARSE_FAILED');
  });
});
