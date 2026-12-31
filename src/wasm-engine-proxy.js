// @ts-check
// src/wasm-engine-proxy.js
// [Phase D] The main-thread face of the C++ BrainTensorEngine. The engine
// itself runs in a dedicated module Worker (src/wasm-engine-worker.js); this
// class has the API the renderer always used on WasmTensorEngine — init,
// update (one step; the renderer calls requestSteps()), getTensorData, setFiberAffinities, setAiTensor, injectStimulus,
// setTensorData, reset, benchmark, dispose — so its callers did not change
// (plus setRegionAtlas, §3.1).
//
// Before this, bte_update() ran on the main thread: 25–39 ms at 48³ and
// 65–98 ms at 64³ of every frame belonged to the step (single-threaded,
// before the SIMD gathers), and the render loop, input and the routine player
// waited. docs/wasm-engine.md → "Off the main thread" has the details.
//
// ── Timing: one frame behind ──────────────────────────────────────────────
// requestSteps() takes one TensorParams image per field step the frame is worth
// (writeTensorParams, the same bytes the WebGPU compute shader gets) and asks
// the worker for them as one batch, returning at once. getTensorData() returns
// the field of the newest batch that has *completed* since the last call, or
// null if none has — so the field the renderer uploads lags the parameters by
// at least one frame, more when a batch takes longer than a frame. At most one
// batch is in flight; steps requested meanwhile queue and leave together when it
// completes. No step is merged or skipped: `stepCapacity` is how many the
// renderer may ask for this frame, so an engine slower than real time makes the
// clock drop simulated time (src/sim-clock.js) instead of building a queue.
//
// ── Handoff ────────────────────────────────────────────────────────────────
//   'shared'   (crossOriginIsolated): one SharedArrayBuffer double buffer
//              (layout: wasm-engine-host.js). getTensorData() reads the front
//              slot the worker published with Atomics — no copy, no message.
//   'transfer' (any page — production today): two ArrayBuffers ping-pong,
//              moved, not copied, with each step request and its reply.
// In both, the array getTensorData() returns is valid until the next
// requestSteps() / getTensorData() call: use it synchronously (queue.writeBuffer
// and TypedArray.set copy at call time), never keep it.
//
// Why a read never races a write, shared mode: the worker only writes the
// slot that is not FRONT, and only while a request is in flight; the main
// thread reads only the slot FRONT names, synchronously, inside one task. The
// worker cannot start writing the slot being read: that needs a request
// dispatched *after* the step that made it FRONT completed, and requests are
// sent from this thread's later tasks ('stepped' handler or requestSteps()).

import { COMPUTE_UNIFORM_BYTE_SIZE } from './shaders/uniform-layout.js';
import { substepLimit } from './sim-clock.js';
import { DEFAULT_VOXEL_DIM, assertVoxelDim, voxelCountFor } from './voxel-dim.js';
import { writeTensorParams } from './wasm-engine.js';
import { SHARED_CTRL, sharedTensorByteLength, sharedTensorViews } from './wasm-engine-host.js';

/** @param {ArrayBuffer[]} images @returns {ArrayBuffer} */
function concatImages(images) {
    const block = new Uint8Array(images.length * COMPUTE_UNIFORM_BYTE_SIZE);
    images.forEach((image, i) => block.set(new Uint8Array(image), i * COMPUTE_UNIFORM_BYTE_SIZE));
    return block.buffer;
}

/** How long init() waits for the worker to load the engine. */
const INIT_TIMEOUT_MS = 30000;

/**
 * Which handoff a page can use. Pure, for tests.
 * @param {boolean} crossOriginIsolated
 * @param {boolean} hasSharedArrayBuffer
 * @returns {'shared'|'transfer'}
 */
export function chooseTensorHandoff(crossOriginIsolated, hasSharedArrayBuffer) {
    return crossOriginIsolated && hasSharedArrayBuffer ? 'shared' : 'transfer';
}

