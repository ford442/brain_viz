// @ts-check
// [Neuro-Weaver] Render-health watchdog: tells "the renderer initialised" from
// "the renderer is drawing". A WebGPU adapter that comes up but never presents a
// frame (a swap chain that cannot be created, a GPU process that stalls) gives
// no exception and no device loss — just a blank canvas. Both backends count
// `framesRendered`; if the count stops advancing while the loop is meant to be
// running and the tab is visible, the designed error card replaces the blank page.
import { showErrorCard, hideErrorCard, switchToWebGLAction } from './ui/error-card.js';

/** Visible running time to wait for the very first frames (shader compiles, SwiftShader). */
export const STARTUP_BUDGET_MS = 20_000;
/** Visible running time without a new frame, once frames have flowed, before it counts as stalled. */
// Generous on purpose: SwiftShader draws the Connectome fibres at a frame every several seconds
// when the machine is busy, and the card must mean "stuck", not "slow".
export const STALL_BUDGET_MS = 15_000;

/**
 * Pure state machine behind the watchdog (unit-tested in tests/test_render_health.js).
 * Time only accumulates while the tab is visible and the loop is meant to run,
 * so a background tab (rAF is paused there) is never reported.
 */
export class RenderHealth {
    constructor() {
        this.lastFrames = 0;
        this.sinceFrameMs = 0;
        /** @type {'starting'|'ok'|'stalled'} */
        this.state = 'starting';
    }

    /**
     * @param {number} dtMs Time since the previous tick.
     * @param {{ frames: number, visible: boolean, active: boolean }} sample `active` = loop running and context not lost.
     * @returns {'starting'|'ok'|'stalled'}
     */
    tick(dtMs, { frames, visible, active }) {
        if (frames > this.lastFrames) {
            this.lastFrames = frames;
            this.sinceFrameMs = 0;
            this.state = 'ok';
        } else if (visible && active) {
            this.sinceFrameMs += dtMs;
            const budget = this.lastFrames === 0 ? STARTUP_BUDGET_MS : STALL_BUDGET_MS;
            if (this.sinceFrameMs >= budget) this.state = 'stalled';
        }
        return this.state;
    }
}

/**
 * Watch a started renderer; shows the error card if it stops drawing and hides it
 * again if frames resume. Returns a stop function.
 * @param {import('./renderer-contract.js').AppRenderer} renderer
 * @param {{ intervalMs?: number }} [options]
 */
export function watchRenderHealth(renderer, { intervalMs = 500 } = {}) {
    const health = new RenderHealth();
    let last = performance.now();
    let shown = false;
    const timer = setInterval(() => {
        const now = performance.now();
        const state = health.tick(now - last, {
            frames: renderer.framesRendered ?? 0,
            visible: document.visibilityState === 'visible',
            // A held renderer draws only when a check steps it (src/frame-stepper.js).
            active: Boolean(renderer.isRunning) && !renderer.frameHeld && renderer.isContextLost !== true,
        });
        last = now;
        if (state === 'stalled' && !shown) {
            shown = true;
            const backend = renderer.backendType === 'webgl' ? 'WebGL2' : 'WebGPU';
            console.error(`[Renderer] ${backend} initialised but has not drawn a frame (${health.lastFrames} so far) — showing the error card.`);
            const actions = [{ id: 'reload', label: 'Reload', onClick: () => window.location.reload() }];
            if (renderer.backendType !== 'webgl') actions.unshift(switchToWebGLAction());
            showErrorCard({
                title: 'Renderer Not Responding',
                message: `The ${backend} renderer started but is not producing frames, so the view would stay blank.`,
                actions,
                reason: 'render-stalled',
            });
        } else if (state === 'ok' && shown) {
            shown = false;
            hideErrorCard();
        }
    }, intervalMs);
    return () => clearInterval(timer);
}
