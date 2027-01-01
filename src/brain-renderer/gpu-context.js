// @ts-check
// src/brain-renderer/gpu-context.js
// [Neuro-Weaver] Single owner of WebGPU adapter / device / canvas configuration.
//
// Everything about how this app talks to the GPU driver lives here so the
// options are reviewable in one place instead of being spread through
// initialize().  The renderer keeps ownership of the returned device — this
// module only creates, configures, and tears it down.

import { RENDER_UNIFORM_BUFFER_SIZE, COMPUTE_UNIFORM_SLOT_BYTES } from './constants.js';
import { REGION_TABLE_BYTE_SIZE } from '../anatomy/region-table.js';
import { DEFAULT_VOXEL_DIM, MAX_VOXEL_DIM } from '../voxel-dim.js';
import { MAX_SUBSTEPS } from '../sim-clock.js';
import { MAX_BRICK_DIM } from '../clipmap/brick-layout.js';
import {
    FIELD_WORKGROUP_SIZE,
    clipmapLimitRequirements,
    describeShortfalls,
    snapshotLimits,
    summarizeAdapterInfo,
    supportedVoxelDimsFor,
    voxelDimLimitRequirements,
    webgpuCapabilities,
} from '../renderer-capabilities.js';

/**
 * Device features we actually consume.
 *
 * Intentionally empty: every optional feature we used to request
 * ('float32-filterable', 'float32-blendable', 'clip-distances',
 * 'depth32float-stencil8', 'texture-component-swizzle') was unused by any
 * shader or pipeline state, and requesting a feature widens the device
 * capability surface (and the driver paths we can hit) for no benefit.
 * Add a feature here only together with the pipeline/shader code that uses it.
 *
 * 'timestamp-query' is handled separately below: it is opportunistic
 * instrumentation, not a rendering requirement, so it must never fail device
 * creation.
 *
 * [Clipmap] The fine brick deliberately needs nothing here either. Its
 * simulation state is rg32float (storage-writable in core WebGPU, but only
 * *filterable* with 'float32-filterable'); the render path instead samples an
 * rgba16float copy the brick pass writes alongside, which core WebGPU can
 * both store to and filter. So hardware trilinear filtering of the brick
 * costs no optional feature, and no device is refused for lacking one.
 * @type {GPUFeatureName[]}
 */
export const REQUIRED_GPU_FEATURES = [];

/** Opportunistic features: requested only when the adapter advertises them.
 * @type {GPUFeatureName[]}
 */
const OPTIONAL_GPU_FEATURES = ['timestamp-query'];

/**
 * The device limits this renderer asks for. Every value is a *maximum* the
 * renderer may use; requesting less than the WebGPU default is harmless (the
 * device is clamped up to the default), so these values document what the
 * renderer needs rather than capping it.
 *
 * [Field Resolution] Sized for the *largest* resolution this build supports,
 * not the one the renderer boots at. Device limits are fixed for the device's
 * lifetime, so sizing them to the 32³ default would make `setVoxelDim(64)`
 * impossible without tearing down and recreating the device (and with it every
 * pipeline, buffer and canvas configuration). Headroom for 64³ costs nothing
 * on any adapter that can already run 32³ — the values are maximums, not
 * reservations. The per-dim and clipmap requirements themselves live in
 * src/renderer-capabilities.js, which also turns the granted limits back into
 * `renderer.capabilities`.
 *
 * @returns {Record<string, number>}
 */
