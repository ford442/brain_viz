// @ts-check
// [Neuro-Weaver] Non-blocking toasts: the one place a recoverable problem (a
// rejected file, a denied microphone, the AI model falling back to synthetic
// activations) is told to the user. Replaces alert(), which blocked the render
// loop and showed raw exception text. Text is set as textContent, never HTML.

/** @typedef {'info'|'warn'|'error'|'ok'} ToastKind */

const DEFAULT_TIMEOUT_MS = { info: 4500, ok: 3500, warn: 8000, error: 9000 };
const MAX_TOASTS = 3;

/** The shared bottom-centre stack that holds the loading card and the toasts. */
export function statusStack() {
    let stack = document.getElementById('nw-status-stack');
    if (!stack) {
        stack = document.createElement('div');
        stack.id = 'nw-status-stack';
        document.body.appendChild(stack);
    }
    return stack;
}

/**
 * Show a toast. Returns a function that dismisses it early.
 * @param {{ message: string, title?: string, kind?: ToastKind, reason?: string, timeoutMs?: number }} toast
 *   `reason` is a stable machine-readable tag (`data-reason`) for tests; a
 *   second toast with the same reason replaces the first instead of stacking.
 * @returns {() => void}
 */
export function showToast({ message, title = '', kind = 'info', reason = '', timeoutMs }) {
    if (typeof document === 'undefined') return () => {};
    const stack = statusStack();
    if (reason) stack.querySelector(`.nw-toast[data-reason="${CSS.escape(reason)}"]`)?.remove();
    const existing = stack.querySelectorAll('.nw-toast');
    if (existing.length >= MAX_TOASTS) existing[0].remove();

    const el = document.createElement('div');
    el.className = 'nw-toast';
    el.dataset.kind = kind;
    if (reason) el.dataset.reason = reason;
    el.setAttribute('role', kind === 'error' ? 'alert' : 'status');

    const body = document.createElement('div');
    body.className = 'nw-toast-body';
    if (title) {
        const t = document.createElement('div');
        t.className = 'nw-toast-title';
        t.textContent = title;
        body.appendChild(t);
    }
    const m = document.createElement('div');
    m.className = 'nw-toast-message';
    m.textContent = message;
    body.appendChild(m);
    el.appendChild(body);

    const close = document.createElement('button');
    close.type = 'button';
    close.className = 'nw-toast-close';
    close.setAttribute('aria-label', 'Dismiss');
    close.textContent = '×';
    el.appendChild(close);

    stack.appendChild(el);
    // Next frame, so the entry transition runs.
    requestAnimationFrame(() => el.classList.add('show'));

    let timer = 0;
    const dismiss = () => {
        window.clearTimeout(timer);
        el.classList.remove('show');
        window.setTimeout(() => el.remove(), 250);
    };
    close.addEventListener('click', dismiss);
    timer = window.setTimeout(dismiss, timeoutMs ?? DEFAULT_TIMEOUT_MS[kind] ?? 5000);
    return dismiss;
}

/**
 * A designed sentence for a getUserMedia() failure: never the DOMException text.
 * @param {unknown} error
 * @param {string} device - 'microphone', 'camera', 'camera and microphone'
 */
export function describeMediaError(error, device) {
    const name = /** @type {any} */ (error)?.name ?? '';
    if (name === 'NotAllowedError' || name === 'SecurityError' || name === 'PermissionDeniedError') {
        return `Access to the ${device} was blocked. Allow it from the address bar's site settings, then try again.`;
    }
    if (name === 'NotFoundError' || name === 'DevicesNotFoundError' || name === 'OverconstrainedError') {
        return `No ${device} was found. Connect one, then try again.`;
    }
    if (name === 'NotReadableError' || name === 'TrackStartError' || name === 'AbortError') {
        return `The ${device} is in use by another application, or the system refused it. Close the other app, then try again.`;
    }
    if (typeof navigator !== 'undefined' && !navigator.mediaDevices?.getUserMedia) {
        return `This browser cannot capture from the ${device} on this page (it needs HTTPS and a browser that supports media capture).`;
    }
    return `The ${device} could not be started. Check the browser's permissions, then try again.`;
}

/**
 * A designed sentence for a file that could not be read or parsed.
 * @param {string} fileName
 * @param {string} expected - e.g. 'a routine (.json)'
 */
export function describeBadFile(fileName, expected) {
    return `"${fileName}" could not be loaded: it is not valid ${expected}. It may be truncated, or a different kind of file.`;
}

/**
 * The message of an error our own code raised (a validator's plain `Error`), or
 * `fallback` for anything else — a SyntaxError from JSON.parse, a TypeError, a
 * DOMException — whose text is an implementation detail, not a message.
 * @param {unknown} error
 * @param {string} fallback
 */
export function userFacingMessage(error, fallback) {
    const e = /** @type {any} */ (error);
    if (e && e.name === 'Error' && typeof e.message === 'string' && e.message && e.message.length < 240 && !/\n\s+at |Unexpected token|is not a function|undefined/.test(e.message)) {
        return e.message;
    }
    return fallback;
}
