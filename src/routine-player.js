// @ts-check
/**
 * @file Orchestrates timed sequences of brain activity.
 *
 * Architectural Features:
 * - Sequencer: Uses performance.now() and delta-time compensation to ensure drift-free sequencing.
 * - Easing: Supports robust parameter interpolation with nonlinear easing (cubic, sine, etc.) and splines via startLerp().
 * - Camera Map: Implements a declarative Camera Coordinates Map mapping friendly names to target rotations/zooms.
 * - Extensibility: one handler per event type (HandlerRegistry, src/routine-registry.js);
 *   aliases are data (EVENT_ALIASES); phenomena are JSON presets (src/phenomena/).
 * - Routine clock: after() / scheduleEvents() run on routine time — they pause,
 *   seek and scale with playbackSpeed, and never mutate the loaded routine.
 * - Safety: Tick loop degrades gracefully and halts execution if WebGPU context is lost or renderer is destroyed.
 */

import { createDefaultHandlers } from './routine-handlers.js';
import { resolveEventAlias } from './routine-registry.js';
import { updateRespiration } from './routine-engine/respiration.js';
import { createRoutineAPI } from './routine-engine/api.js';
import { startLerp, processLerps } from './routine-engine/lerps.js';
import { checkGracefulDegradation, calculateDriftFreeDeltaTime } from './routine-engine/clock.js';
import { expandRoutine, resolveEventVariables } from './routine-engine/events.js';
import { parseRoutineCSV } from './routine-csv.js';
import { buildProceduralRoutine } from './routine-procedural.js';

export class RoutinePlayer {
    /**
     * @param {import('./renderer-contract.js').AppRenderer} renderer - Either backend.
     * @param {Object} [regionMap]
     * @param {Object} [cameraMap]
     */
    constructor(renderer, regionMap, cameraMap) {
        /** @type {import('./renderer-contract.js').AppRenderer} */
        this.renderer = renderer;
        this.regions = regionMap || {}; // Maps names like 'frontal' to [x,y,z]
        this.cameraMap = cameraMap || {}; // Maps camera target names to {rotation, zoom}
        this.routine = [];
        this.isPlaying = false;

        // Time State
        this.elapsedTime = 0; // Accumulated time in seconds
        this.playbackSpeed = 1.0;
        this.lastFrameTime = 0;
        /** scheduleTick()'s listener on the renderer's simulation clock. */
        this._onFieldStep = (/** @type {number} */ seconds) => this.tick(seconds);
        /** While true no tick is scheduled: only stepClock() moves the routine (src/frame-stepper.js). */
        this.clockHeld = false;

        this.cursor = 0; // Index of the next event to fire
        this.loop = false;
        this.timerId = null;
        this.onEvent = null; // Callback for UI updates
        this.eventSubscribers = new Set();
        this.lastPauseTime = 0;
        this.subRoutines = {}; // Sub-Routine System
        /**
         * [Neuro-Script] The .nwroutine package the loaded routine came from,
         * or null. loadRoutine() clears it; loadPackage() sets it. Exports
         * read it to record fork lineage (src/nwroutine-format.js).
         * @type {any}
         */
        this.activePackage = null;
        this.customPresets = {}; // Custom Camera Presets
        this.cameraRegions = new Map(); // Dynamic Camera Coordinate Region Mapping
        this.state = {
            respirationRate: 1.0 // Dynamic Environment Reactions
        }; // Internal State for Branching

        // Continuous Respiration System
        this.respirationActive = true; // Always on by default, or we can toggle it
        this.respirationPhaseTime = 0.0;
        this.currentRespirationRate = 1.0;

        // Event Synchronization
        this.waitingForSignal = null; // String name of the signal we are waiting for

        /** @type {import('./live-input-bus.js').LiveInputBus|null} Set externally by main-live-input-integration.js */
        this.liveInputBus = null;

        // Easing Support
        this.activeLerps = [];
        /**
         * Routine-clock tasks (after() / scheduleEvents()). Dropped on stop,
         * loop restart and clearLerps; `cleanup` tasks run when dropped.
         * @type {{ delay: number, execute: () => void, cleanup?: boolean }[]}
         */
        this.activeTasks = [];
        /** Bumped by cancelTasks() so processTasks() can tell a cancel happened mid-pass. */
        this._taskEpoch = 0;

        // Neuro-Sonification (AudioContext)
        this.audioContext = null;
        this.audioBuffers = {}; // Cache for external audio files

        /** @type {import('./sonification-engine.js').SonificationEngine|null} Set externally by main-sonification-integration.js */
        this.sonificationEngine = null;

        // Also wired up by the app, as each part loads. Handlers treat a
        // missing one as "not available".
        /** @type {Record<string, string[]>|null} Named camera paths (main-routine-engine.js). */
        this.splineMap = null;
        /** @type {import('./audio-reactor.js').AudioReactor|null} */
        this.audioReactor = null;
        /** @type {import('./training-engine.js').TrainingEngine|null} */
        this.trainingEngine = null;
        /** @type {import('./bci/bci-session.js').BCISession|null} */
        this.bciSession = null;
        /** @type {import('./paint-controller.js').PaintController|null} */
        this.paintController = null;

        // One handler per event type: registering a type twice throws.
        this.handlers = createDefaultHandlers(this);
        /** Unknown event types already warned about (warn once per type). */
        this._warnedTypes = new Set();

        // Device-loss recovery UI lives in main-routine-engine.js; this flag
        // only stops the tick loop (see checkGracefulDegradation()).
        this._deviceLost = false;
    }