export function wantedLimits() {
    const field = voxelDimLimitRequirements(MAX_VOXEL_DIM);
    // [Clipmap] Sized for MAX_BRICK_DIM (128) so a larger brick never needs a
    // new device, as storage limits are sized for MAX_VOXEL_DIM; both are far
    // below the WebGPU default of 2048 for 3D textures.
    const clipmap = clipmapLimitRequirements(MAX_BRICK_DIM);
    // Largest uniform binding across the render / compute contracts and the
    // §3.1 region table.
    const maxUniformBytes = Math.max(RENDER_UNIFORM_BUFFER_SIZE, COMPUTE_UNIFORM_SLOT_BYTES, REGION_TABLE_BYTE_SIZE, 256);
    return {
        // Volumetric tensor + fiber affinity storage buffers.
        maxStorageBufferBindingSize: field.maxStorageBufferBindingSize,
        maxBufferSize: Math.max(field.maxBufferSize, maxUniformBytes),
        // Uniforms struct in shaders.js (see RENDER_UNIFORM_BUFFER_SIZE).
        maxUniformBufferBindingSize: maxUniformBytes,
        // The tensor compute pass dispatches ceil(voxelCount / 64) workgroups of 64.
        maxComputeWorkgroupSizeX: FIELD_WORKGROUP_SIZE,
        maxComputeInvocationsPerWorkgroup: FIELD_WORKGROUP_SIZE,
        maxComputeWorkgroupsPerDimension: field.maxComputeWorkgroupsPerDimension,
        // Render bind group: 3 read-only storage + 3 uniforms (render, pathway,
        // §3.1 region table). The coarse compute pass binds 4 storage buffers —
        // which is why the region atlas is a texture + uniform, not storage —
        // and 2 uniforms; the brick step 3 uniforms.
        maxStorageBuffersPerShaderStage: 4,
        maxUniformBuffersPerShaderStage: 4,
        maxTextureDimension3D: clipmap.maxTextureDimension3D,
        // Brick correct pass: state + render copy (storage); stepped state,
        // cell means and affinity atlas (sampled). The brick step samples
        // three (state, affinity, §3.1 region labels); render pipelines two
        // (brick copy, region labels); the coarse step one (region labels).
        maxStorageTexturesPerShaderStage: clipmap.maxStorageTexturesPerShaderStage,
        maxSampledTexturesPerShaderStage: clipmap.maxSampledTexturesPerShaderStage,
        // Fiber pipeline binds 5 vertex buffers / 6 attributes.
        maxVertexBuffers: 8,
        maxVertexAttributes: 8
    };
}

/**
 * Negotiate `wanted` against what an adapter offers. Pure: tests drive it with
 * a fake `adapter.limits`.
 *
 * A limit the adapter cannot grant is requested at the adapter's value (asking
 * for more throws in requestDevice) **and recorded as a shortfall**. It used
 * to be min()'d silently, so on an adapter whose `maxStorageBufferBindingSize`
 * could not hold 64³ fiber directions the device was created anyway and
 * `setVoxelDim(64)` failed later with a validation error far from the cause.
 * Shortfalls now become `renderer.capabilities` (supportedVoxelDims,
 * clipmapSupported), which the UI reads to disable what cannot run.
 *
 * A limit the adapter does not report (an older browser) is not requested.
 *
 * @param {GPUSupportedLimits|Record<string, number>} adapterLimits
 * @param {Record<string, number>} [wanted]
 * @returns {{ limits: Record<string, number>, shortfalls: import('../renderer-capabilities.js').LimitShortfall[] }}
 */
export function negotiateLimits(adapterLimits, wanted = wantedLimits()) {
    /** @type {Record<string, number>} */
    const limits = {};
    /** @type {import('../renderer-capabilities.js').LimitShortfall[]} */
    const shortfalls = [];
    const offered = /** @type {Record<string, unknown>} */ (/** @type {unknown} */ (adapterLimits));
    for (const [key, value] of Object.entries(wanted)) {
        const supported = offered[key];
        if (typeof supported !== 'number') continue;
        if (supported < value) {
            shortfalls.push({ key, wanted: value, supported });
            limits[key] = supported;
        } else {
            limits[key] = value;
        }
    }
    return { limits, shortfalls };
}

