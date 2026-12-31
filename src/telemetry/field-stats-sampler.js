// @ts-check
// src/telemetry/field-stats-sampler.js
// [Telemetry] When a field sample is due, and who gets it. Both backends own
// one: the renderer asks due() once a frame, takes the sample its own way (GPU
// pass or CPU twin) and hands the result to publish().
//
// Sampling is on demand and in simulated time: nobody asking means no pass and
// no readback, and a paused field is not sampled again and again.

/** Samples per simulated second kept up for getFieldStats() callers. */
const POLL_HZ = 10;
const MAX_STATS_HZ = 60;

/**
 * Frames without a field step before the clock counts as stopped: a fast
 * display draws a few between two steps anyway.
 */
const STALL_FRAMES = 8;

/** @typedef {import('./field-stats.js').FieldStats} FieldStats */

/** A rate in simulated time that keeps its average whatever the frames do. */
class Cadence {
    /** @param {number} hz */
    constructor(hz) {
        this.hz = hz;
        this.last = -Infinity;
        this.next = -Infinity;
    }

    /** @param {number} time */
    due(time) {
        return time < this.last || time >= this.next - 1e-6;
    }

    /** @param {number} time */
    mark(time) {
        const period = 1 / this.hz;
        const late = time - this.next;
        this.next = late >= 0 && late < period ? this.next + period : time + period;
        this.last = time;
    }
}

export class FieldStatsSampler {
    constructor() {
        /** @type {FieldStats|null} */
        this.latest = null;
        /** @type {Set<{ fn: (stats: FieldStats) => void, cadence: Cadence }>} */
        this._subscribers = new Set();
        this._sampling = new Cadence(POLL_HZ);
        /** getFieldStats() was called since the last sample. */
        this._polled = false;
        /** The field was replaced from outside since the last sample. */
        this._dirty = false;
        this._frameTime = NaN;
        this._stalledFrames = 0;
        this._sequence = 0;
    }

    /** The newest sample, or null before the first. Asking is what keeps them coming. */
    poll() {
        this._polled = true;
        return this.latest;
    }

    /**
     * @param {(stats: FieldStats) => void} fn
     * @param {{ hz?: number }} [options]
     * @returns {() => void} Unsubscribe.
     */
    subscribe(fn, { hz = POLL_HZ } = {}) {
        if (typeof fn !== 'function') throw new Error('[Field Stats] subscribeFieldStats needs a function.');
        if (!(hz > 0)) throw new Error(`[Field Stats] hz must be above 0, got ${hz}.`);
        const subscriber = { fn, cadence: new Cadence(Math.min(MAX_STATS_HZ, hz)) };
        this._subscribers.add(subscriber);
        return () => { this._subscribers.delete(subscriber); };
    }

    /** The field changed without a step (playback, reset, another atlas or resolution). */
    invalidate() {
        this._dirty = true;
    }

    /**
     * Whether to sample the field now. Call once per frame.
     * @param {number} time Simulated.
     */
    due(time) {
        this._stalledFrames = time === this._frameTime ? this._stalledFrames + 1 : 0;
        this._frameTime = time;
        if (!this._polled && !this._subscribers.size) return false;
        this._sampling.hz = Math.max(this._polled ? POLL_HZ : 0, ...[...this._subscribers].map((s) => s.cadence.hz));
        if (this._sampling.due(time)) return true;
        return this._stalledFrames >= STALL_FRAMES && (this._dirty || time !== this._sampling.last);
    }

    /** The sample that was due is on its way. @param {number} time */
    taken(time) {
        this._sampling.mark(time);
        this._polled = false;
        this._dirty = false;
        this._stalledFrames = 0;
    }

    /** @param {FieldStats} stats */
    publish(stats) {
        stats.sequence = ++this._sequence;
        this.latest = stats;
        for (const subscriber of [...this._subscribers]) {
            // A sample at the same time as the last is a paused field that changed.
            if (!subscriber.cadence.due(stats.time) && stats.time !== subscriber.cadence.last) continue;
            subscriber.cadence.mark(stats.time);
            try {
                subscriber.fn(stats);
            } catch (error) {
                console.error('[Field Stats] A subscriber failed:', error);
            }
        }
    }
}