    initAudio() {
        if (!this.audioContext) {
            try {
                const AudioContext = window.AudioContext || /** @type {*} */ (window).webkitAudioContext;
                this.audioContext = new AudioContext();
            } catch (e) {
                console.warn("[Routine] Web Audio API not supported:", e);
            }
        }
        if (this.audioContext && this.audioContext.state === 'suspended') {
            this.audioContext.resume();
        }
    }

    /**
     * Register a handler for a new event type. Throws if the type already has
     * a handler or is an alias: one definition per type. App integrations
     * that register at runtime list their types in INTEGRATION_EVENT_TYPES
     * (src/routine-registry.js).
     * @param {string} type - Event type (e.g., 'synaptix')
     * @param {(evt: Record<string, any>) => any} callback - Receives the resolved event
     */
    registerHandler(type, callback) {
        this.handlers.set(type, callback);
    }

    subscribe(callback) {
        if (typeof callback !== 'function') return () => {};
        this.eventSubscribers.add(callback);
        return () => this.eventSubscribers.delete(callback);
    }

    emitEvent(event) {
        // A failing listener (an overlay, a panel) must not stop the timeline.
        for (const callback of [this.onEvent, ...this.eventSubscribers]) {
            if (typeof callback !== 'function') continue;
            try { callback(event); } catch (error) { console.error('[Routine] Event subscriber failed:', error); }
        }
    }

    /**
     * Trigger an external signal to resume routines waiting for it.
     * @param {string} signalName - Name of the signal
     */
    triggerSignal(signalName) {
        console.log(`[Routine] Received signal: '${signalName}'`);
        if (this.waitingForSignal === signalName) {
            console.log(`[Routine] Signal '${signalName}' matched. Resuming execution.`);
            this.waitingForSignal = null;
            // Ensure we don't stall due to elapsed time mismatch if paused
        }
    }

    get currentTime() {
        return this.elapsedTime;
    }

    setPlaybackSpeed(speed) {
        this.playbackSpeed = Math.max(0.1, Math.min(5.0, speed));
        console.log(`[Routine] Playback Speed: ${this.playbackSpeed.toFixed(1)}x`);
    }

    modulatePlaybackSpeed(targetSpeed, duration = 1.0, ease = 'linear') {
        console.log(`[Routine] Modulating Playback Speed to ${targetSpeed}x over ${duration}s`);
        this.startLerp({
            key: 'playbackSpeed',
            value: targetSpeed,
            duration: duration,
            ease: ease
        });
    }

    get duration() {
        return this.routine.length > 0 ? this.routine[this.routine.length - 1].time : 0;
    }

    logCameraState() {
        if (!this.renderer) return;
        const state = {
            rotation: {
                x: parseFloat(this.renderer.targetRotation.x.toFixed(3)),
                y: parseFloat(this.renderer.targetRotation.y.toFixed(3))
            },
            zoom: parseFloat(this.renderer.targetZoom.toFixed(2))
        };
        console.log(JSON.stringify(state, null, 2));
        // Refined explicit logging logic for UI director review
        return state;
    }

