// @ts-check
// src/wasm-engine.js
// [Tensor Physics] JavaScript loader and bridge for the C++ BrainTensorEngine.
//
// The engine implements docs/tensor-physics.md; this file is the transport.
// Two things about it used to be wrong and are load-bearing now:
//
//  1. **Parameters travel as a struct, not as a positional argument list.** The
//     old bridge called a 13-float `bte_update(...)`, so `cognitiveLoad`,
//     `stress`, the paint radius, the eraser flag, fiber coupling and the
//     neuromodulator block were all dropped on the floor without a word. The
//     block written below is laid out by COMPUTE_UNIFORM_OFFSETS — the same map
//     brain-renderer/uniforms.js uses for the WebGPU uniform buffer — so the
//     two paths cannot receive different parameters.
//
//  2. **The heap view is re-derived after every call.** With
//     ALLOW_MEMORY_GROWTH=1 a growth detaches the old `HEAPF32.buffer`, and a
//     Float32Array captured at init then reads as an empty (or stale) array
//     for the rest of the session. Views are taken fresh from the module's
//     current heap on each use; see `_heap()`.
//
// Usage: the renderer does not use this class directly any more. It drives a
// WasmEngineProxy (src/wasm-engine-proxy.js), which runs this class inside a
// dedicated module Worker (src/wasm-engine-worker.js) so a 35–98 ms step never
// blocks the render loop. Inside the worker, or in a test, it is used as:
//   const engine = new WasmTensorEngine(DEFAULT_VOXEL_DIM);
//   await engine.init();
//   engine.setFiberAffinities(geometry.getFiberAffinityData());
//   engine.update(time, params);
//   const field = engine.getTensorData();
//
// If the module is unavailable (build not run, unsupported environment) init()
// resolves false, `unavailableReason` says why, and callers stay on the WebGPU
// compute path.
//
//  3. **A pthreads build is refused up front without cross-origin isolation.**
//     SharedArrayBuffer — and so a `-pthread` .wasm — only exists when the page
//     is served with COOP `same-origin` + COEP `require-corp`. vite.config.js
//     sends them for dev/preview; a static production host may not. The build
//     writes `brain_tensor_engine.build.json` (scripts/wasm_flags.sh), and init()
//     reads it *before* importing the glue, because a pthreads module cannot be
//     instantiated just to ask whether it is one. Default builds are
//     single-threaded and load anywhere.

import {
    COMPUTE_UNIFORM_OFFSETS,
    COMPUTE_UNIFORM_BYTE_SIZE,
    COMPUTE_UNIFORM_LAYOUT_HASH,
} from './shaders/uniform-layout.js';
import { DEFAULT_VOXEL_DIM, assertVoxelDim, voxelCountFor } from './voxel-dim.js';
import { REGION_ROW_FLOATS } from './anatomy/region-table.js';

/** Byte offset of a `TensorParams` field inside the params block. */
const cOff = (name) => COMPUTE_UNIFORM_OFFSETS[name] * 4;

/**
 * The app's deployment base, with a trailing slash.
 *
 * The engine is served out of `public/wasm/`, so its URLs have to be built
 * from this. A host-root '/wasm/…' 404s under `base: '/brain-viz/'` exactly the
 * way the ONNX Runtime assets used to (see vite.config.js).
 *
 * @returns {string}
 */
function resolveBaseUrl() {
    let base = '/';
    try {
        // import.meta.env exists under Vite; guard so this module still loads
        // in plain Node (tests) and in non-Vite bundlers.
        const env = /** @type {any} */ (import.meta).env;
        base = (env && env.BASE_URL) || '/';
    } catch {
        base = '/';
    }
    if (!base.endsWith('/')) base += '/';
    return base;
}

/**
 * Glue URLs. The release build emits an ES module (`.mjs`); a `.js` from a
 * build made before EXPORT_ES6 is still accepted, so both are tried in turn.
 * @returns {string[]} candidate URLs, most current first
 */
function resolveModuleUrls() {
    const base = resolveBaseUrl();
    return [`${base}wasm/brain_tensor_engine.mjs`, `${base}wasm/brain_tensor_engine.js`].map(toAbsoluteUrl);
}

