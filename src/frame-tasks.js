// @ts-check
// [Neuro-Weaver] The one scheduler for per-frame UI work. Everything that used
// to own a requestAnimationFrame loop or a polling interval registers a named
// task here; the renderer keeps its own loop.
//
//     const task = frameTasks.add('gpu-timings', refresh, { hz: 1 });
//     task.dispose();
//
// Tasks run in the order they were added. A task that throws does not stop the
// ones after it; the frame still counts as failed, and FrameGuard gives the
// loop up after half a second of failed frames (docs/performance.md).
import { FrameGuard } from './frame-guard.js';

/**
 * @typedef {Object} FrameTask
 * @property {(timestamp: number) => void} run
 * @property {number} interval Milliseconds between runs; 0 is every frame.
 * @property {number} last When it last ran.
 */

export class FrameTasks {
    /**
     * @param {Object} [options]
     * @param {(error: unknown) => void} [options.onGiveUp] The loop was stopped.
     * @param {(callback: FrameRequestCallback) => number} [options.requestFrame]
     * @param {(handle: number) => void} [options.cancelFrame]
     */
    constructor({ onGiveUp = () => {}, requestFrame = (callback) => requestAnimationFrame(callback), cancelFrame = (handle) => cancelAnimationFrame(handle) } = {}) {
        /** @type {Map<string, FrameTask>} */
        this._tasks = new Map();
        this._guard = new FrameGuard('UI update loop', onGiveUp);
        this._requestFrame = requestFrame;
        this._cancelFrame = cancelFrame;
        /** @type {number|null} */
        this._handle = null;
    }

    /**
     * @param {string} name
     * @param {(timestamp: number) => void} run
     * @param {{ hz?: number }} [options] `hz` caps how often it runs; 0 is every frame.
     * @returns {{ dispose: () => void }}
     */
    add(name, run, { hz = 0 } = {}) {
        if (this._tasks.has(name)) throw new Error(`[FrameTasks] "${name}" is already registered`);
        const task = { run, interval: hz > 0 ? 1000 / hz : 0, last: -Infinity };
        this._tasks.set(name, task);
        return { dispose: () => { if (this._tasks.get(name) === task) this._tasks.delete(name); } };
    }

    /** Names in run order. */
    names() {
        return [...this._tasks.keys()];
    }

    /**
     * Run what is due this frame.
     * @param {number} timestamp The animation frame's.
     */
    tick(timestamp) {
        let failed = false;
        /** @type {unknown} */
        let failure;
        for (const task of this._tasks.values()) {
            // A millisecond of slack: frames arrive early about as often as late.
            if (task.interval && timestamp - task.last < task.interval - 1) continue;
            task.last = timestamp;
            try {
                task.run(timestamp);
            } catch (error) {
                if (!failed) failure = error;
                failed = true;
            }
        }
        if (failed) throw failure;
    }

    start() {
        if (this._handle !== null) return;
        /** @param {number} timestamp */
        const loop = (timestamp) => {
            this._handle = this._guard.run(() => this.tick(timestamp)) ? this._requestFrame(loop) : null;
        };
        this._handle = this._requestFrame(loop);
    }

    stop() {
        if (this._handle !== null) this._cancelFrame(this._handle);
        this._handle = null;
    }
}