/**
 * `negotiateLimits()` against an adapter.
 * @param {{ limits: GPUSupportedLimits|Record<string, number> }} adapter
 */
export function deriveRequiredLimits(adapter) {
    return negotiateLimits(adapter.limits);
}

/** The extended-range canvas format (docs/webgl-fallback.md → HDR output). */
export const HDR_CANVAS_FORMAT = 'rgba16float';

/**
 * Canvas configuration. Split out so first init, post-device-loss
 * reconfiguration and the HDR toggle all use identical options.
 *
 * SDR (default): the preferred 8-bit format, standard tone mapping — values
 * above 1.0 clip. HDR (opt-in, `setHdrOutput(true)`): rgba16float with
 * `toneMapping: { mode: 'extended' }`, so values above 1.0 reach the display's
 * headroom. A browser that predates `toneMapping` ignores the member.
 *
 * @param {GPUCanvasContext} context
 * @param {GPUDevice} device
 * @param {{ hdr?: boolean }} [opts]
 * @returns {GPUTextureFormat} The configured format.
 */
export function configureCanvas(context, device, { hdr = false } = {}) {
    const format = hdr ? HDR_CANVAS_FORMAT : navigator.gpu.getPreferredCanvasFormat();
    context.configure(/** @type {GPUCanvasConfiguration} */ ({
        device,
        format,
        // COPY_SRC lets session capture / verification read the swap chain back.
        usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC,
        // The brain is authored and lit in sRGB; 'opaque' skips the compositor
        // blend since the post pass always writes alpha = 1.
        colorSpace: 'srgb',
        toneMapping: { mode: hdr ? 'extended' : 'standard' },
        alphaMode: 'opaque'
    }));
    return format;
}

/**
 * True when the browser understands `toneMapping` on a configured canvas
 * (feature detection per the spec note: getConfiguration() echoes the member
 * only if it is supported) and the display currently reports HDR.
 * @param {GPUCanvasContext} context
 */
export function detectHdrOutput(context) {
    let api = false;
    try {
        const config = /** @type {any} */ (context).getConfiguration?.();
        api = Boolean(config && 'toneMapping' in config);
    } catch {
        api = false;
    }
    const display = typeof matchMedia === 'function' && matchMedia('(dynamic-range: high)').matches;
    return { api, display, available: api && display };
}

/**
 * Acquire adapter + device + configured canvas context.
 *
 * @param {{
 *   canvas: HTMLCanvasElement,
 *   onDeviceLost?: (info: GPUDeviceLostInfo, device: GPUDevice) => void,
 *   onUncapturedError?: (error: unknown) => void
 * }} opts
 */