/**
 * Make a root-relative URL absolute against the page.
 *
 * Under `npm run dev`, Vite rewrites a root-relative dynamic import to
 * `…?import`, which sends it through the transform pipeline — and that refuses
 * any file in public/ ("should not be imported from source code"), so the
 * engine could never load on the dev server. An absolute http(s) URL is left
 * alone and served as a plain static file, as it is in production.
 *
 * @param {string} url
 * @returns {string}
 */
function toAbsoluteUrl(url) {
    const href = /** @type {any} */ (globalThis).location?.href;
    return href ? new URL(url, href).href : url;
}

/**
 * @typedef {Object} WasmBuildManifest
 * @property {boolean} [simd128]   built with -msimd128 (src/stencil.cpp runs as SIMD)
 * @property {boolean} [pthreads]  built with WASM_PTHREADS=1 — needs crossOriginIsolated
 * @property {boolean} [debug]     the -O0 / assertions build
 */

/**
 * Why a build cannot run on this page, or null if it can.
 *
 * Pure, so tests/test_wasm_engine.js can cover it without a browser.
 *
 * @param {WasmBuildManifest|null} manifest  null: no manifest (an older build,
 *        which predates WASM_PTHREADS and is single-threaded)
 * @param {boolean} crossOriginIsolated  the page's `crossOriginIsolated`
 * @returns {string|null}
 */
export function wasmBuildRefusal(manifest, crossOriginIsolated) {
    if (manifest?.pthreads && !crossOriginIsolated) {
        return 'this WASM build uses pthreads, which need SharedArrayBuffer, but the page is not ' +
            'cross-origin isolated — the host must send "Cross-Origin-Opener-Policy: same-origin" and ' +
            '"Cross-Origin-Embedder-Policy: require-corp" (see docs/wasm-engine.md), or rebuild without WASM_PTHREADS=1.';
    }
    return null;
}

/**
 * Fetch the build manifest written next to the glue. Missing or unparsable
 * (a pre-manifest build, or a dev server answering a 404 with index.html)
 * reads as null.
 * @returns {Promise<WasmBuildManifest|null>}
 */
async function fetchBuildManifest() {
    if (typeof fetch !== 'function') return null;
    try {
        const res = await fetch(`${resolveBaseUrl()}wasm/brain_tensor_engine.build.json`);
        if (!res.ok) return null;
        const manifest = await res.json();
        return manifest && typeof manifest === 'object' ? manifest : null;
    } catch {
        return null;
    }
}

/**
 * Import the first candidate URL that resolves to a module factory.
 * @param {string[]} urls
 * @returns {Promise<{factory: Function, url: string}>}
 */
async function importModuleFactory(urls) {
    // Every candidate's failure is kept: the first (.mjs) is usually the one
    // that matters, and reporting only the last (.js fallback, typically a
    // plain 404) hid real errors in the current build.
    /** @type {string[]} */
    const failures = [];
    for (const url of urls) {
        try {
            const factory = (await import(/* @vite-ignore */ url)).default;
            if (typeof factory === 'function') return { factory, url };
            failures.push(`${url}: no default export factory`);
        } catch (err) {
            failures.push(`${url}: ${/** @type {Error} */ (err)?.message ?? 'unknown error'}`);
        }
    }
    throw new Error(
        `no loadable WASM glue — did you run npm run build:wasm? (${failures.join('; ')})`
    );
}

/**
 * What one step applies (StimulusQueue.takeStep(), src/stimulus-queue.js). It
 * travels separately from the slider params because it is renderer state.
 * @typedef {Partial<import('./stimulus-queue.js').StepStimuli>} TensorStimulus
 */

/**
 * Write a full `TensorParams` image — the byte layout of COMPUTE_UNIFORM_LAYOUT,
 * the same image the WebGPU compute shader receives — into `view`.
 *
 * Pure, so the main-thread proxy (src/wasm-engine-proxy.js) and the in-worker
 * engine build the parameters in one place. A parameter the renderer sets but
 * this function does not name is a bug in *this* list — the spec's §6.14 is
 * the place that records a field as deliberately unread.
 *
 * @param {DataView} view  COMPUTE_UNIFORM_BYTE_SIZE bytes; zeroed first
 * @param {number} voxelDim
 * @param {number} time
 * @param {Object<string, any>} params  the renderer's params object
 * @param {TensorStimulus | null} [stimulus]
 */
