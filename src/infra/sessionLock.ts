/**
 * One saved session, one tab (ruled 2026-12-22). Two tabs shared the one record: the last to save won, and starting fresh in
 * one deleted the other's work. The first tab to ask holds a Web Lock for as long as it lives; any other never touches the
 * record, and does not take it over when the first closes, because that would replace what the first one saved.
 */
const LOCK = 'pdfturbo-session';
/** A reload asks while the page it replaces may still be letting go. */
const WAIT_MS = 1000;

let owned: Promise<boolean> | undefined;

/** Whether this tab holds the saved session. Asked once; true where the browser has no Web Locks and cannot tell. */
export function ownsSession(): Promise<boolean> {
  return owned ??= new Promise(resolve => {
    const locks = (navigator as { locks?: LockManager }).locks;
    if (!locks) { resolve(true); return; }
    const signal = AbortSignal.timeout(WAIT_MS);
    locks.request(LOCK, { signal }, () => { resolve(true); return new Promise(() => { /* held until the tab goes */ }); })
      .catch(() => { resolve(!signal.aborted); }); // locks refused altogether: as without them
  });
}
