// @ts-check
// src/wasm-engine-host.js
// [Phase D] The worker side of the off-main-thread WASM engine: the message
// protocol and the tensor handoff. src/wasm-engine-worker.js wires it to the
// worker's global scope; src/wasm-engine-proxy.js is the main-thread side.
// Kept free of any import of the engine itself (the engine is injected), so
// tests/test_wasm_engine_worker.js can drive it in Node with a fake engine.
//
// Protocol (main → worker). Messages are handled strictly in arrival order,
// so a stimulus posted after a step request lands after that step:
//   {type:'init', id, voxelDim, shared}  load the engine; reply {ok, reason,
//                                        buildFeatures, threads}. `shared` is
//                                        the SharedArrayBuffer of the shared
//                                        handoff, or null for transfer.
//   {type:'step', seq, epoch, params, buffer?}
//                                        `params` is one TensorParams image
//                                        (an ArrayBuffer) per step: load and
//                                        step each in order, publish the last
//                                        field, post {type:'stepped'}.
//   {type:'inject'|'fibers'|'ai'|'tensor'|'reset', …}  engine inputs; no reply.
//   {type:'benchmark'|'threads', id, …}  RPCs; reply {type:'reply', id, result}.
//
// Tensor handoff — the field never crosses as a structured clone:
//   transfer  `buffer` arrives with the step request (transferred, zero-copy),
//             is filled, and goes back in {type:'stepped', buffer}. The main
//             thread keeps two and ping-pongs them. Works on any page.
//   shared    one SharedArrayBuffer: a 16-byte Int32 header, then two
//             voxelCount-float slots. The worker writes the slot that is NOT
//             the front, then publishes with Atomics — EPOCH, FRONT, then SEQ —
//             so a main thread that loads SEQ first sees a consistent frame.
//             Needs crossOriginIsolated. {type:'stepped'} still follows (no
//             buffer), so the main thread can send the next request at once.
// The main thread only ever reads the front slot, and the worker only writes
// the back slot of the request in flight, so a read and a write never touch
// the same slot (the argument is spelled out in wasm-engine-proxy.js).
//
// `epoch` lets the main thread discard a step that was in flight when it reset
// or overwrote the field — that step's result predates the change.

import { COMPUTE_UNIFORM_BYTE_SIZE } from './shaders/uniform-layout.js';

/** Int32 indices into the shared header. */
export const SHARED_CTRL = Object.freeze({
    FRONT: 0,  // the slot (0 or 1) holding the newest published field
    SEQ: 1,    // seq of the newest published step (0 = none yet)
    EPOCH: 2,  // epoch that step was requested under
});
const SHARED_HEADER_BYTES = 16;

/**
 * Byte length of the shared handoff buffer for `voxelCount` voxels.
 * @param {number} voxelCount
 * @returns {number}
 */
export function sharedTensorByteLength(voxelCount) {
    return SHARED_HEADER_BYTES + 2 * voxelCount * 4;
}

/**
 * The header and the two slots of a shared handoff buffer.
 * @param {SharedArrayBuffer} sab
 * @param {number} voxelCount
 * @returns {{ctrl: Int32Array, slots: [Float32Array, Float32Array]}}
 */
export function sharedTensorViews(sab, voxelCount) {
    return {
        ctrl: new Int32Array(sab, 0, SHARED_HEADER_BYTES / 4),
        slots: [
            new Float32Array(sab, SHARED_HEADER_BYTES, voxelCount),
            new Float32Array(sab, SHARED_HEADER_BYTES + voxelCount * 4, voxelCount),
        ],
    };
}

/**
 * What the host needs from the engine — WasmTensorEngine's worker-facing subset.
 * @typedef {Object} HostedEngine
 * @property {number} voxelCount
 * @property {boolean} available
 * @property {string|null} unavailableReason
 * @property {{simd128: boolean, pthreads: boolean}|null} buildFeatures
 * @property {number} threadCount
 * @property {() => Promise<boolean>} init
 * @property {(image: Uint8Array) => void} setParamsImage
 * @property {() => void} step
 * @property {(out: Float32Array) => void} copyTensorInto
 * @property {(data: Float32Array|null) => boolean} setFiberAffinities
 * @property {(data: Float32Array|null) => boolean} setAiTensor
 * @property {(atlas: {labels: Uint8Array, table: Float32Array}|null) => boolean} setRegionAtlas
 * @property {(data: Float32Array) => boolean} setTensorData
 * @property {(x: number, y: number, z: number, intensity: number,
 *             opts?: {radius?: number, erase?: boolean, mitochondrialFunction?: number}) => void} injectStimulus
 * @property {() => void} reset
 * @property {(steps?: number, dt?: number) => ({steps: number, elapsedMs: number, stepsPerSec: number}|null)} benchmark
 * @property {(threads: number) => number} setThreadCount
 */

/**
 * @typedef {(message: Object, transfer?: Transferable[]) => void} PostFn
 */