export function writeTensorParams(view, voxelDim, time, params, stimulus = null) {
    /** @param {string} name @param {number} value */
    const f = (name, value) => view.setFloat32(cOff(name), Number.isFinite(value) ? value : 0, true);

    // Zero first: an unwritten field must read as 0, not as whatever the
    // previous frame or another allocation left there.
    new Uint8Array(view.buffer, view.byteOffset, COMPUTE_UNIFORM_BYTE_SIZE).fill(0);

    view.setFloat32(cOff('time'), time, true);
    view.setUint32(cOff('voxelDim'), voxelDim, true);
    f('frequency', params.frequency ?? 2.0);
    f('amplitude', params.amplitude ?? 0.5);
    f('spikeThreshold', params.spikeThreshold ?? 0.6);
    f('smoothing', params.smoothing ?? 0.9);
    f('style', params.style ?? 0.0);

    const pos = stimulus?.pos ?? [0, 0, 0];
    view.setFloat32(cOff('stimulusPos') + 0, pos[0] ?? 0, true);
    view.setFloat32(cOff('stimulusPos') + 4, pos[1] ?? 0, true);
    view.setFloat32(cOff('stimulusPos') + 8, pos[2] ?? 0, true);
    f('stimulusActive', stimulus?.active ?? 0.0);
    f('stimulusRadius', stimulus?.radius ?? 0.0);
    f('stimulusErase', stimulus?.erase ? 1.0 : 0.0);
    // [Stimulus Queue] §6.9 the step's other stimuli, already packed.
    const extra = stimulus?.extra;
    if (extra?.length) {
        view.setUint32(cOff('stimulusExtraCount'), extra.length / 8, true);
        extra.forEach((value, i) => view.setFloat32(cOff('stimulusExtra') + i * 4, value, true));
    }

    f('hypoxiaStress', params.hypoxiaStress ?? 0.0);
    f('metabolicRate', params.metabolicRate ?? 1.0);
    f('mitochondrialFunction', params.mitochondrialFunction ?? 1.0);
    f('fluidActive', params.fluidActive ?? 0.0);
    f('electricalActive', stimulus?.electricalActive ?? 0.0);
    f('mercuryActive', stimulus?.mercuryActive ?? 0.0);
    f('cognitiveLoad', params.cognitiveLoad ?? 0.0);
    f('stress', params.stress ?? 0.0);
    f('heavyMetal', params.heavyMetal ?? 0.0);

    // [SynaptiX] The coupling is visual-only: partner data never feeds back into
    // the field, on any path.
    f('aiInfluence', 0.0);
    f('resonanceThreshold', params.resonanceThreshold ?? 0.2);
    f('synaptiXActive', 0.0);
    f('fiberCoupling', params.fiberCoupling ?? 0.5);

    // §3.4 neuromodulation — read by the engine since the spec gave it a meaning.
    f('decayRate', params.decayRate ?? 0.96);
    f('diffusionRate', params.diffusionRate ?? 0.1);
    f('pulseSaturation', params.pulseSaturation ?? 1.0);
    f('trailLength', params.trailLength ?? 1.0);
    view.setFloat32(cOff('retentionBias') + 0, params.retentionBiasX ?? 0.5, true);
    view.setFloat32(cOff('retentionBias') + 4, params.retentionBiasY ?? 0.0, true);
    view.setFloat32(cOff('retentionBias') + 8, params.retentionBiasZ ?? 0.2, true);
    view.setFloat32(cOff('retentionBias') + 12, params.retentionBiasW ?? 0.2, true);

    view.setFloat32(cOff('lesionCenter') + 0, params.lesionCenterX ?? 0, true);
    view.setFloat32(cOff('lesionCenter') + 4, params.lesionCenterY ?? 0, true);
    view.setFloat32(cOff('lesionCenter') + 8, params.lesionCenterZ ?? 0, true);
    f('lesionActive', params.lesionActive ?? 0.0);
    f('lesionRadius', params.lesionRadius ?? 0.0);
    f('decimation', params.decimation ?? 0.0);
}

