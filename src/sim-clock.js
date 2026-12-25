// @ts-check
// src/sim-clock.js
// [Sim Clock] How much simulated time a frame is worth — docs/tensor-physics.md §12.
//
// Both backends used to add 0.016 s and take one field step per animation
// frame, so the simulation ran at the display's refresh rate: 2.3× too fast at
// 144 Hz, 7× too slow on a device drawing 9 frames a second. This clock turns
// frame timestamps into a whole number of FIELD_DT steps instead. Pure: no
// timers and no DOM; the caller passes the time in.

/** Simulated seconds per field step. The step's coefficients assume it (§12.1), so it is not a setting. */
export const FIELD_DT = 0.016;

/** Most steps one frame may take: real time is kept down to 7.8 frames a second. */
export const MAX_SUBSTEPS = 8;

/** A gap longer than this is a hidden tab or a stall, not a slow frame (s). */
const SUSPEND_GAP_SECONDS = 1;

/** Field-step time one frame may spend (ms) when a step is slow; see substepLimit(). */
const FIELD_BUDGET_MS = 32;

/**
 * @typedef {Object} SimTick
 * @property {number} steps - Field steps this frame must take.
 * @property {number} alpha - Fraction of the next step already elapsed, in [0, 1).
 * @property {number} time - Simulated time after those steps (s).
 * @property {number} dropped - Simulated seconds this frame gave up.
 * @property {number|undefined} frameSeconds - Real seconds since the last frame, for wall-clock easing; undefined for a manual step or the first frame.
 */

export class SimClock {
    /** @param {{ dt?: number, maxSubsteps?: number }} [options] */
    constructor({ dt = FIELD_DT, maxSubsteps = MAX_SUBSTEPS } = {}) {
        this.dt = dt;
        this.maxSubsteps = maxSubsteps;
        /** Steps taken so far. Time is derived from it, so it never drifts. */
        this.stepCount = 0;
        /** Simulated seconds per real second (≥ 0). */
        this.speed = 1;
        this.paused = false;
        /** Total simulated seconds given up to the cap and to suspensions. */
        this.droppedTime = 0;
        this._pending = 0;
        /** @type {number|null} */
        this._last = null;
    }

    /** Simulated time of the newest step (s). */
    get time() {
        return this.stepCount * this.dt;
    }

    /**
     * One frame. `timestamp` is the animation frame's own (the XR frame's in XR).
     * @param {number} timestamp ms
     * @param {{ maxSteps?: number }} [options] A lower cap for this frame.
     * @returns {SimTick}
     */
    tick(timestamp, { maxSteps = this.maxSubsteps } = {}) {
        const last = this._last;
        this._last = timestamp;
        if (last === null) return this._result(0, 0, undefined);
        const frameSeconds = Math.max(0, (timestamp - last) / 1000);
        if (this.paused) return this._result(0, 0, frameSeconds);

        const cap = Math.max(0, Math.min(this.maxSubsteps, Math.floor(maxSteps)));
        const elapsed = frameSeconds * Math.max(0, this.speed);
        if (frameSeconds > SUSPEND_GAP_SECONDS) {
            // Resume where it left off. One step, so that a device that needs
            // more than a second per frame still moves.
            const steps = Math.min(1, cap);
            const dropped = Math.max(0, this._pending + elapsed - steps * this.dt);
            this._pending = 0;
            return this._result(steps, dropped, frameSeconds);
        }
        this._pending += elapsed;
        // The epsilon keeps 16 ms frames from losing a step to rounding.
        const due = Math.floor(this._pending / this.dt + 1e-9);
        const steps = Math.min(due, cap);
        this._pending = Math.max(0, this._pending - due * this.dt);
        return this._result(steps, (due - steps) * this.dt, frameSeconds);
    }

    /**
     * Take exactly `n` steps, whatever the time is: checks, recordings and a
     * bare renderFrame(). The next tick() measures from its own timestamp on.
     * @param {number} [n]
     * @returns {SimTick}
     */
    advance(n = 1) {
        this.rebase();
        this._pending = 0;
        return this._result(n, 0, undefined);
    }

    /** The frame source changed or stopped: the gap until the next tick is not simulated. */
    rebase() {
        this._last = null;
    }

    /**
     * @param {number} steps
     * @param {number} dropped
     * @param {number|undefined} frameSeconds
     * @returns {SimTick}
     */
    _result(steps, dropped, frameSeconds) {
        this.stepCount += steps;
        this.droppedTime += dropped;
        return { steps, alpha: Math.min(this._pending / this.dt, 1 - Number.EPSILON), time: this.time, dropped, frameSeconds };
    }
}

/**
 * Substep cap for a step that costs `stepMs`. A device whose step is slower than
 * FIELD_DT cannot keep real time whatever the cap; without this it would also
 * draw 8 steps' worth slower. Such a device drops simulated time instead.
 * @param {number|null|undefined} stepMs Unknown: the full cap.
 */
export function substepLimit(stepMs) {
    if (!stepMs || !(stepMs > 0)) return MAX_SUBSTEPS;
    return Math.max(1, Math.min(MAX_SUBSTEPS, Math.floor(FIELD_BUDGET_MS / stepMs)));
}

/**
 * Per-frame easing factor equal to `rate` per 60 Hz frame at any frame rate.
 * For what the viewer sees (camera, fades), which stays on real time (§12.5).
 * @param {number} rate
 * @param {number|undefined} frameSeconds Undefined (a manual frame): one 60 Hz frame.
 */
export function frameEase(rate, frameSeconds) {
    if (frameSeconds === undefined) return rate;
    return 1 - (1 - rate) ** (Math.min(frameSeconds, SUSPEND_GAP_SECONDS) * 60);
}
