// @ts-check
// src/renderer-capabilities.js
// [Capabilities] What *this device* can do, described once and shared by both
// backends.
//
// App code used to branch on `backendType` strings, which say which renderer
// is running but nothing about the hardware under it: a WebGPU adapter with a
// small `maxStorageBufferBindingSize` reported "webgpu" and then failed at
// `setVoxelDim(64)` with a validation error far from the cause. This module
// turns device limits into answers to the questions the UI asks — which field
// resolutions can run, can the clipmap run, are there GPU timestamps, can the
// canvas show HDR — and freezes them on `renderer.capabilities`
// (BrainRendererFacade, src/renderer-contract.js).
//
// Everything here is pure: no `navigator`, no GPU objects. The WebGPU limit
// negotiation that feeds it lives in src/brain-renderer/gpu-context.js;
// tests/test_gpu_capabilities.js drives both with fake adapter limits.

import { SUPPORTED_VOXEL_DIMS, fiberAffinityByteLengthFor, voxelCountFor } from './voxel-dim.js';
import { AFFINITY_SLOTS, BRICK_DIM } from './clipmap/brick-layout.js';

/** Invocations per workgroup of the coarse-field compute pass (volumetric-compute.js). */
export const FIELD_WORKGROUP_SIZE = 64;

/**
 * Device limits a `dim`³ field needs. The fiber-direction buffer (3 × vec4<f32>
 * per voxel) is the largest storage binding, and the compute pass dispatches
 * one workgroup of 64 per 64 voxels along x.
 * @param {number} dim
 * @returns {Record<string, number>}
 */
export function voxelDimLimitRequirements(dim) {
    const bytes = fiberAffinityByteLengthFor(dim);
    return {
        maxStorageBufferBindingSize: bytes,
        maxBufferSize: bytes,
        maxComputeWorkgroupsPerDimension: Math.ceil(voxelCountFor(dim) / FIELD_WORKGROUP_SIZE),
    };
}

/**
 * Device limits the clipmap fine brick needs (src/brain-renderer/clipmap.js):
 * the affinity atlas stacks one brick-deep slab per tract slot along z, the
 * correct pass writes two storage textures and samples three.
 * @param {number} [brickDim]
 * @returns {Record<string, number>}
 */
export function clipmapLimitRequirements(brickDim = BRICK_DIM) {
    return {
        maxTextureDimension3D: brickDim * AFFINITY_SLOTS,
        maxStorageTexturesPerShaderStage: 2,
        maxSampledTexturesPerShaderStage: 3,
    };
}

/**
 * @typedef {Object} LimitShortfall
 * @property {string} key - The GPUSupportedLimits name.
 * @property {number} wanted - What the renderer asked for (or needs).
 * @property {number} supported - What the adapter/device offers.
 */

/**
 * Requirements in `required` that `limits` does not meet. A limit `limits`
 * does not report at all counts as unmet: it cannot be shown to hold.
 * @param {Record<string, number>|GPUSupportedLimits} limits
 * @param {Record<string, number>} required
 * @returns {LimitShortfall[]}
 */
export function unmetLimits(limits, required) {
    /** @type {LimitShortfall[]} */
    const unmet = [];
    for (const [key, wanted] of Object.entries(required)) {
        const supported = /** @type {Record<string, unknown>} */ (/** @type {unknown} */ (limits))[key];
        if (typeof supported !== 'number' || supported < wanted) {
            unmet.push({ key, wanted, supported: typeof supported === 'number' ? supported : NaN });
        }
    }
    return unmet;
}

/**
 * One line per shortfall, e.g. "maxStorageBufferBindingSize 12582912 > 8388608".
 * @param {LimitShortfall[]} shortfalls
 */
export function describeShortfalls(shortfalls) {
    return shortfalls.map((s) => `${s.key} needs ${s.wanted}, device allows ${Number.isNaN(s.supported) ? 'unknown' : s.supported}`).join('; ');
}

/**
 * Members of SUPPORTED_VOXEL_DIMS whose requirements `limits` meets.
 * @param {Record<string, number>|GPUSupportedLimits} limits
 * @returns {number[]}
 */