export class WasmTensorEngine {
    constructor(voxelDim = DEFAULT_VOXEL_DIM) {
        assertVoxelDim(voxelDim, 'WasmTensorEngine');
        this.voxelDim = voxelDim;
        this.voxelCount = voxelCountFor(voxelDim);
        this.available = false;
        this._module = null;
        this._handle = null;
        this._outPtr = null;      // tensor read-back buffer in the WASM heap
        this._paramsPtr = null;   // BrainTensorParams block in the WASM heap
        this._scratchPtr = null;  // staging buffer for affinity / AI uploads
        this._scratchBytes = 0;
        this._benchmarkResults = null;
        /** @type {string|null} why init() last resolved false; null once available */
        this.unavailableReason = null;
        /** @type {{simd128: boolean, pthreads: boolean}|null} from bte_build_features() */
        this.buildFeatures = null;
        /** Threads bte_update() steps with (1 on a build without pthreads). */
        this.threadCount = 1;

        this._bte = {};
    }

    /**
     * Load and initialise the WASM module.
     * Safe to call repeatedly; later calls are no-ops.
     * @returns {Promise<boolean>} true if WASM is now available.
     */
    async init() {
        if (this.available) return true;

        try {
            const refusal = wasmBuildRefusal(await fetchBuildManifest(),
                globalThis.crossOriginIsolated === true);
            if (refusal) throw new Error(refusal);

            const { factory, url } = await importModuleFactory(resolveModuleUrls());
            this._module = await factory();
            const cwrap = this._module.cwrap;

            this._bte = {
                create: cwrap('bte_create', 'number', ['number']),
                destroy: cwrap('bte_destroy', null, ['number']),
                paramsByteSize: cwrap('bte_params_byte_size', 'number', []),
                // Absent from builds that predate the layout fingerprint;
                // checked below before it is called.
                paramsLayoutHash: typeof this._module._bte_params_layout_hash === 'function'
                    ? cwrap('bte_params_layout_hash', 'number', [])
                    : null,
                setParams: cwrap('bte_set_params', null, ['number', 'number']),
                setFiberAffinities: cwrap('bte_set_fiber_affinities', null, ['number', 'number', 'number']),
                setAiTensor: cwrap('bte_set_ai_tensor', null, ['number', 'number', 'number']),
                setRegionAtlas: cwrap('bte_set_region_atlas', 'number', ['number', 'number', 'number', 'number', 'number']),
                update: cwrap('bte_update', null, ['number']),
                injectStimulus: cwrap('bte_inject_stimulus', null,
                    ['number', 'number', 'number', 'number', 'number', 'number', 'number', 'number']),
                getTensorData: cwrap('bte_get_tensor_data', null, ['number', 'number', 'number']),
                setTensorData: cwrap('bte_set_tensor_data', null, ['number', 'number', 'number']),
                reset: cwrap('bte_reset', null, ['number']),
                benchmark: cwrap('bte_benchmark', 'number', ['number', 'number', 'number']),
                // Absent from builds that predate Phase D; such a build is serial.
                setThreadCount: typeof this._module._bte_set_thread_count === 'function'
                    ? cwrap('bte_set_thread_count', 'number', ['number', 'number'])
                    : null,
                getThreadCount: typeof this._module._bte_get_thread_count === 'function'
                    ? cwrap('bte_get_thread_count', 'number', ['number'])
                    : null,
            };

            // ABI guard: a .wasm built before a layout change would read every
            // parameter at a shifted offset and silently simulate something
            // else. Refuse instead, and fall back to the WebGPU compute path.
            const wasmParamsSize = this._bte.paramsByteSize();
            if (wasmParamsSize !== COMPUTE_UNIFORM_BYTE_SIZE) {
                throw new Error(
                    `BrainTensorParams is ${wasmParamsSize} bytes in the .wasm but ` +
                    `${COMPUTE_UNIFORM_BYTE_SIZE} in COMPUTE_UNIFORM_LAYOUT — rebuild with ` +
                    `npm run build:wasm (the header is generated by scripts/gen_wasm_params.mjs).`
                );
            }
            // The size alone misses a field removed ahead of a vec4 (its
            // alignment padding absorbs the change), so check the fingerprint
            // too. A .wasm with no fingerprint predates it — refuse that too.
            const wasmLayoutHash = this._bte.paramsLayoutHash ? (this._bte.paramsLayoutHash() >>> 0) : null;
            if (wasmLayoutHash !== COMPUTE_UNIFORM_LAYOUT_HASH) {
                throw new Error(
                    `BrainTensorParams layout ${wasmLayoutHash === null ? '(no fingerprint)' : '0x' + wasmLayoutHash.toString(16)} ` +
                    `in the .wasm does not match COMPUTE_UNIFORM_LAYOUT (0x${COMPUTE_UNIFORM_LAYOUT_HASH.toString(16)}) — ` +
                    `rebuild with npm run build:wasm.`
                );
            }

            // [Anatomy] §3.1 A .wasm without bte_set_region_atlas predates the
            // region atlas: it would step the lobes its own code hard-wired,
            // whatever atlas the renderer shows. Refuse it like a stale layout.
            if (typeof this._module._bte_set_region_atlas !== 'function') {
                throw new Error('The .wasm predates the region atlas (no bte_set_region_atlas) — rebuild with npm run build:wasm.');
            }

            this._handle = this._bte.create(this.voxelDim);
            if (!this._handle) throw new Error('bte_create returned null');

            this._outPtr = this._module._malloc(this.voxelCount * 4);
            this._paramsPtr = this._module._malloc(COMPUTE_UNIFORM_BYTE_SIZE);
            if (!this._outPtr || !this._paramsPtr) throw new Error('malloc failed for the engine buffers');

            // Absent from builds that predate it; introspection only.
            if (typeof this._module._bte_build_features === 'function') {
                const bits = this._module._bte_build_features() >>> 0;
                this.buildFeatures = { simd128: (bits & 0x1) !== 0, pthreads: (bits & 0x2) !== 0 };
            }

            this.threadCount = this._bte.getThreadCount ? (this._bte.getThreadCount(this._handle) >>> 0) : 1;

            this.available = true;
            this.unavailableReason = null;
            console.log('[WasmTensorEngine] Initialised — voxelDim:', this.voxelDim, 'from', url,
                this.buildFeatures ?? '(pre-feature-flag build)', 'threads:', this.threadCount);
            return true;
        } catch (err) {
            this.unavailableReason = /** @type {Error} */ (err).message;
            console.warn('[WasmTensorEngine] Unavailable — falling back to WebGPU compute:', this.unavailableReason);
            this.available = false;
            return false;
        }
    }

