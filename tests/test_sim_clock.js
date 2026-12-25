// tests/test_sim_clock.js
// [Sim Clock] Simulated time does not depend on the display (docs/tensor-physics.md §12):
//   1. SimClock: step counts at 30–144 Hz and jittered, cap, suspension, pause,
//      speed, manual advance.
//   2. StimulusQueue: what each step applies.
//   3. The whole chain without a browser — RoutinePlayer, the shared per-step
//      code and the WebGL2 backend's CPU stepper: the same routine at two frame
//      rates gives the same field, bit for bit; two injections both land.
import assert from 'node:assert/strict';
import test from 'node:test';
import { FIELD_DT, MAX_SUBSTEPS, SimClock, frameEase, substepLimit } from '../src/sim-clock.js';
import { applySimulationMethods } from '../src/sim-frame.js';
import { MAX_QUEUED_STIMULI, MAX_STIMULI_PER_STEP, StimulusQueue } from '../src/stimulus-queue.js';
import { applyLifecycleMethods } from '../src/brain-renderer-webgl/lifecycle.js';
import { applyTensorSimMethods } from '../src/brain-renderer-webgl/tensor-sim.js';
import { makeProceduralAtlas } from '../src/anatomy/procedural-atlas.js';
import { createDefaultRendererParams } from '../src/renderer-params.js';
import { RoutinePlayer } from '../src/routine-player.js';
import { writeTensorParams } from '../src/wasm-engine.js';
import { COMPUTE_UNIFORM_BYTE_SIZE, COMPUTE_UNIFORM_OFFSETS } from '../src/shaders/uniform-layout.js';
import { DEFAULT_VOXEL_DIM, voxelCountFor } from '../src/voxel-dim.js';

/** Deterministic noise in [0, 1). */
function rng(seed) {
    let s = seed >>> 0;
    return () => { s = (Math.imul(s, 1664525) + 1013904223) >>> 0; return s / 2 ** 32; };
}
/** Frame timestamps (ms) for `seconds` at `hz`; jitter is a fraction of the interval. */
function* frames(hz, seconds, jitter = 0) {
    const noise = rng(7);
    const interval = 1000 / hz;
    const start = 1234.5;
    for (let i = 0; i <= Math.round(hz * seconds); i++) {
        const last = i === Math.round(hz * seconds);
        yield start + i * interval + (i && !last ? (noise() - 0.5) * jitter * interval : 0);
    }
}

await test('SimClock: the same simulated time at any refresh rate', () => {
    const counts = {};
    for (const [name, hz, jitter] of /** @type {const} */ ([['30', 30, 0], ['60', 60, 0], ['90', 90, 0], ['144', 144, 0], ['60 jittered', 60, 0.9], ['144 jittered', 144, 0.9]])) {
        const clock = new SimClock();
        for (const t of frames(hz, 10, jitter)) {
            const { steps, alpha, time } = clock.tick(t);
            assert.ok(Number.isInteger(steps) && steps >= 0 && steps <= MAX_SUBSTEPS);
            assert.ok(alpha >= 0 && alpha < 1);
            assert.equal(time, clock.stepCount * FIELD_DT);
        }
        assert.equal(clock.droppedTime, 0, `${name} Hz drops nothing`);
        counts[name] = clock.stepCount;
    }
    for (const [name, count] of Object.entries(counts)) {
        assert.ok(Math.abs(count - 10 / FIELD_DT) <= 1, `${name} Hz: ${count} steps in 10 s, expected ${10 / FIELD_DT}`);
    }
});

await test('SimClock: a hidden tab resumes without a burst', () => {
    const clock = new SimClock();
    let t = 0;
    for (; t < 1000; t += 1000 / 60) clock.tick(t);
    const before = clock.stepCount;
    t += 600_000;
    assert.ok(clock.tick(t).steps <= 1, 'the first frame back takes at most one step');
    assert.ok(Math.abs(clock.droppedTime - 600) < 0.1, `the gap is accounted for: ${clock.droppedTime}`);
    for (let i = 1; i <= 60; i++) assert.ok(clock.tick(t + i * 1000 / 60).steps <= 2, 'and nothing is caught up later');
    assert.ok(Math.abs(clock.stepCount - before - 63) <= 1);
});