export function supportedVoxelDimsFor(limits) {
    return SUPPORTED_VOXEL_DIMS.filter((dim) => unmetLimits(limits, voxelDimLimitRequirements(dim)).length === 0);
}

/**
 * @typedef {Object} AdapterSummary
 * @property {string} vendor
 * @property {string} architecture
 * @property {string} device
 * @property {string} description
 */

/**
 * @typedef {Object} RendererCapabilities
 * @property {boolean} initialized - False until `initialize()` has negotiated a context; every flag below is conservative until then.
 * @property {'webgpu'|'webgl'|'none'} backend
 * @property {'pending'|'full'|'reduced'|'debug'} tier - `full`: every requested limit granted. `reduced`: WebGPU with shortfalls (see `shortfalls`, `supportedVoxelDims`). `debug`: the WebGL2 fallback.
 * @property {readonly number[]} supportedVoxelDims - The `SUPPORTED_VOXEL_DIMS` this device can run; the Field Resolution selector disables the rest.
 * @property {number} maxVoxelDim - Largest of `supportedVoxelDims` (0 before init).
 * @property {boolean} clipmapSupported - The fine brick + cortical patch can run (WebGPU, and the limits hold it).
 * @property {string} clipmapReason - Why not, when `clipmapSupported` is false.
 * @property {boolean} corticalPatchSupported - The recursive-zoom cortical patch can be shown: the clipmap runs, and no loaded cortex replaces the surface it extends.
 * @property {string} corticalPatchReason - Why not, when `corticalPatchSupported` is false.
 * @property {number} maxCortexTriangles - The densest loaded cortex this backend draws at full frame rate; the importer simplifies to it (docs/anatomy.md).
 * @property {boolean} timestampQuery - Per-pass GPU timing (`getFrameTimings()` GPU spans) is available.
 * @property {boolean} hdrOutput - The canvas can be configured for extended-range (HDR) output: the API supports `toneMapping` and the display matched `(dynamic-range: high)` at init.
 * @property {boolean} asyncPipelines - Pipelines compile off the main thread (`create*PipelineAsync`).
 * @property {boolean} contextLossRecovery - The backend rebuilds itself after a context/device loss.
 * @property {readonly string[]} features - Device features enabled (WebGPU) or extensions used (WebGL2).
 * @property {Readonly<Record<string, number>>} limits - The active device/context limits.
 * @property {readonly LimitShortfall[]} shortfalls - Requested limits the adapter could not grant.
 * @property {Readonly<AdapterSummary>|null} adapter - GPU vendor/architecture for bug reports.
 * @property {readonly string[]} notes - Human-readable caveats for the diagnostics panel.
 */

/**
 * Deep-freeze plain data (objects and arrays) in place and return it.
 * @template T
 * @param {T} value
 * @returns {T}
 */
function deepFreeze(value) {
    if (value && typeof value === 'object' && !Object.isFrozen(value)) {
        Object.freeze(value);
        for (const child of Object.values(value)) deepFreeze(child);
    }
    return value;
}

/**
 * A frozen capabilities object: `fields` over conservative defaults.
 * @param {Partial<RendererCapabilities>} fields
 * @returns {Readonly<RendererCapabilities>}
 */
export function createCapabilities(fields) {
    /** @type {RendererCapabilities} */
    const caps = {
        initialized: false,
        backend: 'none',
        tier: 'pending',
        supportedVoxelDims: [],
        maxVoxelDim: 0,
        clipmapSupported: false,
        clipmapReason: 'renderer not initialised',
        corticalPatchSupported: false,
        corticalPatchReason: 'renderer not initialised',
        maxCortexTriangles: 0,
        timestampQuery: false,
        hdrOutput: false,
        asyncPipelines: false,
        contextLossRecovery: false,
        features: [],
        limits: {},
        shortfalls: [],
        adapter: null,
        notes: [],
        ...fields,
    };
    caps.supportedVoxelDims = [...caps.supportedVoxelDims].sort((a, b) => a - b);
    caps.maxVoxelDim = caps.supportedVoxelDims.length ? caps.supportedVoxelDims[caps.supportedVoxelDims.length - 1] : 0;
    return deepFreeze(caps);
}

/**
 * What a renderer reports before `initialize()` — nothing is known yet.
 * @param {'webgpu'|'webgl'} backend
 */