/**
 * The parts of a Worker the proxy uses (a real Worker, or a test double).
 * @typedef {Object} EngineWorker
 * @property {(message: any, transfer: Transferable[]) => void} postMessage
 * @property {((event: MessageEvent) => void) | null} onmessage
 * @property {((event: ErrorEvent) => void) | null} onerror
 * @property {() => void} terminate
 */

/** @returns {EngineWorker} */
function createEngineWorker() {
    // Literal `new Worker(new URL(...), {type:'module'})`: the form Vite
    // detects and bundles as a worker chunk.
    return new Worker(new URL('./wasm-engine-worker.js', import.meta.url), { type: 'module' });
}

export class WasmEngineProxy {
    /**
     * @param {number} [voxelDim]
     * @param {{createWorker?: () => EngineWorker,
     *          handoff?: 'shared'|'transfer',
     *          initTimeoutMs?: number}} [options]
     *        test seams: a worker factory, a forced handoff, the init timeout
     */
    constructor(voxelDim = DEFAULT_VOXEL_DIM, options = {}) {
        assertVoxelDim(voxelDim, 'WasmEngineProxy');
        this.voxelDim = voxelDim;
        this.voxelCount = voxelCountFor(voxelDim);
        this.available = false;
        /** @type {string|null} why init() last resolved false; null once available */
        this.unavailableReason = null;
        /** @type {{simd128: boolean, pthreads: boolean}|null} from bte_build_features() */
        this.buildFeatures = null;
        /** Threads the worker's bte_update() steps with (1 without pthreads). */
        this.threadCount = 1;
        /** @type {'shared'|'transfer'|null} the tensor handoff, once initialised */
        this.handoff = null;
        /** Worker-side duration per step of the newest completed batch, ms (0 before one). */
        this.lastStepMs = 0;
        /** Steps completed since init (for the HUD and tests). */
        this.stepsCompleted = 0;

        this._createWorker = options.createWorker ?? createEngineWorker;
        this._forcedHandoff = options.handoff ?? null;
        this._initTimeoutMs = options.initTimeoutMs ?? INIT_TIMEOUT_MS;
        /** @type {EngineWorker|null} */
        this._worker = null;
        /** @type {Promise<boolean>|null} */
        this._initPromise = null;

        // RPC replies by id.
        this._nextCallId = 1;
        /** @type {Map<number, {resolve: (value: any) => void, reject: (err: Error) => void}>} */
        this._calls = new Map();

        // Step state.
        this._seq = 0;          // seq of the newest batch requested
        this._epoch = 0;        // bumped when the field is reset/overwritten
        this._busy = false;     // a batch is in flight
        this._inFlightSteps = 0; // steps in that batch
        /** TensorParams images requested while busy: the next batch. @type {ArrayBuffer[]} */
        this._pending = [];
        this._stepErrorLogged = false;

        // 'transfer' handoff.
        /** @type {ArrayBuffer[]} */
        this._free = [];
        /** @type {Float32Array|null} */
        this._front = null;
        this._fresh = false;

        // 'shared' handoff.
        /** @type {Int32Array|null} */
        this._ctrl = null;
        /** @type {[Float32Array, Float32Array]|null} */
        this._slots = null;
        this._consumedSeq = 0;
    }

    /**
     * Start the worker and load the engine in it. Safe to call repeatedly.
     * @returns {Promise<boolean>} true if the engine is now available
     */
    init() {
        if (this.available) return Promise.resolve(true);
        if (!this._initPromise) {
            this._initPromise = this._init().finally(() => { this._initPromise = null; });
        }
        return this._initPromise;
    }