await test('SimClock: cap, pause, speed and manual steps', () => {
    const slow = new SimClock();
    slow.tick(0);
    const tick = slow.tick(500);
    assert.equal(tick.steps, MAX_SUBSTEPS);
    assert.ok(Math.abs(tick.dropped - (31 - MAX_SUBSTEPS) * FIELD_DT) < 1e-9, 'steps over the cap are dropped, not owed');
    assert.equal(slow.tick(516).steps, 1);
    assert.equal(slow.tick(1000, { maxSteps: 2 }).steps, 2);
    assert.equal(slow.tick(1016, { maxSteps: 0 }).steps, 0);

    const clock = new SimClock();
    clock.tick(0);
    clock.paused = true;
    assert.equal(clock.tick(100).steps, 0);
    clock.paused = false;
    assert.equal(clock.tick(116).steps, 1, 'time paused is not owed');
    assert.equal(clock.droppedTime, 0);
    clock.speed = 0.5;
    assert.equal(clock.tick(180).steps, 2);
    clock.speed = 2;
    assert.equal(clock.tick(212).steps, 4);
    clock.speed = 1;

    const manual = clock.advance(3);
    assert.deepEqual([manual.steps, manual.alpha, manual.frameSeconds], [3, 0, undefined]);
    assert.equal(clock.tick(900).steps, 0, 'the next tick measures from its own timestamp');
    assert.equal(clock.tick(916).steps, 1);
    assert.equal(new SimClock().tick(1e6).steps, 0, 'the first frame only sets the origin');
});

await test('substepLimit() and frameEase()', () => {
    assert.deepEqual([null, 0, 1, 8, 20, 500].map(substepLimit), [8, 8, 8, 4, 1, 1]);
    assert.equal(frameEase(0.1, undefined), 0.1);
    assert.ok(Math.abs(frameEase(0.1, 1 / 60) - 0.1) < 1e-12);
    const two = 1 - (1 - frameEase(0.1, 1 / 120)) ** 2;
    assert.ok(Math.abs(two - 0.1) < 1e-12, 'two 120 Hz frames ease as far as one 60 Hz frame');
});

/** The stimuli of one step, inline and extra, as a list. */
const listOf = (step) => [
    ...(step.active > 0 ? [{ x: step.pos[0], active: step.active }] : []),
    ...Array.from({ length: step.extra.length / 8 }, (_, i) => ({ x: step.extra[i * 8], active: step.extra[i * 8 + 3] })),
];
const xs = (step) => listOf(step).map((s) => Math.round(s.x * 100) / 100);