export function pendingCapabilities(backend) {
    return createCapabilities({ backend });
}

/** The WebGL2 fallback recolours every vertex on the CPU, every frame. */
const MAX_CORTEX_TRIANGLES = Object.freeze({ webgpu: 300_000, webgl: 40_000 });

/** Why a loaded cortex turns the cortical patch off. */
const PATCH_NEEDS_PROCEDURAL_SURFACE = 'The cortical patch adds detail to the procedural surface; a loaded cortex is drawn as it is.';

/**
 * The same device with a cortex loaded: the cortical patch is generated from the
 * procedural surface's function, so it has nothing to extend.
 * @param {Readonly<RendererCapabilities>} caps
 */
export function capabilitiesWithCortex(caps) {
    return createCapabilities({
        ...caps,
        corticalPatchSupported: false,
        corticalPatchReason: caps.corticalPatchSupported ? PATCH_NEEDS_PROCEDURAL_SURFACE : caps.corticalPatchReason,
    });
}

/**
 * WebGPU capabilities from the device's granted limits.
 * @param {{
 *   limits: Record<string, number>,
 *   shortfalls?: LimitShortfall[],
 *   features?: Iterable<string>,
 *   adapter?: AdapterSummary|null,
 *   hdrOutput?: boolean,
 * }} input
 * @returns {Readonly<RendererCapabilities>}
 */
export function webgpuCapabilities({ limits, shortfalls = [], features = [], adapter = null, hdrOutput = false }) {
    const supportedVoxelDims = supportedVoxelDimsFor(limits);
    const clipmapUnmet = unmetLimits(limits, clipmapLimitRequirements());
    const clipmapReason = clipmapUnmet.length ? `device limits: ${describeShortfalls(clipmapUnmet)}` : '';
    const featureList = [...features].sort();
    /** @type {string[]} */
    const notes = [];
    for (const dim of SUPPORTED_VOXEL_DIMS) {
        if (supportedVoxelDims.includes(dim)) continue;
        notes.push(`${dim}³ field unavailable: ${describeShortfalls(unmetLimits(limits, voxelDimLimitRequirements(dim)))}`);
    }
    if (clipmapUnmet.length) notes.push(`Clipmap unavailable: ${describeShortfalls(clipmapUnmet)}`);
    if (!featureList.includes('timestamp-query')) notes.push('No timestamp-query: GPU pass timing falls back to the frame interval.');
    return createCapabilities({
        initialized: true,
        backend: 'webgpu',
        tier: shortfalls.length ? 'reduced' : 'full',
        supportedVoxelDims,
        clipmapSupported: clipmapUnmet.length === 0,
        clipmapReason,
        corticalPatchSupported: clipmapUnmet.length === 0,
        corticalPatchReason: clipmapReason,
        maxCortexTriangles: MAX_CORTEX_TRIANGLES.webgpu,
        timestampQuery: featureList.includes('timestamp-query'),
        hdrOutput,
        asyncPipelines: true,
        contextLossRecovery: true,
        features: featureList,
        limits: { ...limits },
        shortfalls: shortfalls.map((s) => ({ ...s })),
        adapter: adapter ? { ...adapter } : null,
        notes,
    });
}

/**
 * WebGL2 fallback capabilities. The field steps on the CPU there, so every
 * supported dim *runs* (at dim³ cost); the clipmap, GPU timestamps and HDR
 * output are WebGPU-only (docs/webgl-fallback.md, capability matrix).
 * @param {{
 *   limits?: Record<string, number>,
 *   extensions?: Iterable<string>,
 *   adapter?: AdapterSummary|null,
 *   desynchronized?: boolean,
 * }} input
 * @returns {Readonly<RendererCapabilities>}
 */