    async _init() {
        try {
            if (typeof Worker === 'undefined' && this._createWorker === createEngineWorker) {
                throw new Error('Web Workers are unavailable in this environment');
            }
            const handoff = this._forcedHandoff ?? chooseTensorHandoff(
                globalThis.crossOriginIsolated === true, typeof SharedArrayBuffer === 'function');

            /** @type {SharedArrayBuffer|null} */
            let sab = null;
            if (handoff === 'shared') {
                sab = new SharedArrayBuffer(sharedTensorByteLength(this.voxelCount));
                const views = sharedTensorViews(sab, this.voxelCount);
                this._ctrl = views.ctrl;
                this._slots = views.slots;
            } else {
                const bytes = this.voxelCount * 4;
                this._free = [new ArrayBuffer(bytes), new ArrayBuffer(bytes)];
            }

            const worker = this._createWorker();
            this._worker = worker;
            worker.onmessage = (event) => this._onMessage(event.data);
            worker.onerror = (event) => {
                // A module that fails to load (404, syntax error) lands here,
                // not in a message. Fail every pending call with it.
                const message = event?.message || 'the WASM engine worker failed to load';
                if (typeof event?.preventDefault === 'function') event.preventDefault();
                this._failCalls(new Error(message));
            };

            /** @type {{ok: boolean, reason: string|null, buildFeatures: any, threads: number}|null} */
            const ready = await this._call({ type: 'init', voxelDim: this.voxelDim, shared: sab },
                [], this._initTimeoutMs);
            if (!ready?.ok) throw new Error(ready?.reason || 'the WASM engine did not initialise');

            this.handoff = handoff;
            this.buildFeatures = ready.buildFeatures ?? null;
            this.threadCount = ready.threads ?? 1;
            this.available = true;
            this.unavailableReason = null;
            console.log(`[WasmEngineProxy] Engine running in a worker — voxelDim ${this.voxelDim}, ` +
                `${this.threadCount} thread(s), ${handoff} handoff`);
            return true;
        } catch (err) {
            this.unavailableReason = err instanceof Error ? err.message : String(err);
            console.warn('[WasmEngineProxy] Unavailable — falling back to WebGPU compute:', this.unavailableReason);
            this._teardown();
            return false;
        }
    }

    /**
     * Steps the renderer may request this frame: what the engine can do in one
     * batch (substepLimit()), less what is already waiting.
     * @returns {number}
     */
    get stepCapacity() {
        return Math.max(0, substepLimit(this.lastStepMs) - this._pending.length);
    }

    /** Steps asked for that the newest field does not have yet. */
    get stepsOwed() {
        return this._pending.length + (this._busy ? this._inFlightSteps : 0);
    }

    /**
     * Ask for these steps, in order. Returns immediately; the result appears in
     * a later getTensorData().
     * @param {ArrayBuffer[]} images One TensorParams image per step. Copied.
     */
    requestSteps(images) {
        if (!this.available || !images.length) return;
        this._pending.push(...images);
        if (!this._busy) this._dispatch();
    }

    /**
     * requestSteps() for one step with these parameters.
     * @param {number} time
     * @param {Object<string, any>} params  the renderer's params object
     * @param {import('./wasm-engine.js').TensorStimulus | null} [stimulus]
     */
    update(time, params, stimulus = null) {
        if (!this.available) return;
        const image = new ArrayBuffer(COMPUTE_UNIFORM_BYTE_SIZE);
        writeTensorParams(new DataView(image), this.voxelDim, time, params, stimulus);
        this.requestSteps([image]);
    }

    /**
     * The newest completed batch's field, if one completed since the last call; else
     * null (nothing new — keep what was uploaded). Valid until the next
     * requestSteps()/getTensorData(): copy it now, do not keep it.
     * @returns {Float32Array|null}
     */
    getTensorData() {
        if (!this.available) return null;
        if (this._ctrl && this._slots) {
            const seq = Atomics.load(this._ctrl, SHARED_CTRL.SEQ);
            if (seq === this._consumedSeq) return null;
            this._consumedSeq = seq;
            if (Atomics.load(this._ctrl, SHARED_CTRL.EPOCH) !== this._epoch) return null;
            return this._slots[Atomics.load(this._ctrl, SHARED_CTRL.FRONT)];
        }
        if (!this._fresh) return null;
        this._fresh = false;
        return this._front;
    }

    /**
     * Upload fiber tract affinities (voxelCount × 3 × vec4), or null to clear.
     * Copied to the worker; the caller keeps its array.
     * @param {Float32Array|null} data
     * @returns {boolean}
     */
    setFiberAffinities(data) {
        if (!this.available) return false;
        if (data && data.length !== this.voxelCount * 12) {
            console.warn(`[WasmEngineProxy] Fiber affinity buffer is ${data.length} floats, expected ${this.voxelCount * 12} — ignoring.`);
            return false;
        }
        this._post({ type: 'fibers', data });
        return true;
    }