    addCameraPreset(name, params) {
        this.customPresets[name] = params;
        console.log(`[Routine] Added custom camera preset: ${name}`);
    }

    updateCameraMap(map) {
        this.cameraMap = { ...this.cameraMap, ...map };
        console.log(`[Routine] Updated Camera Coordinates Map.`);
    }

    addCameraRegion(regionName, coords, duration = 4000, easing = 'cubicInOut') {
        this.cameraRegions.set(regionName, { coords, duration, easing });
        console.log(`[Routine] Added named camera region: ${regionName} at [${coords.x || coords[0]}, ${coords.y || coords[1]}, ${coords.z || coords[2]}]`);
    }

    registerSubRoutines(map) {
        this.subRoutines = { ...this.subRoutines, ...map };
    }

    expandRoutine(routine, depth = 0) { return expandRoutine(this, routine, depth); }

    loadRoutine(routineData, loop = false) {
        // Create a deep copy to prevent mutating the original templates (like MINI_ROUTINES)
        const deepCopy = JSON.parse(JSON.stringify(routineData));
        const expanded = this.expandRoutine(deepCopy);
        this.routine = expanded.sort((a, b) => a.time - b.time);
        this.loop = loop;
        this.activePackage = null;
        this.stop();
        console.log(`[Routine] Loaded ${this.routine.length} events (Expanded).`);
    }

    /**
     * [Neuro-Script] Load a .nwroutine package: register its sub-routines,
     * load its routine, and remember the package for lineage. Validation
     * (including the sandbox check for untrusted files) is the caller's job —
     * see importRoutineFile() in src/nwroutine-gallery.js.
     * @param {any} pkg
     * @param {boolean} [loop]
     */
    loadPackage(pkg, loop = false) {
        if (pkg.subRoutines && Object.keys(pkg.subRoutines).length > 0) {
            this.registerSubRoutines(JSON.parse(JSON.stringify(pkg.subRoutines)));
        }
        this.loadRoutine(pkg.routine, loop);
        this.activePackage = pkg;
    }

    /**
     * Fetch and load a routine. Rejects when it cannot (offline, 404, not a
     * routine), leaving the current routine loaded: the caller tells the user,
     * and must not start playback as if the new one had arrived.
     * @param {string} url
     * @param {boolean} [loop]
     */
    async loadRoutineFromFile(url, loop = false) {
        console.log(`[Routine] Fetching routine from: ${url}`);
        const response = await fetch(url);
        if (!response.ok) throw new Error(`Routine not found (HTTP ${response.status}).`);
        const routineData = await response.json();
        if (!Array.isArray(routineData)) throw new Error('The file is not a routine: expected a list of events.');
        this.loadRoutine(routineData, loop);
    }

    // Data Integration: CSV Parser
    parseCSV(text) {
        return parseRoutineCSV(text, this.regions);
    }

    loadRoutineFromCSV(text, loop = false) {
        const routine = this.parseCSV(text);
        if (routine.length > 0) {
            this.routine = routine;
            this.loop = loop;
            this.activePackage = null;
            this.stop();
            console.log(`[Routine] Loaded ${this.routine.length} events from CSV.`);
        } else {
            console.warn("[Routine] Failed to parse CSV or empty routine.");
        }
    }

    // Procedural Generation
    generateProceduralRoutine(duration = 30.0, intensity = 1.0) {
        this.routine = buildProceduralRoutine(this.regions, duration, intensity);
        this.activePackage = null;
        this.loop = false; // Don't loop procedural routines by default
        this.stop(); // Reset player state
        console.log(`[Routine] Procedural Routine Generated (${this.routine.length} events)`);
        return this.routine;
    }

    playNow(routineData) {
        this.loadRoutine(routineData, false);
        this.play();
    }

    play() {
        if (this.routine.length === 0) return;
        this.stop();
        this.isPlaying = true;
        this.elapsedTime = 0;
        this.timeDebt = 0;
        this.lastFrameTime = performance.now();
        this.cursor = 0;
        this.activeLerps = [];
        this.cancelTasks();
        this.waitingForSignal = null;
        this.tick();
        console.log("[Routine] Playback started");
    }