    /**
     * The module's *current* heaps.
     *
     * Never cache these across a call into WASM: any allocation can trigger
     * memory growth, which allocates a new WebAssembly.Memory buffer and
     * detaches every view onto the old one. A detached Float32Array reads as
     * length 0, so a cached view turns into a silent upload of nothing.
     *
     * @returns {{f32: Float32Array, view: DataView}}
     */
    _heap() {
        const buffer = this._module.HEAPF32.buffer;
        return { f32: new Float32Array(buffer), view: new DataView(buffer) };
    }

    /** Grow (or allocate) the staging buffer used for bulk uploads. */
    _scratch(bytes) {
        if (this._scratchBytes >= bytes) return this._scratchPtr;
        if (this._scratchPtr) this._module._free(this._scratchPtr);
        this._scratchPtr = this._module._malloc(bytes);
        this._scratchBytes = this._scratchPtr ? bytes : 0;
        return this._scratchPtr;
    }

    /**
     * Write a full `TensorParams` block into the engine.
     *
     * Field names and offsets come from the shared layout, so this is the same
     * byte image the WebGPU compute shader receives (see writeTensorParams).
     *
     * @param {number} time
     * @param {Object<string, any>} params  the renderer's params object
     * @param {TensorStimulus | null} [stimulus]
     */
    setParams(time, params, stimulus = null) {
        if (!this.available) return;
        writeTensorParams(new DataView(this._module.HEAPF32.buffer, this._paramsPtr, COMPUTE_UNIFORM_BYTE_SIZE),
            this.voxelDim, time, params, stimulus);
        this._bte.setParams(this._handle, this._paramsPtr);
    }

