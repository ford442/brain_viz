// @ts-check
// [Neuro-Weaver] Debug hook for the browser checks (window.__routineDebug.frames):
// takes the render loop and the routine timeline off wall time, so a check can
// advance an exact number of frames instead of waiting and hoping software
// rendering drew enough of them. See docs/smoke-prod.md.

import { FIELD_DT } from './sim-clock.js';

/** Seconds per stepped frame: one field step. */
export const FRAME_SECONDS = FIELD_DT;

/**
 * @param {import('./renderer-contract.js').AppRenderer} renderer
 * @param {{ holdClock: () => void, releaseClock: () => void, stepClock: (dt: number) => void }} player
 */
export function createFrameStepper(renderer, player) {
    return {
        /** Stop scheduling frames and routine ticks. */
        hold() {
            renderer.frameHeld = true;
            if (renderer.frameHandle) cancelAnimationFrame(renderer.frameHandle);
            renderer.frameHandle = null;
            player.holdClock();
        },

        /**
         * Draw exactly `frames` frames, one field step each, advancing a playing
         * routine by `dt` seconds before each one. In WASM hybrid mode a frame
         * only requests a step from the Worker, so the field read back lags
         * behind the frames drawn (docs/wasm-engine.md).
         * @param {number} [frames]
         * @param {number} [dt]
         * @returns {Promise<number>} `framesRendered` afterwards.
         */
        async step(frames = 1, dt = FRAME_SECONDS) {
            if (!renderer.frameHeld) throw new Error('frames.step(): call frames.hold() first');
            for (let i = 0; i < frames; i++) {
                player.stepClock(dt);
                renderer.renderFrame();
                await renderer.device?.queue.onSubmittedWorkDone();
            }
            return renderer.framesRendered ?? 0;
        },

        /** Back to the animation-frame loop and the wall clock. */
        release() {
            if (!renderer.frameHeld) return;
            renderer.frameHeld = false;
            player.releaseClock();
            if (renderer.isRunning) renderer.render();
        },
    };
}