    pause() {
        if (!this.isPlaying) return;
        // Ensure we don't tick if the renderer is destroyed
        if (this.renderer && this.renderer.isDestroyed) {
             console.warn("[Routine Engine] WebGPU Renderer is destroyed. Stopping tick loop safely.");
             this.stop();
             return;
        }
        this.isPlaying = false;
        // The transport's Play button resumes only when this is set (ui-routine-transport.js);
        // it used to stay 0 forever, so "pause, then play" restarted the routine from 0.
        this.lastPauseTime = performance.now();
        this.cancelScheduledTick();
        console.log(`[Routine] Paused at ${this.currentTime.toFixed(2)}s`);
        this.emitEvent({ type: 'pause', value: true });
    }

    resume() {
        if (this.isPlaying) return;

        this.isPlaying = true;
        this.lastPauseTime = 0;
        this.lastFrameTime = performance.now();

        this.tick();
        console.log("[Routine] Resumed");
        this.emitEvent({ type: 'pause', value: false });
    }

    stop() {
        this.isPlaying = false;
        this.lastPauseTime = 0;
        this.elapsedTime = 0;
        this.timeDebt = 0;
        this.cancelScheduledTick();
        this.cursor = 0;
        this.activeLerps = [];
        this.cancelTasks();
        this.waitingForSignal = null;
        this.emitEvent({ type: 'stop' });
    }

    /** @returns {boolean} True if the context is invalid and execution should halt. */
    checkGracefulDegradation() { return checkGracefulDegradation(this); }

    calculateDriftFreeDeltaTime(now) { return calculateDriftFreeDeltaTime(this, now); }

    /**
     * The main execution loop for the timeline sequencer.
     * Utilizes performance.now() and delta-time compensation to ensure drift-free sequencing.
     * Safely halts execution if the WebGPU context is lost or the renderer is destroyed.
     *
     * An exception ends the routine, not the page: the player stops (it used to
     * stay "playing" with no tick scheduled) and subscribers get a `routine_error`
     * event. The render loop is separate and never notices.
     */
    tick(dt) {
        try {
            this.advance(dt);
        } catch (error) {
            console.error('[Routine Engine] Playback stopped by an error:', error);
            this.stop();
            this.emitEvent({ type: 'routine_error', error });
        }
    }

    /**
     * One step of the timeline; schedules the next tick unless playback ended.
     * @param {number} [dt] Exact seconds to advance. Omitted: 0, or without a
     *   simulation clock (see scheduleTick()) the wall-clock time since the last tick.
     */
    advance(dt) {
        if (!this.isPlaying || this.routine.length === 0) return;
        if (!this.renderer || this.renderer.isDestroyed) {
            this.stop();
            return;
        }

        if (this.checkGracefulDegradation()) {
            this.stop();
            return;
        }

        const now = performance.now();
        const wallClock = !this.clockHeld && !this.renderer.simListeners;
        const deltaTime = dt ?? (wallClock ? this.calculateDriftFreeDeltaTime(now) : 0);
        this.lastFrameTime = now;

        updateRespiration(this, deltaTime);

        // Advance timeline if not paused waiting for a signal
        if (!this.waitingForSignal) {
            this.elapsedTime += deltaTime * this.playbackSpeed;

            // Process all events scheduled at or before the current elapsed time
            while (this.cursor < this.routine.length) {
                const activeRoutineContext = this.routine;
                const nextEvent = this.routine[this.cursor];

                if (this.elapsedTime >= nextEvent.time) {
                    this.executeEvent(nextEvent);

                    // Break if routine was swapped or replaced
                    if (this.routine !== activeRoutineContext) {
                        break;
                    }

                    this.cursor++;

                    if (this.waitingForSignal) {
                        break; // Stop immediately if a wait event was triggered
                    }
                } else {
                    break; // Future event
                }
            }
        }

        this.processLerps(deltaTime);
        this.processTasks(deltaTime);

        // Check for routine completion
        if (this.cursor >= this.routine.length && this.activeLerps.length === 0 && (!this.activeTasks || this.activeTasks.length === 0)) {
            if (this.loop) {
                console.log("[Routine Engine] Loop triggered.");
                this.elapsedTime = 0;
                this.cursor = 0;
                this.activeLerps = [];
                this.cancelTasks();
            } else {
                console.log("[Routine Engine] Routine execution completed.");
                this.stop();
                return;
            }
        }

        this.scheduleTick();
    }

