// @ts-check
// src/anatomy/recording-source.js
// [Anatomy] The field of a recording at any moment, blended from the two time
// points around it. Frames come from the import worker one at a time, a few
// ahead of the playhead, and only a handful are ever held here.

/** Frames held: the pair being blended, those ahead, and a few just behind for a small scrub back. */
const HELD_FRAMES = 8;
/** Frames asked for ahead of the playhead. */
const FRAMES_AHEAD = 3;

export class RecordingSource {
    /**
     * @param {{ frames: number, frameSeconds: number, normalisation: import('./recording.js').Normalisation }} info
     * @param {(frame: number, dim: number, normalisation: import('./recording.js').Normalisation, signal: AbortSignal) => Promise<Float32Array>} request
     * @param {(error: unknown) => void} [onError]
     */
    constructor({ frames, frameSeconds, normalisation }, request, onError = () => { }) {
        this.frameCount = frames;
        this.frameSeconds = frameSeconds;
        this.normalisation = normalisation;
        this.request = request;
        this.onError = onError;
        /** Held frames by index, oldest use first. @type {Map<number, Float32Array>} */
        this.held = new Map();
        this.dim = 0;
        /** @type {{ frame: number, abort: AbortController }|null} */
        this.pending = null;
        /** Frames the playhead needs, most urgent first. @type {number[]} */
        this.wanted = [];
        /** @type {Float32Array} */
        this.output = new Float32Array(0);
        this.failed = false;
    }

    /** Seconds. */
    get duration() {
        return this.frameCount * this.frameSeconds;
    }

    /** @param {import('./recording.js').Normalisation} normalisation */
    setNormalisation(normalisation) {
        if (normalisation === this.normalisation) return;
        this.normalisation = normalisation;
        this.reset();
    }

    reset() {
        this.pending?.abort.abort();
        this.pending = null;
        this.held.clear();
        this.wanted = [];
    }

    /**
     * The field at `seconds`, or null while the frames it needs are on their way
     * (keep showing the last one). The array is reused by the next call.
     * @param {number} seconds
     * @param {number} dim
     * @returns {Float32Array|null}
     */
    sample(seconds, dim) {
        if (dim !== this.dim) {
            this.reset();
            this.dim = dim;
        }
        const last = this.frameCount - 1;
        const at = Math.max(0, Math.min(last, seconds / this.frameSeconds));
        const from = Math.floor(at);
        const to = Math.min(last, from + 1);
        this.wanted = [];
        for (let i = 0; i <= FRAMES_AHEAD; i++) this.wanted.push((from + i) % this.frameCount);
        this.fetchNext();
        const a = this.use(from), b = this.use(to);
        if (!a || !b) return null;
        const blend = at - from;
        if (blend === 0) return a;
        if (this.output.length !== a.length) this.output = new Float32Array(a.length);
        for (let i = 0; i < a.length; i++) this.output[i] = a[i] + (b[i] - a[i]) * blend;
        return this.output;
    }

    /** A held frame, now the most recently used. @param {number} frame */
    use(frame) {
        const data = this.held.get(frame);
        if (!data) return null;
        this.held.delete(frame);
        this.held.set(frame, data);
        return data;
    }

    /** One request at a time: a gzip file is read forwards, and the newest wish is the one that counts. */
    fetchNext() {
        if (this.failed) return;
        if (this.pending) {
            // Scrubbed away while a far frame was being looked for.
            if (this.wanted.includes(this.pending.frame)) return;
            this.pending.abort.abort();
            this.pending = null;
        }
        const frame = this.wanted.find((index) => !this.held.has(index));
        if (frame === undefined) return;
        const pending = { frame, abort: new AbortController() };
        this.pending = pending;
        this.request(frame, this.dim, this.normalisation, pending.abort.signal).then((data) => {
            if (this.pending !== pending) return;
            this.pending = null;
            this.held.set(frame, data);
            while (this.held.size > HELD_FRAMES) this.held.delete(/** @type {number} */ (this.held.keys().next().value));
            this.fetchNext();
        }, (error) => {
            if (this.pending !== pending) return;
            this.pending = null;
            this.failed = true;
            this.onError(error);
        });
    }

    close() {
        this.reset();
        this.failed = true;
    }
}
