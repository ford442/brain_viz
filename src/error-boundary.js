// @ts-check
// [Neuro-Weaver] The app's last line of defence: whatever nothing else caught
// ends in a message, never in a silently frozen canvas.
//
//   before the app is up    the designed error card ("Failed to Start")
//   view still drawing      a toast; the brain keeps running
//   view stopped drawing    the error card
//
// Failures that are understood have their own owners, which call in here or show
// their own card: render/update loops that throw every frame (frame-guard.js),
// GPU loss (main-gpu-recovery.js), a view that never draws (render-watchdog.js).
// The inline script in index.html covers the time before this module has loaded.
import { showErrorCard, hideErrorCard, switchToWebGLAction } from './ui/error-card.js';
import { showToast } from './ui/toast.js';

/** How long the view may go without a frame after an error before the card replaces it. */
export const FROZEN_AFTER_MS = 4000;
const POLL_MS = 250;

/** @type {import('./renderer-contract.js').AppRenderer|null} */
let watched = null;
let checking = false;
/** @type {AbortController|null} */
let listeners = null;

const reloadAction = () => ({ id: 'reload', label: 'Reload', onClick: () => window.location.reload() });

/**
 * Browser noise that says nothing about the app.
 * @param {unknown} error
 * @param {string} [message]
 */
export function isBenignError(error, message = '') {
    const name = /** @type {any} */ (error)?.name ?? '';
    const text = String(/** @type {any} */ (error)?.message ?? message ?? '');
    return /ResizeObserver loop/.test(text + message)
        // A cross-origin script (an extension) that the browser will not describe.
        || (!error && /^Script error\.?$/.test(message))
        // play() interrupted by pause(), an aborted fetch.
        || name === 'AbortError';
}

/** The start-up failure card, for anything that is not "no renderer". */
export function showStartFailedCard() {
    showErrorCard({
        title: 'Neural Interface Failed to Start',
        message: 'Something went wrong while starting Neuro-Weaver. Reloading usually fixes it; '
            + 'if it keeps happening, try the WebGL2 renderer. Technical details are in the browser console.',
        actions: [reloadAction(), switchToWebGLAction()],
        reason: 'init-failed',
    });
}

/**
 * A renderer whose frames keep failing (FrameGuard gave up).
 * @param {import('./renderer-contract.js').AppRenderer} renderer
 */
export function showRenderFailedCard(renderer) {
    const actions = [
        {
            id: 'retry',
            label: 'Try Again',
            onClick: () => { hideErrorCard(); /** @type {any} */ (renderer).start(); },
        },
        reloadAction(),
    ];
    if (renderer.backendType !== 'webgl') actions.push(switchToWebGLAction());
    showErrorCard({
        title: 'Rendering Stopped',
        message: 'The view ran into an error on every frame, so it was stopped. Technical details are in the browser console.',
        actions,
        reason: 'render-failed',
    });
}

/** The UI update loop gave up: the brain still draws, but the controls no longer follow it. */
export function showControlsFailedCard() {
    showErrorCard({
        title: 'Controls Stopped Responding',
        message: 'The control panel ran into an error it could not recover from. Reload to get it back.',
        actions: [reloadAction(), { id: 'dismiss', label: 'Keep Watching', onClick: hideErrorCard }],
        reason: 'controls-failed',
    });
}

/** Resolves true when the view draws a frame, false after FROZEN_AFTER_MS of visible time without one. */
async function viewStillDraws() {
    const renderer = watched;
    if (!renderer) return false;
    const start = renderer.framesRendered ?? 0;
    for (let waited = 0; waited < FROZEN_AFTER_MS;) {
        await new Promise((resolve) => setTimeout(resolve, POLL_MS));
        // Stopped on purpose, or its owner is already dealing with it.
        if (!(/** @type {any} */ (renderer).isRunning) || renderer.isContextLost) return true;
        if ((renderer.framesRendered ?? 0) > start) return true;
        if (document.visibilityState === 'visible') waited += POLL_MS;
    }
    return false;
}

/**
 * @param {unknown} error
 * @param {string} [message]
 */
async function onUncaught(error, message = '') {
    if (isBenignError(error, message)) return;
    if (!watched) {
        showStartFailedCard();
        return;
    }
    if (checking) return;
    checking = true;
    try {
        if (await viewStillDraws()) {
            showToast({
                kind: 'warn',
                reason: 'runtime-error',
                title: 'Something went wrong',
                message: 'The last action may not have finished. The view is still running; reload the page if a control stops responding.',
            });
        } else {
            showErrorCard({
                title: 'Neural Interface Stopped',
                message: 'An unexpected error stopped the view. Reloading usually fixes it. Technical details are in the browser console.',
                actions: [reloadAction(), switchToWebGLAction()],
                reason: 'uncaught-error',
            });
        }
    } finally {
        checking = false;
    }
}

/** Install the window-level handlers. Idempotent. The browser still logs the error itself. */
export function installErrorBoundary() {
    listeners?.abort();
    listeners = new AbortController();
    const { signal } = listeners;
    // Takes over from the inline script in index.html.
    /** @type {any} */ (window).__nwBoundary = true;
    window.addEventListener('error', (event) => { void onUncaught(event.error, event.message); }, { signal });
    window.addEventListener('unhandledrejection', (event) => { void onUncaught(event.reason); }, { signal });
    // A lazy chunk that 404s: the importer reports what is missing; keep Vite's rethrow.
    window.addEventListener('vite:preloadError', (event) => {
        console.warn('[Chunk] A part of the app could not be downloaded; this tab may be older than the deployed version:', /** @type {any} */ (event).payload);
    }, { signal });
}

/**
 * The app is up: from now on an error is judged by whether this renderer still draws.
 * @param {import('./renderer-contract.js').AppRenderer} renderer
 */
export function watchForErrors(renderer) {
    watched = renderer;
}