    /** Take the timeline off wall time; only stepClock() moves it until releaseClock(). */
    holdClock() {
        this.clockHeld = true;
        this.cancelScheduledTick();
    }

    /** Back to wall time, from now: the held interval is not caught up. */
    releaseClock() {
        if (!this.clockHeld) return;
        this.clockHeld = false;
        this.lastFrameTime = performance.now();
        if (this.isPlaying) this.scheduleTick();
    }

    /**
     * Advance a held timeline by exactly `dt` seconds (times playbackSpeed).
     * @param {number} dt
     */
    stepClock(dt) {
        if (this.clockHeld && this.isPlaying) this.tick(dt);
    }

    /**
     * [Sim Clock] The timeline advances with the field: one tick before every
     * step, by that step's simulated time, so an event lands on the same step at
     * any frame rate (docs/tensor-physics.md §12.2). A renderer without a
     * simulation clock (test doubles) ticks per animation frame on wall time.
     */
    scheduleTick() {
        if (this.clockHeld) return;
        if (this.renderer?.simListeners) {
            this.renderer.simListeners.add(this._onFieldStep);
            return;
        }
        const xrSession = this.renderer?.xrSession;
        if (this.renderer?.xrPresenting && xrSession?.requestAnimationFrame) {
            this.timerSource = 'xr';
            this.timerId = xrSession.requestAnimationFrame(() => this.tick());
        } else {
            this.timerSource = 'window';
            this.timerId = requestAnimationFrame(() => this.tick());
        }
    }

    cancelScheduledTick() {
        this.renderer?.simListeners?.delete(this._onFieldStep);
        if (!this.timerId) return;
        if (this.timerSource === 'xr') this.renderer?.xrSession?.cancelAnimationFrame?.(this.timerId);
        else cancelAnimationFrame(this.timerId);
        this.timerId = null;
        this.timerSource = null;
    }

    /**
     * Run `fn` after `delaySec` seconds of *routine* time: it pauses with the
     * routine and scales with playbackSpeed. Routine handlers use this instead
     * of setTimeout (lint-enforced in src/routine-handlers/**).
     * @param {number} delaySec
     * @param {() => void} fn
     * @param {{cleanup?: boolean}} [opts] - cleanup: also run `fn` immediately
     *   if the task is cancelled (stop, loop restart, clearLerps), so a
     *   "restore after N s" effect can never leave renderer state stuck.
     */
    after(delaySec, fn, { cleanup = false } = {}) {
        this.activeTasks.push({ delay: Math.max(0, Number(delaySec) || 0), execute: fn, cleanup });
    }

    /**
     * Schedule routine events onto this run's overlay queue (routine-clock
     * tasks), never into `this.routine`: a looping routine replays clean, and
     * stop/loop/clearLerps drop whatever has not fired yet.
     * @param {Array<Record<string, any>>} events - each with a `time` in seconds
     * @param {{ relativeTo?: 'now' | 'routine' }} [opts] - 'now' (default):
     *   `time` is an offset from the current routine time; 'routine': `time`
     *   is an absolute routine time (an event already in the past fires on
     *   the next tick).
     * @returns {number} how many events were scheduled
     */
    scheduleEvents(events, { relativeTo = 'now' } = {}) {
        const base = relativeTo === 'routine' ? this.elapsedTime : 0;
        for (const evt of events) {
            const { time = 0, ...rest } = evt;
            this.after(time - base, () => this.executeEvent(rest));
        }
        return events.length;
    }

    /** Drop pending tasks, running the ones registered with `{ cleanup: true }`. */
    cancelTasks() {
        const pending = this.activeTasks;
        this.activeTasks = [];
        this._taskEpoch++;
        for (const task of pending) {
            if (!task.cleanup) continue;
            try {
                task.execute();
            } catch (e) {
                console.error('[Routine Engine] Cleanup task failed:', e);
            }
        }
    }