await test('StimulusQueue: order, merging, decay and the per-step limit', () => {
    const q = new StimulusQueue();
    assert.deepEqual(listOf(q.takeStep()), []);
    q.push({ pos: [0.1, 0, 0], intensity: 1 });
    q.push({ pos: [0.9, 0, 0], intensity: 0.5 });
    q.push({ pos: [0.5, 0, 0], intensity: 0 });
    assert.deepEqual(xs(q.takeStep()), [0.1, 0.9], 'both act, in arrival order; zero intensity adds nothing');
    assert.deepEqual(listOf(q.takeStep()), [], 'one-shots act on one step');

    q.push({ pos: [0.1, 0, 0], intensity: 1 });
    q.push({ pos: [0.11, 0, 0], intensity: 0.4 });
    assert.deepEqual(listOf(q.takeStep()).map((s) => s.active), [1], 'the same touch twice is applied once, at the stronger');
    q.push({ pos: [0.1, 0, 0], intensity: 1, radius: 0.2 });
    q.push({ pos: [0.1, 0, 0], intensity: 1, radius: 0.2, erase: true });
    assert.equal(listOf(q.takeStep()).length, 2, 'paint and erase never merge');

    // Half-life and ramp follow simulated time.
    q.push({ pos: [0, 0, 0], intensity: 1, halfLife: 10 * FIELD_DT });
    q.push({ pos: [1, 0, 0], intensity: 1, duration: 4 * FIELD_DT });
    const seen = Array.from({ length: 11 }, () => listOf(q.takeStep()));
    assert.ok(Math.abs(seen[10][0].active - 0.5) < 1e-6);
    assert.deepEqual(seen.map((s) => s.length).slice(0, 6), [2, 2, 2, 2, 1, 1]);
    assert.ok(Math.abs(seen[2][1].active - 0.5) < 1e-6);
    q.clear();

    // A held brush that moves leaves its old position.
    q.push({ pos: [0, 0, 0], intensity: 1, radius: 0.2, halfLife: 0.3 });
    q.takeStep();
    q.push({ pos: [0.1, 0, 0], intensity: 1, radius: 0.2, halfLife: 0.3 });
    q.push({ pos: [0.2, 0, 0], intensity: 1, radius: 0.2, halfLife: 0.3 });
    assert.deepEqual(xs(q.takeStep()), [0.1, 0.2], 'a position no step had seen still leaves its mark');
    assert.deepEqual(xs(q.takeStep()), [0.2]);
    q.clear();

    for (let i = 0; i < 20; i++) q.push({ pos: [i * 0.07 - 0.7, 0, 0], intensity: 1 });
    const steps = [q.takeStep(), q.takeStep(), q.takeStep(), q.takeStep()].map((s) => listOf(s).length);
    assert.deepEqual(steps, [MAX_STIMULI_PER_STEP, MAX_STIMULI_PER_STEP, 4, 0], 'more than fit wait for the next step');
    for (let i = 0; i < 200; i++) q.push({ pos: [i, 0, 0], intensity: 1 });
    assert.equal(q.entries.length, MAX_QUEUED_STIMULI);

    q.electrical = 0.7;
    assert.equal(q.takeStep().electricalActive, 0.7);
    assert.equal(q.takeStep().electricalActive, 0);
});

await test('writeTensorParams() carries every stimulus of the step', () => {
    const q = new StimulusQueue();
    for (const x of [0.1, 0.4, 0.8]) q.push({ pos: [x, 0, 0], intensity: x, erase: x === 0.8 });
    const view = new DataView(new ArrayBuffer(COMPUTE_UNIFORM_BYTE_SIZE));
    writeTensorParams(view, 32, 0, {}, q.takeStep());
    const f = (/** @type {number} */ slot) => Math.round(view.getFloat32(slot * 4, true) * 100) / 100;
    const O = COMPUTE_UNIFORM_OFFSETS;
    assert.equal(f(O.stimulusActive), 0.1);
    assert.equal(view.getUint32(O.stimulusExtraCount * 4, true), 2);
    assert.deepEqual([f(O.stimulusExtra), f(O.stimulusExtra + 3), f(O.stimulusExtra + 5)], [0.4, 0.4, 0]);
    assert.deepEqual([f(O.stimulusExtra + 8), f(O.stimulusExtra + 11), f(O.stimulusExtra + 13)], [0.8, 0.8, 1]);
});