    /**
     * [Anatomy] §3.1 Upload the region atlas (regionAtlasPayload()), or null
     * for the all-Default table. Copied to the worker; applies from the next
     * step. The worker's engine validates the table and keeps its previous
     * atlas if it refuses one, so the caller validates first
     * (createRegionAtlas()) — this only checks the label count.
     * @param {{labels: Uint8Array, table: Float32Array}|null} atlas
     * @returns {boolean}
     */
    setRegionAtlas(atlas) {
        if (!this.available) return false;
        if (atlas && atlas.labels.length !== this.voxelCount) {
            console.warn(`[WasmEngineProxy] Region atlas has ${atlas.labels.length} labels, expected ${this.voxelCount} — ignoring.`);
            return false;
        }
        this._post({ type: 'atlas', atlas: atlas ? { labels: atlas.labels, table: atlas.table } : null });
        return true;
    }

    /**
     * Upload the SynaptiX AI tensor (voxelCount floats), or null to clear it.
     * @param {Float32Array|null} data
     * @returns {boolean}
     */
    setAiTensor(data) {
        if (!this.available) return false;
        this._post({ type: 'ai', data: data ? data.subarray(0, this.voxelCount) : null });
        return true;
    }

    /**
     * Inject a Gaussian stimulus pulse into the worker's field. Applied after
     * any step already in flight, before the next.
     * @param {number} x
     * @param {number} y
     * @param {number} z
     * @param {number} intensity
     * @param {{radius?: number, erase?: boolean, mitochondrialFunction?: number}} [options]
     */
    injectStimulus(x, y, z, intensity, options = {}) {
        if (!this.available) return;
        this._post({ type: 'inject', x, y, z, intensity, options: { ...options } });
    }

    /**
     * Overwrite the engine's field. Steps in flight or waiting are discarded:
     * they predate this data.
     * @param {Float32Array} data
     * @returns {boolean}
     */
    setTensorData(data) {
        if (!this.available || !data) return false;
        this._invalidateInFlight();
        this._post({ type: 'tensor', data: data.subarray(0, this.voxelCount) });
        return true;
    }

    /** Zero the field (mirrors renderer.resetActivity()); discards steps in flight or waiting. */
    reset() {
        if (!this.available) return;
        this._invalidateInFlight();
        this._post({ type: 'reset' });
    }

    /**
     * Time `steps` engine steps in the worker. Asynchronous now: the worker
     * runs it after any step in flight, off the main thread.
     * @param {number} [steps]
     * @param {number} [dt]
     * @returns {Promise<{steps: number, elapsedMs: number, stepsPerSec: number}|null>}
     */
    async benchmark(steps = 100, dt = 0.016) {
        if (!this.available) return null;
        const result = await this._call({ type: 'benchmark', steps, dt }).catch(() => null);
        if (result) {
            console.log(`[WasmEngineProxy] Benchmark: ${steps} steps in ${result.elapsedMs.toFixed(2)} ms` +
                ` (${result.stepsPerSec.toFixed(0)} steps/sec, ${this.threadCount} thread(s))`);
        }
        return result;
    }

    /**
     * Set the worker engine's thread count (0 = auto). The field is
     * bit-identical at every count; this trades cores for step latency.
     * @param {number} threads
     * @returns {Promise<number>} the count in effect
     */
    async setThreadCount(threads) {
        if (!this.available) return this.threadCount;
        const result = await this._call({ type: 'threads', threads }).catch(() => null);
        if (typeof result === 'number') this.threadCount = result;
        return this.threadCount;
    }

    /** Stop the worker (and any pthreads it spawned). */
    dispose() {
        this._teardown();
        this._failCalls(new Error('WasmEngineProxy disposed'));
    }

    // ── internals ──────────────────────────────────────────────────────────