    /**
     * Load a `TensorParams` byte image built by writeTensorParams() — the
     * worker path, where the image is built on the main thread at update()
     * time and posted across.
     * @param {Uint8Array} image  COMPUTE_UNIFORM_BYTE_SIZE bytes
     */
    setParamsImage(image) {
        if (!this.available) return;
        if (image.byteLength !== COMPUTE_UNIFORM_BYTE_SIZE) {
            throw new Error(`TensorParams image is ${image.byteLength} bytes, expected ${COMPUTE_UNIFORM_BYTE_SIZE}`);
        }
        new Uint8Array(this._module.HEAPF32.buffer, this._paramsPtr, COMPUTE_UNIFORM_BYTE_SIZE).set(image);
        // voxelDim is the engine's, whatever the image says (bte_set_params enforces it too).
        this._bte.setParams(this._handle, this._paramsPtr);
    }

    /** Advance one step with the parameters already set. */
    step() {
        if (!this.available) return;
        this._bte.update(this._handle);
    }

    /**
     * Copy the current field into `out` (at least voxelCount floats) — the
     * worker's handoff, which must not hand out a view of the WASM heap.
     * @param {Float32Array} out
     */
    copyTensorInto(out) {
        if (!this.available) return;
        this._bte.getTensorData(this._handle, this._outPtr, this.voxelCount);
        out.set(new Float32Array(this._module.HEAPF32.buffer, this._outPtr, this.voxelCount));
    }

    /**
     * Threads bte_update() steps with: 0 = auto (min(hardwareConcurrency − 1,
     * 4)), else clamped to [1, 4]; always 1 on a build without pthreads.
     * The field is bit-identical at every count (wasm/src/thread_pool.h).
     * @param {number} threads
     * @returns {number} the count in effect
     */
    setThreadCount(threads) {
        if (!this.available || !this._bte.setThreadCount) return this.threadCount;
        this.threadCount = this._bte.setThreadCount(this._handle, Math.max(0, threads | 0)) >>> 0;
        return this.threadCount;
    }

    /**
     * Advance the simulation by one step.
     * @param {number} time
     * @param {Object<string, any>} params
     * @param {TensorStimulus | null} [stimulus] the renderer's stimulus block
     */
    update(time, params, stimulus = null) {
        if (!this.available) return;
        this.setParams(time, params, stimulus);
        this.step();
    }

    /**
     * Upload per-voxel fiber tract affinities (voxelCount × 3 × vec4).
     * Without these the engine diffuses isotropically, which is a different
     * simulation — the WebGPU path always has them.
     * @param {Float32Array|null} data
     */
    setFiberAffinities(data) {
        if (!this.available) return false;
        if (!data) { this._bte.setFiberAffinities(this._handle, 0, 0); return true; }
        const expected = this.voxelCount * 12;
        if (data.length !== expected) {
            console.warn(`[WasmTensorEngine] Fiber affinity buffer is ${data.length} floats, expected ${expected} — ignoring.`);
            return false;
        }
        const ptr = this._scratch(expected * 4);
        if (!ptr) return false;
        this._heap().f32.set(data, ptr / 4);
        this._bte.setFiberAffinities(this._handle, ptr, expected);
        return true;
    }

    /**
     * [Anatomy] §3.1 Upload the region atlas — voxelCount labels and the packed
     * table (regionAtlasPayload() in src/anatomy/region-atlas.js) — or null for
     * the all-Default table. The engine validates the whole upload and keeps its
     * previous atlas on a refusal.
     * @param {{labels: Uint8Array, table: Float32Array}|null} atlas
     * @returns {boolean} whether the engine accepted it
     */
    setRegionAtlas(atlas) {
        if (!this.available) return false;
        if (!atlas) return (this._bte.setRegionAtlas(this._handle, 0, 0, 0, 0) >>> 0) === 1;
        const { labels, table } = atlas;
        if (labels.length !== this.voxelCount || table.length === 0 || table.length % REGION_ROW_FLOATS !== 0) {
            console.warn(`[WasmTensorEngine] Region atlas is ${labels.length} labels / ${table.length} table floats for a ${this.voxelCount}-voxel field — ignoring.`);
            return false;
        }
        const tableBytes = table.length * 4;
        const ptr = this._scratch(tableBytes + labels.length);
        if (!ptr) return false;
        // Views taken after _scratch(): its malloc may have grown the heap.
        const buffer = this._module.HEAPF32.buffer;
        new Float32Array(buffer, ptr, table.length).set(table);
        new Uint8Array(buffer, ptr + tableBytes, labels.length).set(labels);
        const ok = (this._bte.setRegionAtlas(this._handle, ptr + tableBytes, labels.length, ptr, table.length / REGION_ROW_FLOATS) >>> 0) === 1;
        if (!ok) console.warn('[WasmTensorEngine] bte_set_region_atlas refused the atlas (a row out of bounds or a label past the table) — keeping the previous one.');
        return ok;
    }

