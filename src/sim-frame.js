// @ts-check
// src/sim-frame.js
// [Sim Clock] What happens before every field step, on both backends —
// docs/tensor-physics.md §12.2. Everything the field's input depends on
// (routine events, altitude, TMS, stimuli) advances here, once per step, so the
// same routine gives the same field at any frame rate.
import { FIELD_DT } from './sim-clock.js';

/** Stimuli are kept inside the field's cube (BRAIN_RANGE). */
const STIMULUS_LIMIT = 1.6;

/** Dropped time handed to a routine at most, per frame (s): a hidden tab must not skip a routine ahead. */
const MAX_DROPPED_FORWARDED = 1;
/** Steps over which sustained hypoxia wears mitochondrial function down (28.8 simulated seconds). */
const HYPOXIA_ONSET_STEPS = 1800;

/** @typedef {import('./stimulus-queue.js').StepStimuli} StepStimuli */

/**
 * The renderer state this module drives; both backends create it in their
 * constructors.
 * @typedef {Object} SimulatedRenderer
 * @property {import('./sim-clock.js').SimClock} simClock
 * @property {import('./stimulus-queue.js').StimulusQueue} stimulusQueue
 * @property {Set<(seconds: number) => void>} simListeners
 * @property {{ pos: number[], injectedAt: number }} stimulus
 * @property {TmsPulse|null} tms
 * @property {{ activationSteps: number }} _altitudeInternal
 * @property {() => void} cancelTMS
 * @property {(x: number, y: number, z: number, intensity: number) => void} injectStimulus
 * @property {any} params
 * @property {number} time
 * @property {number|undefined} frameSeconds
 */

/** @typedef {{ center: number[], strength: number, radius: number, duration: number, steps: number }} TmsPulse `duration` in ms, `steps` taken so far. */

/**
 * Advance the simulation by one frame: for each step due, move `time`, run the
 * listeners and the per-step state, then call `onStep` with that step's stimuli.
 * @param {SimulatedRenderer} renderer
 * @param {number|undefined} timestamp The animation frame's; undefined takes exactly one step.
 * @param {number} maxSteps Cap for this frame.
 * @param {(stimuli: StepStimuli) => void} onStep
 * @returns {import('./sim-clock.js').SimTick}
 */
export function runSimulationFrame(renderer, timestamp, maxSteps, onStep) {
    const clock = renderer.simClock;
    const before = clock.stepCount;
    const tick = timestamp === undefined ? clock.advance(1) : clock.tick(timestamp, { maxSteps });
    renderer.frameSeconds = tick.frameSeconds;

    // A copy: a listener may remove and re-add itself (a routine starting another).
    const notify = (/** @type {number} */ seconds) => { for (const listener of [...renderer.simListeners]) listener(seconds); };
    // Time the field gave up still passes for the routine, which has to stay
    // with its narration.
    if (tick.dropped > 0) notify(Math.min(tick.dropped, MAX_DROPPED_FORWARDED));

    for (let i = 1; i <= tick.steps; i++) {
        renderer.time = (before + i) * clock.dt;
        notify(clock.dt);
        advanceAltitude(renderer, 1);
        advanceTms(renderer);
        onStep(renderer.stimulusQueue.takeStep());
    }
    if (tick.steps === 0) advanceAltitude(renderer, 0);
    // Between steps the drawing keeps moving smoothly.
    renderer.time = tick.time + tick.alpha * clock.dt;
    return tick;
}

/**
 * Derive the hypoxia params from `params.altitude`, `steps` field steps later.
 * @param {Pick<SimulatedRenderer, 'params' | '_altitudeInternal'>} renderer
 * @param {number} steps
 */