    _dispatch() {
        const worker = this._worker;
        if (!worker) return;
        const params = concatImages(this._pending);
        const steps = this._pending.length;
        this._seq = (this._seq + 1) | 0;
        if (this._ctrl) {
            this._busy = true;
            this._inFlightSteps = steps;
            this._pending = [];
            worker.postMessage({ type: 'step', seq: this._seq, epoch: this._epoch, params }, [params]);
            return;
        }
        const buffer = this._free.pop();
        if (!buffer) return; // cannot happen with one step in flight; stay idle rather than throw
        this._busy = true;
        this._inFlightSteps = steps;
        this._pending = [];
        worker.postMessage({ type: 'step', seq: this._seq, epoch: this._epoch, params, buffer }, [params, buffer]);
    }

    /** @param {any} msg */
    _onMessage(msg) {
        if (!msg || typeof msg !== 'object') return;
        if (msg.type === 'stepped') {
            this._busy = false;
            if (msg.buffer instanceof ArrayBuffer) {
                if (!msg.error && msg.epoch === this._epoch) {
                    if (this._front) this._free.push(/** @type {ArrayBuffer} */ (this._front.buffer));
                    this._front = new Float32Array(msg.buffer);
                    this._fresh = true;
                } else {
                    this._free.push(msg.buffer);
                }
            }
            if (msg.error) {
                if (!this._stepErrorLogged) console.warn('[WasmEngineProxy] Step failed in the worker:', msg.error);
                this._stepErrorLogged = true;
            } else {
                this.lastStepMs = (msg.ms ?? 0) / msg.steps;
                this.stepsCompleted += msg.steps;
            }
            if (this._pending.length && this.available) this._dispatch();
            return;
        }
        if (msg.type === 'reply') {
            const call = this._calls.get(msg.id);
            if (!call) return;
            this._calls.delete(msg.id);
            if (msg.error) call.reject(new Error(msg.error));
            else call.resolve(msg.result);
            return;
        }
        if (msg.type === 'error') {
            console.warn('[WasmEngineProxy] Worker error:', msg.message);
        }
    }

    /** Steps in flight or waiting were requested before the field changed: drop them. */
    _invalidateInFlight() {
        this._epoch = (this._epoch + 1) | 0;
        this._pending = [];
        this._fresh = false;
    }

    /**
     * @param {Object} message
     * @param {Transferable[]} [transfer]
     */
    _post(message, transfer = []) {
        this._worker?.postMessage(message, transfer);
    }

    /**
     * @param {Object} message
     * @param {Transferable[]} [transfer]
     * @param {number} [timeoutMs]  0 = none
     * @returns {Promise<any>}
     */
    _call(message, transfer = [], timeoutMs = 0) {
        const id = this._nextCallId++;
        return new Promise((resolve, reject) => {
            /** @type {ReturnType<typeof setTimeout>|null} */
            let timer = null;
            this._calls.set(id, {
                resolve: (value) => { if (timer) clearTimeout(timer); resolve(value); },
                reject: (err) => { if (timer) clearTimeout(timer); reject(err); },
            });
            if (timeoutMs > 0) {
                timer = setTimeout(() => {
                    if (!this._calls.delete(id)) return;
                    reject(new Error(`the WASM engine worker did not answer within ${Math.round(timeoutMs / 1000)} s`));
                }, timeoutMs);
            }
            if (!this._worker) {
                this._calls.get(id)?.reject(new Error('no worker'));
                this._calls.delete(id);
                return;
            }
            this._worker.postMessage({ ...message, id }, transfer);
        });
    }

    /** @param {Error} err */
    _failCalls(err) {
        const calls = [...this._calls.values()];
        this._calls.clear();
        for (const call of calls) call.reject(err);
    }

    _teardown() {
        this.available = false;
        this._busy = false;
        this._pending = [];
        if (this._worker) {
            this._worker.onmessage = null;
            this._worker.onerror = null;
            this._worker.terminate();
            this._worker = null;
        }
        this._free = [];
        this._front = null;
        this._fresh = false;
        this._ctrl = null;
        this._slots = null;
        this._consumedSeq = 0;
    }
}