export async function createGPUContext({ canvas, onDeviceLost, onUncapturedError }) {
    if (!navigator.gpu) throw new Error('WebGPU is unavailable in this browser.');

    const adapter = await navigator.gpu.requestAdapter({
        // This is a 60 fps volumetric visualization, not a battery-first widget:
        // prefer the discrete GPU when the system exposes one.
        powerPreference: 'high-performance',
        // 'core' keeps us on the full WebGPU feature set rather than silently
        // landing on a compatibility-mode adapter with reduced limits. Older
        // Chrome builds ignore unknown options, so this is safe to always pass.
        // (A compatibility tier is investigated, not shipped: docs/webgl-fallback.md.)
        featureLevel: 'core'
    });
    if (!adapter) throw new Error('No GPU');

    // [Capabilities] Bug reports used to be unable to say which GPU was
    // involved. Browsers may blank fields for privacy; that is fine.
    const adapterInfo = summarizeAdapterInfo(/** @type {any} */ (adapter).info);
    if (adapterInfo) {
        console.info(`[WebGPU] Adapter: ${[adapterInfo.vendor, adapterInfo.architecture, adapterInfo.device, adapterInfo.description].filter(Boolean).join(' / ') || '(not disclosed)'}`);
    }

    const { limits: requiredLimits, shortfalls } = negotiateLimits(adapter.limits);
    // The 32³ default is the floor: an adapter below it cannot run the app at
    // all, and the factory should fall back to WebGL2 with a reason instead of
    // creating a device that fails on the first dispatch.
    if (!supportedVoxelDimsFor(requiredLimits).includes(DEFAULT_VOXEL_DIM)) {
        throw new Error(`WebGPU adapter cannot hold the ${DEFAULT_VOXEL_DIM}³ field: ${describeShortfalls(shortfalls)}`);
    }
    if (shortfalls.length) {
        console.warn(`[WebGPU] Reduced device limits: ${describeShortfalls(shortfalls)}. See renderer.capabilities.`);
    }

    const requiredFeatures = REQUIRED_GPU_FEATURES.filter((f) => adapter.features.has(f));
    for (const feature of OPTIONAL_GPU_FEATURES) {
        if (adapter.features.has(feature)) requiredFeatures.push(feature);
    }

    const device = await adapter.requestDevice({
        label: 'neuro-weaver-device',
        requiredFeatures,
        requiredLimits,
        // Labels surface in Spector/devtools captures and in validation messages.
        defaultQueue: { label: 'neuro-weaver-queue' }
    });

    // Without this, WebGPU validation errors are console-only in some builds and
    // effectively invisible in the field.
    if (typeof device.addEventListener === 'function') {
        device.addEventListener('uncapturederror', (event) => {
            const error = /** @type {any} */ (event).error ?? event;
            console.error('[WebGPU] Uncaptured error:', error);
            if (onUncapturedError) onUncapturedError(error);
        });
    }

    if (onDeviceLost && device.lost) {
        device.lost.then((info) => onDeviceLost(info, device));
    }

    const context = canvas.getContext('webgpu');
    if (!context) throw new Error('Failed to acquire a WebGPU canvas context.');
    const format = configureCanvas(context, device);
    const hdr = detectHdrOutput(context);

    // Capabilities come from what the device *granted* (device.limits), capped
    // by what the adapter reports. On real hardware the cap is a no-op (an
    // adapter's limits are never below its device's); when an adapter's limits
    // are reduced artificially — a test wrapping adapter.limits, or a browser
    // that under-reports — the device can still come up at the spec defaults,
    // and the renderer must not use more than the adapter claimed.
    const granted = snapshotLimits(device.limits);
    const offered = /** @type {Record<string, unknown>} */ (/** @type {unknown} */ (adapter.limits));
    for (const key of Object.keys(granted)) {
        const cap = offered[key];
        if (typeof cap === 'number' && !key.startsWith('min')) granted[key] = Math.min(granted[key], cap);
    }
    const capabilities = webgpuCapabilities({
        limits: granted,
        shortfalls,
        features: requiredFeatures,
        adapter: adapterInfo,
        hdrOutput: hdr.available,
    });

    return {
        adapter,
        device,
        context,
        format,
        features: new Set(requiredFeatures),
        hasTimestampQuery: requiredFeatures.includes('timestamp-query'),
        hdr,
        capabilities
    };
}

/**
 * Every GPU object the renderer allocates, by property name. Kept next to the
 * creation code it mirrors so device-loss recovery can free them all before
 * reallocating instead of leaking a full set per recovery.
 */