function advanceAltitude({ params, _altitudeInternal: state }, steps) {
    // Linear approximation of the barometric formula: 1.0 at 0 m → 0.35 at 8000 m
    // (~35% of sea-level pressure).
    const altFraction = Math.min(1.0, (params.altitude || 0) / 8000);
    params.oxygenLevel = Math.max(0.35, 1.0 - altFraction * 0.65);
    // Hypoxia stress: sigmoid, peak response at 4000–5000 m.
    params.hypoxiaStress = altFraction > 0.5
        ? 1.0 / (1.0 + Math.exp(-10 * (altFraction - 0.5)))
        : altFraction * 0.2;
    // Hypoxia increases ATP demand…
    params.metabolicRate = 1.0 + params.hypoxiaStress;
    // …and, sustained, wears mitochondrial function down.
    if (params.hypoxiaStress > 0.5) {
        state.activationSteps += steps;
        params.mitochondrialFunction = Math.max(0.3, 1.0 - state.activationSteps / HYPOXIA_ONSET_STEPS);
    } else {
        state.activationSteps = 0;
        params.mitochondrialFunction = 1.0;
    }
}

/**
 * One step of the pulse triggerTMS() started: a 0 → 1 → 0 sine envelope on
 * `params.tmsPulse`, and a stimulus of a tenth of it.
 * @param {SimulatedRenderer} renderer
 */
function advanceTms(renderer) {
    const { tms, params } = renderer;
    if (!tms) return;
    const elapsedMs = tms.steps++ * FIELD_DT * 1000;
    if (elapsedMs > tms.duration) {
        renderer.cancelTMS();
        return;
    }
    params.tmsPulse = Math.sin((elapsedMs / tms.duration) * Math.PI) * tms.strength;
    const intensity = params.tmsPulse * 0.1;
    if (intensity <= 0.01) return;
    const [x, y, z] = tms.center;
    renderer.injectStimulus(x, y, z, intensity);
}

/** @param {number} v */
const clampToField = (v) => Math.max(-STIMULUS_LIMIT, Math.min(STIMULUS_LIMIT, v));

/**
 * The facade methods that feed the simulation, the same on both backends
 * (src/renderer-contract.js).
 * @param {{ prototype: any }} Target
 */
export function applySimulationMethods(Target) {
    /** Re-derive the hypoxia params after `params.altitude` changed; takes no step. */
    Target.prototype.updateAltitudeState = function() {
        advanceAltitude(this, 0);
    };

    /**
     * Queue a stimulus for the next field step (§12.3). `duration` fades it out
     * linearly, `decayHalfLife` exponentially (it wins); both in simulated
     * seconds. `radius` null/0 is the default brush.
     */
    Target.prototype.injectStimulus = function(targetX, targetY, targetZ, intensity, duration = 0.0, radius = null, erase = false, decayHalfLife = 0.0) {
        if ([targetX, targetY, targetZ, intensity, duration].some((val) => isNaN(val))) {
            console.warn('Neuro-Weaver: Invalid stimulus parameters ignored');
            return;
        }
        const pos = [targetX, targetY, targetZ].map(clampToField);
        // The latest injection, for what follows it: the clipmap's 'auto' focus
        // and immune surges. The field reads the queue.
        this.stimulus.pos = pos;
        this.stimulus.injectedAt = performance.now();
        this.stimulusQueue.push({
            pos, intensity, duration,
            radius: radius === null || isNaN(radius) ? 0 : Math.max(0, radius),
            erase: Boolean(erase),
            halfLife: decayHalfLife,
        });
    };

    /** §6.10, for one step. */
    Target.prototype.injectElectrical = function(intensity) {
        if (!isNaN(intensity)) this.stimulusQueue.electrical = Math.max(0, intensity);
    };

    /** §6.10, for one step. */
    Target.prototype.injectMercury = function(intensity) {
        if (!isNaN(intensity)) this.stimulusQueue.mercury = Math.max(0, intensity);
    };

    /** Start a TMS pulse; advanceTms() plays it, `durationMs` of simulated time. */
    Target.prototype.triggerTMS = function(center, strength = 1.2, radius = 0.28, durationMs = 650) {
        this.tms = { center, strength, radius, duration: durationMs, steps: 0 };
        this.params.tmsCenterX = center[0];
        this.params.tmsCenterY = center[1];
        this.params.tmsCenterZ = center[2];
        this.params.tmsActive = strength;
        this.params.tmsRadius = radius;
    };

    /** End a running TMS pulse. */
    Target.prototype.cancelTMS = function() {
        this.tms = null;
        this.params.tmsActive = 0.0;
        this.params.tmsPulse = 0.0;
    };
}