/**
 * @param {{post: PostFn, createEngine: (voxelDim: number) => HostedEngine,
 *          now?: () => number}} deps
 * @returns {{handle: (msg: any) => Promise<void>}}
 */
export function createWasmEngineHost({ post, createEngine, now = () => performance.now() }) {
    /** @type {HostedEngine|null} */
    let engine = null;
    /** @type {Promise<boolean>|null} */
    let ready = null;
    /** @type {{ctrl: Int32Array, slots: [Float32Array, Float32Array]}|null} */
    let shared = null;

    /** @param {any} msg */
    async function init(msg) {
        try {
            engine = createEngine(msg.voxelDim);
            const ok = await engine.init();
            if (ok && msg.shared) shared = sharedTensorViews(msg.shared, engine.voxelCount);
            post({
                type: 'reply', id: msg.id,
                result: {
                    ok,
                    reason: ok ? null : engine.unavailableReason,
                    buildFeatures: engine.buildFeatures,
                    threads: engine.threadCount,
                },
            });
            return ok;
        } catch (err) {
            post({ type: 'reply', id: msg.id, result: { ok: false, reason: errorMessage(err) } });
            return false;
        }
    }

    /**
     * @param {HostedEngine} eng
     * @param {any} msg
     */
    function step(eng, msg) {
        /** @type {string|null} */
        let error = null;
        const steps = msg.params.byteLength / COMPUTE_UNIFORM_BYTE_SIZE;
        const t0 = now();
        try {
            // [Sim Clock] One TensorParams image per step, back to back.
            for (let i = 0; i < steps; i++) {
                eng.setParamsImage(new Uint8Array(msg.params, i * COMPUTE_UNIFORM_BYTE_SIZE, COMPUTE_UNIFORM_BYTE_SIZE));
                eng.step();
            }
            if (shared) {
                const { ctrl, slots } = shared;
                const back = 1 - Atomics.load(ctrl, SHARED_CTRL.FRONT);
                eng.copyTensorInto(slots[back]);
                // Publish: SEQ last, so a reader that sees the new SEQ sees the rest.
                Atomics.store(ctrl, SHARED_CTRL.EPOCH, msg.epoch);
                Atomics.store(ctrl, SHARED_CTRL.FRONT, back);
                Atomics.store(ctrl, SHARED_CTRL.SEQ, msg.seq);
            } else {
                eng.copyTensorInto(new Float32Array(msg.buffer));
            }
        } catch (err) {
            error = errorMessage(err);
        }
        const ms = now() - t0;
        if (shared) {
            post({ type: 'stepped', seq: msg.seq, epoch: msg.epoch, steps, ms, error });
        } else {
            // The buffer goes back even on error: the main thread owns two.
            post({ type: 'stepped', seq: msg.seq, epoch: msg.epoch, steps, ms, error, buffer: msg.buffer }, [msg.buffer]);
        }
    }

    /** @param {any} msg */
    async function handle(msg) {
        if (!msg || typeof msg !== 'object') return;
        if (msg.type === 'init') {
            // Set synchronously, so every later message awaits it in order.
            ready = init(msg);
            return;
        }
        const ok = ready ? await ready : false;
        const eng = engine;
        if (!ok || !eng) {
            if (msg.type === 'step') {
                post({ type: 'stepped', seq: msg.seq, epoch: msg.epoch, ms: 0, error: 'engine not initialised',
                    buffer: msg.buffer }, msg.buffer ? [msg.buffer] : []);
            } else if (msg.id !== undefined) {
                post({ type: 'reply', id: msg.id, result: null, error: 'engine not initialised' });
            }
            return;
        }
        try {
            switch (msg.type) {
                case 'step':
                    step(eng, msg);
                    break;
                case 'inject':
                    eng.injectStimulus(msg.x, msg.y, msg.z, msg.intensity, msg.options);
                    break;
                case 'fibers':
                    eng.setFiberAffinities(msg.data);
                    break;
                case 'ai':
                    eng.setAiTensor(msg.data);
                    break;
                case 'atlas':
                    eng.setRegionAtlas(msg.atlas);
                    break;
                case 'tensor':
                    eng.setTensorData(msg.data);
                    break;
                case 'reset':
                    eng.reset();
                    break;
                case 'benchmark':
                    post({ type: 'reply', id: msg.id, result: eng.benchmark(msg.steps, msg.dt) });
                    break;
                case 'threads':
                    post({ type: 'reply', id: msg.id, result: eng.setThreadCount(msg.threads) });
                    break;
                default:
                    post({ type: 'error', message: `unknown message type ${String(msg.type)}` });
            }
        } catch (err) {
            if (msg.id !== undefined) post({ type: 'reply', id: msg.id, result: null, error: errorMessage(err) });
            else post({ type: 'error', message: `${msg.type}: ${errorMessage(err)}` });
        }
    }

    return { handle };
}

/** @param {unknown} err */
function errorMessage(err) {
    return err instanceof Error ? err.message : String(err);
}
