// @ts-check
// src/anatomy/recording-playback.js
// [Anatomy] Where a recording is, and showing it. TensorPlayer plays one instead
// of its list of frames (loadRecording()): play, pause, stop and speed are its,
// the position in seconds is here.
//
// While a routine is under way the recording is at the routine's time plus an
// offset, so a routine's pauses and seeks carry it along; without one it runs in
// real time and loops.

export class RecordingPlayback {
    /**
     * @param {import('./recording-source.js').RecordingSource} source
     * @param {import('../renderer-contract.js').BrainRendererFacade & { tensorPlaybackMode?: boolean }} renderer
     * @param {{ currentTime: number, isPlaying: boolean, lastPauseTime: number }} clock The RoutinePlayer.
     */
    constructor(source, renderer, clock) {
        this.source = source;
        this.renderer = renderer;
        this.clock = clock;
        /** Seconds. */
        this.time = 0;
        this.speed = 1;
        /** The frames for `time` are still on their way. */
        this.waiting = false;
        this.followed = false;
        this.offset = 0;
    }

    /** Whether the routine is moving the recording. */
    get isFollowing() {
        return this.clock.isPlaying || this.clock.lastPauseTime > 0;
    }

    /** Whether it has the field: false once stopped. */
    get isShown() {
        return Boolean(this.renderer.tensorPlaybackMode);
    }

    /** While it follows a routine, it goes on following from there. @param {number} seconds */
    seek(seconds) {
        this.time = Math.max(0, Math.min(this.source.duration, seconds));
        this.offset = this.time - this.clock.currentTime * this.speed;
        this.show();
    }

    /** Stays where it is; only the rate changes. @param {number} speed */
    setSpeed(speed) {
        this.speed = speed;
        this.offset = this.time - this.clock.currentTime * speed;
    }

    /**
     * One animation frame.
     * @param {number} seconds Since the last one.
     * @param {boolean} playing
     */
    update(seconds, playing) {
        if (!playing) {
            if (this.waiting) this.show(); // a scrub while paused
            return;
        }
        const { duration } = this.source;
        const following = this.isFollowing;
        // A routine that starts takes the recording from its beginning.
        if (following && !this.followed) this.offset = 0;
        this.followed = following;
        // A tab that was in the background does not jump ahead.
        const time = following
            ? this.clock.currentTime * this.speed + this.offset
            : this.time + (this.waiting ? 0 : Math.max(0, Math.min(0.5, seconds)) * this.speed);
        this.time = ((time % duration) + duration) % duration;
        this.show();
    }

    show() {
        const active = this.isShown;
        const field = active ? this.source.sample(this.time, this.renderer.voxelDim) : null;
        if (field) this.renderer.setVoxelData(field);
        this.waiting = active && !field;
    }

    close() {
        this.source.close();
    }
}