const GPU_BUFFER_KEYS = [
    'vertexBuffer', 'normalBuffer', 'indexBuffer',
    'fiberBuffer', 'fiberNormalBuffer', 'fiberMetaBuffer', 'fiberPathBuffer', 'pathwayMetaBuffer',
    'tensorBuffer', 'tensorScratchBuffer', 'aiTensorBuffer', 'fiberDirectionBuffer', 'pathwayStateBuffer',
    'uniformBuffer', 'avatarAUniformBuffer', 'partnerUniformBuffer', 'computeUniformBuffer',
    // [Anatomy] src/brain-renderer/region-atlas.js
    'regionTableBuffer',
    'somaInstanceBuffer', 'somaVertexBuffer', 'somaIndexBuffer',
    'pointCloudInstanceBuffer', 'pointCloudQuadBuffer',
    'sparkInstanceBuffer', 'sparkQuadBuffer',
    'immuneInstanceBuffer', 'immuneQuadBuffer',
    'synaptixBridgeBuffer',
    // [Telemetry] src/brain-renderer/field-stats.js
    'fieldStatsBuffer', 'fieldStatsReadbackA', 'fieldStatsReadbackB', 'fieldStatsReadbackC',
    // [Clipmap] src/brain-renderer/clipmap.js
    'brickUniformBuffer', 'patchVertexBuffer', 'patchIndexBuffer', 'patchSomaBuffer'
];

const GPU_TEXTURE_KEYS = [
    'depthTexture', 'renderTarget',
    // [Clipmap] src/brain-renderer/clipmap.js
    'brickStateTextureA', 'brickStateTextureB', 'brickRenderTexture', 'brickAffinityTexture', 'brickMeansTexture',
    // [Anatomy] src/brain-renderer/region-atlas.js
    'regionLabelTexture'
];

/**
 * Destroy every GPU object owned by `renderer` and null the handles so a stale
 * reference can never be bound against a new device.
 * @param {any} renderer
 */
export function destroyGPUResources(renderer) {
    for (const key of [...GPU_BUFFER_KEYS, ...GPU_TEXTURE_KEYS]) {
        const resource = renderer[key];
        if (resource && typeof resource.destroy === 'function') {
            try {
                resource.destroy();
            } catch (e) {
                console.warn(`[WebGPU] Failed to destroy ${key}:`, e);
            }
        }
        renderer[key] = null;
    }

    // Pipelines / bind groups / samplers have no destroy(); dropping the
    // references is what lets the old device be collected.
    for (const key of [
        'pipeline', 'fiberPipeline', 'somaPipeline', 'sparkPipeline', 'immunePipeline',
        'pointCloudPipeline', 'postPipeline', 'computePipeline', 'synaptixBridgePipeline', 'cortexDepthPipeline',
        'bindGroup', 'avatarABindGroup', 'partnerBindGroup', 'computeBindGroup', 'postBindGroup',
        'synaptixBridgeBindGroup',
        // Layouts: dim-independent, but device-bound like everything else.
        'renderBindGroupLayout', 'computeBindGroupLayout', 'postBindGroupLayout', 'synaptixBridgeBindGroupLayout',
        'sampler',
        // [Clipmap]
        'brickComputePipeline', 'brickBindGroupLayout', 'brickBindGroup',
        'brickRestrictPipeline', 'brickRestrictBindGroupLayout', 'brickRestrictBindGroup',
        'brickCorrectPipeline', 'brickCorrectBindGroupLayout', 'brickCorrectBindGroup',
        'patchPipeline', 'patchSomaPipeline', 'patchImpostorPipeline', 'brickSampler',
        // [Telemetry]
        'fieldStatsPipeline', 'fieldStatsBindGroupLayout', 'fieldStatsBindGroup'
    ]) {
        if (key in renderer) renderer[key] = null;
    }
    renderer._fieldAlternates = {};
}

/**
 * [Clipmap] Passes the GPU timer can time. Two timestamp slots each (beginning
 * / end of pass).
 *   field — the coarse tensor compute passes
 *   brick — the fine-brick compute passes
 *   scene — the main render pass
 *   post  — the post-processing pass to the swap chain
 *   stats — the region statistics pass, on the frames that sample the field
 */
const GPU_COMPUTE_SPANS = Object.freeze(['field', 'brick']);
// [Sim Clock] A frame encodes one compute pass per substep at most, each with
// its own slots ('field', 'field#1', …), summed per span in the readback.
const GPU_TIMER_SPANS = Object.freeze([
    ...GPU_COMPUTE_SPANS.flatMap((span) => Array.from({ length: MAX_SUBSTEPS }, (_, i) => spanSlot(span, i))),
    'scene', 'post', 'stats',
]);
const GPU_RENDER_SPANS = Object.freeze(['scene', 'post']);

