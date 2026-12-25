// @ts-check
// [Neuro-Weaver] Steps the neural field down (64³ → 48³ → 32³) when frames are
// clearly and persistently over budget, instead of letting the app stutter.
//
// The coarse field is the one cost that scales with dim³, and it is the user who
// raised it: 32³ is both the default and the floor. The clipmap's fine brick has
// its own, faster governor (src/clipmap/frame-budget.js); this one takes
// eight seconds to decide, so the brick has always given way first.
//
// It never steps back up by itself — that would oscillate — and never overrides
// the same choice twice: picking a resolution again after it was lowered keeps it.
// It reads timings only; like the clipmap governor it must not touch
// `cognitiveLoad`, which is a physics input.
import { DEFAULT_GPU_BUDGET_MS, DEFAULT_FRAME_INTERVAL_BUDGET_MS } from './clipmap/frame-budget.js';
import { DEFAULT_VOXEL_DIM, SUPPORTED_VOXEL_DIMS } from './voxel-dim.js';

/** A mean frame time over this is a stutter; a refresh missed now and then is not. */
export const FRAME_BUDGET_MS = DEFAULT_FRAME_INTERVAL_BUDGET_MS;
/** Frames are averaged over a window of this length… */
const WINDOW_MS = 4000;
/** …and this many windows in a row must be over budget, so one hitch never counts. */
const WINDOWS_OVER = 2;
const MIN_FRAMES = 4;

export class ResolutionGovernor {
    constructor() {
        this.enabled = true;
        this._dim = 0;
        /** Start of the current window. @type {{ at: number, frames: number }|null} */
        this._window = null;
        this._over = 0;
        /** @type {Set<number>} Dims already lowered from once. */
        this._lowered = new Set();
    }

    /** Start over: the tab was hidden, or the resolution changed. */
    reset() {
        this._window = null;
        this._over = 0;
    }

    /**
     * Call once per animation frame; returns the dim to step down to, or null.
     *
     * `frames` must count frames the renderer drew. Animation-frame callbacks keep
     * arriving at the display's rate while the GPU is behind, so timing those
     * would report a smooth 60 FPS.
     * @param {number} now ms
     * @param {{ dim: number, frames: number, supported?: ReadonlyArray<number>, gpuMs?: number|null }} state
     * @returns {number|null}
     */
    observe(now, { dim, frames, supported = SUPPORTED_VOXEL_DIMS, gpuMs = null }) {
        if (dim !== this._dim) {
            this._dim = dim;
            this.reset();
        }
        if (!this.enabled || dim <= DEFAULT_VOXEL_DIM || this._lowered.has(dim)) return null;
        this._window ??= { at: now, frames };
        const elapsed = now - this._window.at;
        const drawn = frames - this._window.frames;
        if (elapsed < WINDOW_MS || drawn < MIN_FRAMES) return null;
        this._window = { at: now, frames };

        // Slow frames with an idle GPU (a 30 Hz display, a busy CPU): the field is not the cause.
        const gpuIdle = gpuMs !== null && gpuMs < DEFAULT_GPU_BUDGET_MS / 2;
        this._over = elapsed / drawn > FRAME_BUDGET_MS && !gpuIdle ? this._over + 1 : 0;
        if (this._over < WINDOWS_OVER) return null;
        const next = supported.filter((d) => d < dim).pop();
        if (next === undefined) return null;
        this._lowered.add(dim);
        this.reset();
        return next;
    }
}
