// @ts-check
// src/stimulus-queue.js
// [Stimulus Queue] The stimuli waiting for, or still acting on, the field —
// docs/tensor-physics.md §12.3. Shared by both backends.
//
// injectStimulus() used to write one slot, so two injections between frames
// kept only the last. Here each is an entry; every field step takes the entries
// due (at most MAX_STIMULI_PER_STEP, applied in arrival order by §6.9) and then
// ages them by FIELD_DT, so decay follows simulated time, not the frame rate.
import { STIMULUS_EXTRA_MAX } from './shaders/uniform-layout.js';
import { FIELD_DT } from './sim-clock.js';

/** The `stimulus*` fields plus `stimulusExtra`. */
export const MAX_STIMULI_PER_STEP = 1 + STIMULUS_EXTRA_MAX;
/** Entries kept; a further injection pushes out the oldest. */
export const MAX_QUEUED_STIMULI = 64;
/** One-shots closer than this are the same touch (one 64³ voxel, world units). */
const SAME_SITE = 0.05;
/** §6.9's sigma for a radius of 0. */
const DEFAULT_SIGMA = 0.5;
/** A half-life stimulus below this is over. */
const HALF_LIFE_CUTOFF = 0.001;

/**
 * @typedef {Object} QueuedStimulus
 * @property {number[]} pos
 * @property {number} active - Current intensity.
 * @property {number} radius
 * @property {boolean} erase
 * @property {number} halfLife - Seconds; 0 = none.
 * @property {number} ramp - Intensity lost per second; 0 = none.
 * @property {boolean} applied - Whether a step has applied it yet.
 */

/**
 * What one field step applies: the first stimulus inline, the others packed as
 * `TensorParams.stimulusExtra` has them. The shape writeTensorParams() takes.
 * @typedef {Object} StepStimuli
 * @property {number[]} pos
 * @property {number} active
 * @property {number} radius
 * @property {boolean} erase
 * @property {Float32Array} extra - 8 floats each: pos.xyz, active, radius, erase, 0, 0.
 * @property {number} electricalActive
 * @property {number} mercuryActive
 */

const NO_EXTRA = new Float32Array(0);
const NOTHING = Object.freeze({ pos: [0, 0, 0], active: 0, radius: 0, erase: false });

/** @param {number[]} a @param {number[]} b */
const distance = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
/** @param {QueuedStimulus} s */
const isSustained = (s) => s.halfLife > 0 || s.ramp > 0;

export class StimulusQueue {
    constructor() {
        /** Arrival order. @type {QueuedStimulus[]} */
        this.entries = [];
        this.electrical = 0;
        this.mercury = 0;
    }

    /**
     * Queue an injection. `halfLife` (exponential) wins over `duration` (linear
     * ramp to zero); with neither it acts on one step. Zero intensity adds nothing.
     * @param {{ pos: number[], intensity: number, duration?: number, radius?: number, erase?: boolean, halfLife?: number }} stimulus
     */
    push({ pos, intensity, duration = 0, radius = 0, erase = false, halfLife = 0 }) {
        if (!(intensity > 0)) return;
        /** @type {QueuedStimulus} */
        const next = { pos: [pos[0], pos[1], pos[2]], active: intensity, radius, erase, halfLife: Math.max(0, halfLife), ramp: 0, applied: false };
        const sustained = next.halfLife > 0 || duration > 0;
        const reach = radius > 0.0001 ? radius : DEFAULT_SIGMA;
        this.entries = this.entries.filter((s) => {
            if (s.radius !== radius || s.erase !== erase || isSustained(s) !== sustained) return true;
            const d = distance(s.pos, next.pos);
            if (d <= SAME_SITE) {
                // The same touch, reported again: replaced, and never applied
                // twice by one step.
                if (!s.applied) next.active = Math.max(next.active, s.active);
                return false;
            }
            // A held brush that moved: its old position stops acting. If no step
            // has seen it yet it still leaves its mark, once.
            if (!(s.halfLife > 0 && next.halfLife > 0 && d <= reach)) return true;
            s.halfLife = 0;
            return !s.applied;
        });
        if (!next.halfLife && duration > 0) next.ramp = next.active / duration;
        this.entries.push(next);
        if (this.entries.length > MAX_QUEUED_STIMULI) this.entries.shift();
    }

    clear() {
        this.entries = [];
        this.electrical = 0;
        this.mercury = 0;
    }

    /**
     * The stimuli of the next field step; ages the queue by one step.
     * @returns {StepStimuli}
     */
    takeStep() {
        let due = this.entries;
        if (due.length > MAX_STIMULI_PER_STEP) {
            // Those no step has applied yet go first, oldest first; then the newest of the rest.
            const waiting = due.filter((s) => !s.applied);
            const acting = due.filter((s) => s.applied).reverse();
            const chosen = new Set([...waiting, ...acting].slice(0, MAX_STIMULI_PER_STEP));
            due = due.filter((s) => chosen.has(s));
        }
        const [{ pos, active, radius, erase } = NOTHING, ...others] = due;
        const extra = others.length
            ? new Float32Array(others.flatMap((s) => [...s.pos, s.active, s.radius, s.erase ? 1 : 0, 0, 0]))
            : NO_EXTRA;
        const step = { pos, active, radius, erase, extra, electricalActive: this.electrical, mercuryActive: this.mercury };

        for (const s of due) s.applied = true;
        this.electrical = 0;
        this.mercury = 0;
        this.entries = this.entries.filter((s) => {
            if (!s.applied) return true;
            if (s.halfLife > 0) {
                s.active *= 0.5 ** (FIELD_DT / s.halfLife);
                return s.active >= HALF_LIFE_CUTOFF;
            }
            s.active -= s.ramp * FIELD_DT;
            return s.ramp > 0 && s.active > 1e-9;
        });
        return step;
    }
}