/** @param {string} span @param {number} index Which of the span's passes this frame. */
function spanSlot(span, index) {
    return index ? `${span}#${index}` : span;
}

/**
 * Per-span durations in ms from a resolved timestamp block. A span the frame
 * did not encode (no compute pass in WASM mode, no brick when zoomed out)
 * reads 0 — its query slots still hold some older frame's values, which is
 * why the caller passes the set it actually wrote. Out-of-order timestamps
 * (allowed by the spec under some power states) clamp to 0 rather than
 * reporting a negative pass.
 *
 * @param {BigUint64Array|bigint[]} times - Nanosecond timestamps, 2 per span.
 * @param {readonly string[]} spans - Span names in slot order.
 * @param {Set<string>|string[]} written - Spans encoded in the resolved frame.
 * @returns {Record<string, number>}
 */
export function spanDurationsMs(times, spans, written) {
    const wrote = written instanceof Set ? written : new Set(written);
    /** @type {Record<string, number>} */
    const out = {};
    spans.forEach((span, i) => {
        if (!wrote.has(span)) { out[span] = 0; return; }
        const begin = times[i * 2];
        const end = times[i * 2 + 1];
        out[span] = end > begin ? Number(end - begin) / 1e6 : 0;
    });
    return out;
}

/**
 * GPU-time probe, gated on adapter support for 'timestamp-query'. When the
 * feature is absent every method is a no-op and every reading stays null, so
 * callers need no branching.
 *
 * [Clipmap] It used to wrap only the scene render pass, and nothing read it.
 * It now times every pass the frame encodes (GPU_TIMER_SPANS) and is read by
 * the clipmap budget governor and the Activity tab's GPU HUD:
 *   lastFrameMs   — render passes (scene + post). The name predates compute
 *                   timing and is kept for what it always meant: draw time.
 *   lastComputeMs — compute passes (coarse field + fine brick).
 *   lastTotalMs   — both, and the statistics pass when the frame had one.
 *   lastStatsMs   — the last statistics pass measured. Not in lastComputeMs: the
 *                   step cost and the substep cap come from that.
 *   lastSpanMs    — each pass on its own.
 *
 * Timestamps resolve asynchronously; only one readback is in flight at a
 * time, so this costs one small copy per frame and never blocks the loop.
 * Readings therefore trail the frame they describe by a frame or two.
 */
export class GPUTimer {
    /**
     * @param {GPUDevice} device
     * @param {boolean} enabled
     * @param {readonly string[]} [spans]
     */
    constructor(device, enabled, spans = GPU_TIMER_SPANS) {
        this.enabled = Boolean(enabled);
        this.spans = spans;
        /** @type {number|null} */
        this.lastFrameMs = null;
        /** @type {number|null} */
        this.lastComputeMs = null;
        /** @type {number|null} */
        this.lastTotalMs = null;
        /** @type {Record<string, number>|null} */
        this.lastSpanMs = null;
        /** @type {number|null} */
        this.lastStatsMs = null;
        /** Compute time per field step, from the last frame that took any. @type {number|null} */
        this.lastStepMs = null;
        this.samples = 0;
        this._reading = false;
        /** @type {Set<string>} */
        this._written = new Set();
        /** @type {Set<string>|null} */
        this._pendingSpans = null;
        this._pendingSteps = 0;
        if (!this.enabled) return;
        this.device = device;
        const count = spans.length * 2;
        this.querySet = device.createQuerySet({ label: 'frame-timer', type: 'timestamp', count });
        this.resolveBuffer = device.createBuffer({
            label: 'frame-timer-resolve',
            size: count * 8,
            usage: GPUBufferUsage.QUERY_RESOLVE | GPUBufferUsage.COPY_SRC
        });
        this.readbackBuffer = device.createBuffer({
            label: 'frame-timer-readback',
            size: count * 8,
            usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ
        });
    }