    /**
     * Upload the SynaptiX AI tensor (voxelCount floats), or null to clear it.
     * @param {Float32Array|null} data
     */
    setAiTensor(data) {
        if (!this.available) return false;
        if (!data) { this._bte.setAiTensor(this._handle, 0, 0); return true; }
        const ptr = this._scratch(this.voxelCount * 4);
        if (!ptr) return false;
        this._heap().f32.set(data.subarray(0, this.voxelCount), ptr / 4);
        this._bte.setAiTensor(this._handle, ptr, this.voxelCount);
        return true;
    }

    /**
     * Inject a Gaussian stimulus pulse. Radius and eraser mode are forwarded —
     * the old 5-argument C entry point could not express them, so WASM mode
     * silently painted with a fixed brush.
     */
    injectStimulus(x, y, z, intensity, { radius = 0.0, erase = false, mitochondrialFunction = 1.0 } = {}) {
        if (!this.available) return;
        this._bte.injectStimulus(this._handle, x, y, z, intensity, radius, erase ? 1.0 : 0.0, mitochondrialFunction);
    }

    /**
     * Current tensor data as a Float32Array.
     *
     * The returned array is a *copy-free view* onto the WASM heap and is only
     * valid until the next call into the module, so it is taken fresh here
     * rather than cached across frames (see `_heap()`).
     * @returns {Float32Array|null}
     */
    getTensorData() {
        if (!this.available) return null;
        this._bte.getTensorData(this._handle, this._outPtr, this.voxelCount);
        return new Float32Array(this._module.HEAPF32.buffer, this._outPtr, this.voxelCount);
    }

    /** Overwrite the engine's field (used when another source seeds the tensor). */
    setTensorData(data) {
        if (!this.available || !data) return false;
        const ptr = this._scratch(this.voxelCount * 4);
        if (!ptr) return false;
        this._heap().f32.set(data.subarray(0, this.voxelCount), ptr / 4);
        this._bte.setTensorData(this._handle, ptr, this.voxelCount);
        return true;
    }

    /** Zero all tensor activity (mirrors renderer.resetActivity()). */
    reset() {
        if (!this.available) return;
        this._bte.reset(this._handle);
    }

    /**
     * Run a micro-benchmark.
     * @param {number} steps
     * @param {number} dt
     * @returns {{steps: number, elapsedMs: number, stepsPerSec: number}|null}
     */
    benchmark(steps = 100, dt = 0.016) {
        if (!this.available) return null;
        const elapsedMs = this._bte.benchmark(this._handle, steps, dt);
        const stepsPerSec = (steps / elapsedMs) * 1000;
        this._benchmarkResults = { steps, elapsedMs, stepsPerSec };
        console.log(
            `[WasmTensorEngine] Benchmark: ${steps} steps in ${elapsedMs.toFixed(2)} ms` +
            ` (${stepsPerSec.toFixed(0)} steps/sec)`
        );
        return this._benchmarkResults;
    }

    /** Free WASM heap resources. Call when tearing down the renderer. */
    dispose() {
        if (!this.available) return;
        if (this._scratchPtr) this._module._free(this._scratchPtr);
        if (this._paramsPtr) this._module._free(this._paramsPtr);
        if (this._outPtr) this._module._free(this._outPtr);
        if (this._handle) this._bte.destroy(this._handle);
        this._handle = null;
        this._outPtr = null;
        this._paramsPtr = null;
        this._scratchPtr = null;
        this._scratchBytes = 0;
        this.available = false;
    }
}