/** The WebGL2 backend's simulation, without WebGL. */
class HeadlessRenderer {
    constructor() {
        this.backendType = 'webgl';
        this.isRunning = true;
        this.voxelDim = DEFAULT_VOXEL_DIM;
        this.voxelCount = voxelCountFor(this.voxelDim);
        this.params = { ...createDefaultRendererParams(), amplitude: 0.4 };
        this.time = 0;
        this.simClock = new SimClock();
        this.simListeners = new Set();
        this.stimulusQueue = new StimulusQueue();
        this.stimulus = { pos: [0, 0, 0], injectedAt: 0 };
        this.tms = null;
        this._altitudeInternal = { activationSteps: 0 };
        this.regionAtlas = makeProceduralAtlas(this.voxelDim);
        this._lastHumanTensor = new Float32Array(this.voxelCount);
        this._nextHumanTensor = new Float32Array(this.voxelCount);
        this.fiberAffinityData = null;
        this.tensorPlaybackMode = false;
        this.targetRotation = { x: 0, y: 0 };
    }
    setParams(p) { Object.assign(this.params, p); }
    /** The substep cap follows the measured step time, which this test must not depend on. */
    get _lastFieldStepMs() { return 0; }
    set _lastFieldStepMs(_) {}
}
applyTensorSimMethods(/** @type {any} */ (HeadlessRenderer));
applyLifecycleMethods(/** @type {any} */ (HeadlessRenderer));
applySimulationMethods(HeadlessRenderer);

const ROUTINE = [
    { time: 0, type: 'stimulus', target: 'frontal', intensity: 1 },
    { time: 0.2, type: 'lerp', key: 'frequency', to: 6, duration: 0.5 },
    { time: 0.31, type: 'stimulus', target: 'occipital', intensity: 0.8, duration: 0.2 },
    { time: 0.31, type: 'tms', target: 'motor', intensity: 1.2, duration: 0.3 },
    { time: 0.6, type: 'param', key: 'altitude', value: 8000 },
];

/** @param {number} hz @param {number} jitter */
function play(hz, jitter, steps = 75) {
    const r = /** @type {any} */ (new HeadlessRenderer());
    const quiet = { log: console.log, warn: console.warn };
    console.log = console.warn = () => {};
    try {
        const player = new RoutinePlayer(r, { frontal: [0, 0.3, 1], occipital: [0, 0.2, -1], motor: [0.2, 0.9, 0] }, {});
        player.loadRoutine(structuredClone(ROUTINE));
        /** @type {string[]} */
        const fired = [];
        const execute = player.executeEvent.bind(player);
        player.executeEvent = (/** @type {any} */ e) => { fired.push(`${e.type}@${r.simClock.stepCount}`); return execute(e); };
        const field = [];
        player.play();
        r.updateTensorSimulation = ((step) => function (/** @type {any} */ stimuli) {
            step.call(this, stimuli);
            if (field.push(1) === steps) { r.captured = this._lastHumanTensor.slice(); r.capturedAt = this.time; }
        })(r.updateTensorSimulation);
        for (const t of frames(hz, 1.5, jitter)) r.advanceSimulation(t);
        player.stop();
        return r;
    } finally { Object.assign(console, quiet); }
}

await test('The same routine at two frame rates gives the same field, bit for bit', () => {
    const at60 = play(60, 0);
    assert.ok(at60.captured.some((/** @type {number} */ v) => v > 0.05), 'the routine must reach the field');
    assert.ok(at60.params.hypoxiaStress > 0.5 && at60.params.mitochondrialFunction < 1, 'altitude acted');
    for (const [hz, jitter] of [[30, 0], [144, 0], [90, 0.8]]) {
        const other = play(hz, jitter);
        assert.equal(other.capturedAt, at60.capturedAt);
        assert.deepEqual(Buffer.from(other.captured.buffer), Buffer.from(at60.captured.buffer), `${hz} Hz differs from 60 Hz`);
    }
});

await test('Two injections in one frame both appear in the field', () => {
    const run = (/** @type {number[][]} */ sites) => {
        const r = /** @type {any} */ (new HeadlessRenderer());
        for (const [x, y, z] of sites) r.injectStimulus(x, y, z, 1, 0, 0.3);
        r.advanceSimulation();
        return r;
    };
    const a = [0.9, 0, 0], b = [-0.9, 0, 0];
    const none = run([]), both = run([a, b]);
    for (const site of [a, b]) {
        assert.ok(both.sampleField(site) > none.sampleField(site) + 0.1, `stimulus at ${site}`);
        assert.ok(Math.abs(both.sampleField(site) - run([site]).sampleField(site)) < 0.01, 'as strong as on its own');
    }
});