    /** Start a frame: forget which spans the previous frame wrote. */
    beginFrame() {
        this._written = new Set();
    }

    /**
     * Pass-descriptor `timestampWrites` for `span`, or undefined when disabled.
     * @param {string} [span] - Defaults to 'scene' (the only pass timed before).
     * @param {number} [index] - Which of the span's passes this is, from 0.
     */
    timestampWrites(span = 'scene', index = 0) {
        if (!this.enabled) return undefined;
        const slot = this.spans.indexOf(spanSlot(span, index));
        if (slot < 0) return undefined;
        this._written.add(this.spans[slot]);
        return { querySet: this.querySet, beginningOfPassWriteIndex: slot * 2, endOfPassWriteIndex: slot * 2 + 1 };
    }

    /**
     * Queue the resolve + copy for this frame. Call before encoder.finish().
     * @param {GPUCommandEncoder} encoder
     * @param {number} [steps] Field steps the frame encoded.
     */
    resolve(encoder, steps = 0) {
        if (!this.enabled || this._reading || this._written.size === 0) return;
        // Only reachable when `enabled` is true, which is the same branch that
        // populates these buffers in the constructor.
        const querySet = /** @type {GPUQuerySet} */ (this.querySet);
        const resolveBuffer = /** @type {GPUBuffer} */ (this.resolveBuffer);
        const readbackBuffer = /** @type {GPUBuffer} */ (this.readbackBuffer);
        const count = this.spans.length * 2;
        encoder.resolveQuerySet(querySet, 0, count, resolveBuffer, 0);
        encoder.copyBufferToBuffer(resolveBuffer, 0, readbackBuffer, 0, count * 8);
        this._pendingSpans = new Set(this._written);
        this._pendingSteps = steps;
    }

    /** Kick the async map for the frame just submitted. Call after submit(). */
    readback() {
        if (!this.enabled || !this._pendingSpans || this._reading) return;
        const spansWritten = this._pendingSpans;
        const steps = this._pendingSteps;
        this._pendingSpans = null;
        this._reading = true;
        const readbackBuffer = /** @type {GPUBuffer} */ (this.readbackBuffer);
        readbackBuffer.mapAsync(GPUMapMode.READ).then(() => {
            const times = new BigUint64Array(readbackBuffer.getMappedRange().slice(0));
            readbackBuffer.unmap();
            /** @type {Record<string, number>} */
            const ms = {};
            for (const [slot, duration] of Object.entries(spanDurationsMs(times, this.spans, spansWritten))) {
                const span = slot.split('#')[0];
                ms[span] = (ms[span] ?? 0) + duration;
            }
            this.lastSpanMs = ms;
            this.lastComputeMs = GPU_COMPUTE_SPANS.reduce((sum, span) => sum + (ms[span] || 0), 0);
            this.lastFrameMs = GPU_RENDER_SPANS.reduce((sum, span) => sum + (ms[span] || 0), 0);
            if (spansWritten.has('stats')) this.lastStatsMs = ms.stats;
            this.lastTotalMs = this.lastComputeMs + this.lastFrameMs + (ms.stats ?? 0);
            if (steps) this.lastStepMs = this.lastComputeMs / steps;
            this.samples++;
            this._reading = false;
        }).catch(() => {
            this._reading = false;
        });
    }

    destroy() {
        if (!this.enabled) return;
        /** @type {GPUQuerySet} */ (this.querySet).destroy();
        /** @type {GPUBuffer} */ (this.resolveBuffer).destroy();
        /** @type {GPUBuffer} */ (this.readbackBuffer).destroy();
        this.enabled = false;
    }
}