export function webglCapabilities({ limits = {}, extensions = [], adapter = null, desynchronized = false }) {
    const notes = [
        'WebGL2 debug renderer: the field is stepped on the CPU, so 48³ and 64³ cost ~3.4× and 8× the per-frame work of 32³.',
        'Clipmap, GPU pass timing and HDR output are WebGPU-only.',
    ];
    if (desynchronized) notes.push('Desynchronized (low-latency) context: frames bypass the compositor and may tear.');
    return createCapabilities({
        initialized: true,
        backend: 'webgl',
        tier: 'debug',
        supportedVoxelDims: [...SUPPORTED_VOXEL_DIMS],
        clipmapSupported: false,
        clipmapReason: 'WebGPU only — the WebGL2 fallback has no fine brick',
        corticalPatchSupported: false,
        corticalPatchReason: 'WebGPU only — the WebGL2 fallback has no cortical patch',
        maxCortexTriangles: MAX_CORTEX_TRIANGLES.webgl,
        timestampQuery: false,
        hdrOutput: false,
        asyncPipelines: false,
        contextLossRecovery: true,
        features: [...extensions].sort(),
        limits: { ...limits },
        shortfalls: [],
        adapter: adapter ? { ...adapter } : null,
        notes,
    });
}

/**
 * Snapshot of a GPUSupportedLimits (whose values are prototype getters, so
 * `{...limits}` and Object.entries() see nothing) or a plain record.
 * @param {GPUSupportedLimits|Record<string, number>} limits
 * @returns {Record<string, number>}
 */
export function snapshotLimits(limits) {
    /** @type {Record<string, number>} */
    const out = {};
    const source = /** @type {Record<string, unknown>} */ (/** @type {unknown} */ (limits));
    for (const key in source) {
        const value = source[key];
        if (typeof value === 'number') out[key] = value;
    }
    return out;
}

/**
 * GPUAdapterInfo (or anything shaped like it) as plain strings. Browsers may
 * blank any field for privacy; an empty string means "not disclosed".
 * @param {Partial<AdapterSummary>|null|undefined} info
 * @returns {AdapterSummary|null}
 */
export function summarizeAdapterInfo(info) {
    if (!info) return null;
    return {
        vendor: String(info.vendor ?? ''),
        architecture: String(info.architecture ?? ''),
        device: String(info.device ?? ''),
        description: String(info.description ?? ''),
    };
}

/**
 * Plain-text diagnostics report for bug reports ("copy diagnostics").
 * @param {Readonly<RendererCapabilities>} caps
 * @param {{ timings?: Record<string, unknown>|null, pipelines?: Record<string, unknown>|null, shaderMessages?: string[], userAgent?: string }} [extra]
 */
export function formatDiagnosticsReport(caps, extra = {}) {
    const lines = [];
    const a = caps.adapter;
    lines.push(`Neuro-Weaver GPU diagnostics`);
    lines.push(`backend: ${caps.backend} (tier: ${caps.tier})`);
    if (extra.userAgent) lines.push(`userAgent: ${extra.userAgent}`);
    lines.push(`adapter: ${a ? [a.vendor, a.architecture, a.device, a.description].filter(Boolean).join(' / ') || '(not disclosed)' : '(unknown)'}`);
    lines.push(`field resolutions: ${caps.supportedVoxelDims.map((d) => `${d}³`).join(', ') || 'none'}`);
    lines.push(`clipmap: ${caps.clipmapSupported ? 'yes' : `no (${caps.clipmapReason})`}`);
    lines.push(`cortical patch: ${caps.corticalPatchSupported ? 'yes' : `no (${caps.corticalPatchReason})`}`);
    lines.push(`timestamp-query: ${caps.timestampQuery ? 'yes' : 'no'}  hdr output: ${caps.hdrOutput ? 'yes' : 'no'}  async pipelines: ${caps.asyncPipelines ? 'yes' : 'no'}`);
    lines.push(`features: ${caps.features.join(', ') || 'none'}`);
    lines.push(`shortfalls: ${caps.shortfalls.length ? describeShortfalls([...caps.shortfalls]) : 'none'}`);
    for (const note of caps.notes) lines.push(`note: ${note}`);
    if (extra.pipelines) lines.push(`pipelines: ${JSON.stringify(extra.pipelines)}`);
    if (extra.timings) lines.push(`frame timings: ${JSON.stringify(extra.timings)}`);
    for (const message of extra.shaderMessages ?? []) lines.push(message);
    lines.push('limits:');
    for (const key of Object.keys(caps.limits).sort()) lines.push(`  ${key}: ${caps.limits[key]}`);
    return lines.join('\n');
}
