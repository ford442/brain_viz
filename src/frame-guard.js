// @ts-check
// [Neuro-Weaver] Keeps a requestAnimationFrame loop alive through an exception.
//
// A loop that reschedules itself on its last line dies on the first throw: one
// bad frame used to leave a frozen canvas (render loops) or a dead control panel
// (the UI update loop). FrameGuard runs a frame, swallows and logs what it
// throws, and says whether to go on: a glitch costs one frame, while a loop that
// fails every frame is stopped and reported instead of spinning for ever.

/** Consecutive failed frames (half a second at 60 FPS) before a loop is given up. */
export const MAX_CONSECUTIVE_FAILURES = 30;

export class FrameGuard {
    /**
     * @param {string} name Shown in the console.
     * @param {(error: unknown) => void} onGiveUp Called once, when the loop is stopped.
     * @param {number} [limit]
     */
    constructor(name, onGiveUp, limit = MAX_CONSECUTIVE_FAILURES) {
        this.name = name;
        this.onGiveUp = onGiveUp;
        this.limit = limit;
        this.consecutive = 0;
        /** Failed frames since the start, for diagnostics. */
        this.total = 0;
        /** @type {unknown} */
        this.lastError = null;
    }

    /**
     * Run one frame.
     * @param {() => void} frame
     * @returns {boolean} Whether the loop should schedule another frame.
     */
    run(frame) {
        try {
            frame();
            this.consecutive = 0;
            return true;
        } catch (error) {
            this.total++;
            this.lastError = error;
            // The first failure of a streak only: 60 copies a second hide everything else.
            if (this.consecutive++ === 0) console.error(`[${this.name}] frame failed; continuing:`, error);
            if (this.consecutive < this.limit) return true;
            console.error(`[${this.name}] ${this.consecutive} frames in a row failed; stopping the loop.`, error);
            this.consecutive = 0; // A later restart gets a full allowance.
            try {
                this.onGiveUp(error);
            } catch (reportError) {
                console.error(`[${this.name}] could not report the failure:`, reportError);
            }
            return false;
        }
    }
}