    /**
     * Advance routine-clock tasks by `dt` and run the ones that are due, in
     * due-time order. Re-entrant: a task may call after()/startLerp() (its new
     * tasks survive) or stop the routine (nothing it dropped comes back).
     * @param {number} dt
     */
    processTasks(dt) {
        if (this.activeTasks.length === 0) return;
        const tasks = this.activeTasks;
        this.activeTasks = [];
        const step = dt * this.playbackSpeed;
        const due = [];
        const waiting = [];
        for (const task of tasks) {
            task.delay -= step;
            (task.delay <= 0 ? due : waiting).push(task);
        }
        // Not-yet-due tasks go back first, so tasks added while running the
        // due ones keep their order after them.
        this.activeTasks = waiting;
        const epoch = this._taskEpoch;
        due.sort((a, b) => a.delay - b.delay);
        for (const task of due) {
            if (this._taskEpoch !== epoch) break; // a task stopped/looped the routine
            try {
                task.execute();
            } catch (e) {
                console.error('[Routine Engine] Scheduled task failed:', e);
            }
        }
    }

    processLerps(dt) { processLerps(this, dt); }

    /**
     * Execute one routine event: resolve `$state.` variables, resolve an
     * alias (EVENT_ALIASES), apply the `if:` live-input gate, dispatch to the
     * type's single handler, then notify subscribers. An unknown type warns
     * once per player and is still emitted (the UI may render it).
     * @param {Record<string, any>} event
     */
    executeEvent(event) {
        if (!event || typeof event !== 'object') return;
        if (typeof event.type !== 'string' || event.type === '') {
            console.warn("[Routine Engine] Cannot execute invalid event. Missing or invalid 'type':", event);
            return;
        }

        const resolvedEvt = resolveEventAlias(this.resolveEventVariables(event));
        if (resolvedEvt.duration !== undefined && resolvedEvt.duration < 0) resolvedEvt.duration = 0;

        // Live Input Bus condition sugar: `if: "live.alpha > 0.6"` gates any
        // event on a live feature (src/live-input-bus.js). A malformed or
        // unavailable condition fails open — see LiveInputBus.evaluateCondition.
        if (resolvedEvt.if !== undefined && this.liveInputBus && !this.liveInputBus.evaluateCondition(resolvedEvt.if)) {
            return;
        }

        const handler = this.handlers.get(resolvedEvt.type);
        if (handler) {
            try {
                const result = handler(resolvedEvt);
                if (result && typeof result.catch === 'function') {
                    result.catch((err) => console.error(`[Routine Engine] Async handler '${resolvedEvt.type}' failed:`, err));
                }
            } catch (handlerError) {
                console.error(`[Routine Engine] Error executing handler '${resolvedEvt.type}':`, handlerError);
            }
        } else if (!this._warnedTypes.has(resolvedEvt.type)) {
            this._warnedTypes.add(resolvedEvt.type);
            console.warn(`[Routine Engine] Unhandled event type: '${resolvedEvt.type}'`);
        }

        // Dispatch to UI listeners
        this.emitEvent(resolvedEvt);

        // [Safety Guard] Ensure player state is valid after event execution
        if (this.state.respirationRate < 1.0) {
            this.state.respirationRate = 1.0;
        }
    }

    resolveEventVariables(event) { return resolveEventVariables(this, event); }

    clearLerps() {
        this.activeLerps = [];
        this.cancelTasks();
        console.log("[Routine Engine] All active lerps cancelled.");
    }

    /**
     * Start an eased transition of one parameter. With `delay`, the lerp is
     * scheduled on the routine clock and reads its start value (and cancels
     * other lerps of the same key) when the delay ends, not now.
     * @param {Record<string, any>} event - { key, value | path, duration?, ease?, delay?, target? }
     */
    startLerp(event) { startLerp(this, event); }

    syncHRV(peakTime, intensity) {
        // Fallback to overview or default camera path if no regions are defined
        let targetRegion = 'overview';
        if (this.cameraRegions && this.cameraRegions.size > 0) {
            // Pick a random region to switch to
            const regions = Array.from(this.cameraRegions.keys());
            targetRegion = regions[Math.floor(Math.random() * regions.length)];
        }

        console.log(`[Routine] Triggering external HRV Sync: peakTime=${peakTime}, intensity=${intensity}`);

        // Inject the hrv_sync event
        this.executeEvent({ type: 'hrv_sync', intensity: intensity, duration: peakTime });
        // And inject a camera transition
        this.executeEvent({ type: 'camera', target: targetRegion, duration: peakTime, ease: 'sineInOut' });
    }

    getAPI() {
        return createRoutineAPI(this);
    }
}
