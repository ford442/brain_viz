// tests/test_gpu_capabilities.js
// [Capabilities] Headless checks for GPU context hardening (no GPU, no browser):
//
//   1. limit negotiation over fake adapter limits — a reduced adapter yields
//      shortfalls and a supportedVoxelDims without 64, never a silent clamp
//   2. createGPUContext() against a fake navigator.gpu: the 32³ floor refuses
//      the device, a reduced adapter is requested within its limits
//   3. frozen capabilities on both backends' builders
//   4. shader diagnostics formatting, checked modules, error-scoped pipelines
//   5. the WebGPU pipeline-group manager (lazy, atomic, stale results dropped)
//   6. WebGL2: GL_RESOURCE_KEYS covers every GL object the mixins create, and
//      context loss → restore returns to a running renderer
//   7. UI helpers: the Field Resolution selector and the compile pill
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { negotiateLimits, wantedLimits, deriveRequiredLimits, createGPUContext } from '../src/brain-renderer/gpu-context.js';
import {
    capabilitiesWithCortex,
    createCapabilities,
    formatDiagnosticsReport,
    pendingCapabilities,
    snapshotLimits,
    summarizeAdapterInfo,
    supportedVoxelDimsFor,
    unmetLimits,
    voxelDimLimitRequirements,
    webglCapabilities,
    webgpuCapabilities,
} from '../src/renderer-capabilities.js';
import {
    createCheckedPipeline,
    createCheckedShaderModule,
    formatCompilationMessages,
    ShaderCompilationError,
} from '../src/brain-renderer/shader-diagnostics.js';
import { applyPipelineMethods } from '../src/brain-renderer/pipelines.js';
import { GL_RESOURCE_KEYS, releaseGLResources, webglContextAttributes } from '../src/brain-renderer-webgl/context.js';
import { applyVoxelDimCapabilities } from '../src/ui-backend-capabilities.js';
import { compileStatusText, describeGpuDiagnostics } from '../src/ui-gpu-diagnostics.js';
import { SUPPORTED_VOXEL_DIMS, fiberAffinityByteLengthFor } from '../src/voxel-dim.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

/** WebGPU spec default limits (the floor every adapter meets). */
const SPEC_DEFAULTS = Object.freeze({
    maxTextureDimension1D: 8192, maxTextureDimension2D: 8192, maxTextureDimension3D: 2048,
    maxTextureArrayLayers: 256, maxBindGroups: 4, maxBindingsPerBindGroup: 1000,
    maxDynamicUniformBuffersPerPipelineLayout: 8, maxDynamicStorageBuffersPerPipelineLayout: 4,
    maxSampledTexturesPerShaderStage: 16, maxSamplersPerShaderStage: 16,
    maxStorageBuffersPerShaderStage: 8, maxStorageTexturesPerShaderStage: 4,
    maxUniformBuffersPerShaderStage: 12, maxUniformBufferBindingSize: 65536,
    maxStorageBufferBindingSize: 134217728, minUniformBufferOffsetAlignment: 256,
    minStorageBufferOffsetAlignment: 256, maxVertexBuffers: 8, maxBufferSize: 268435456,
    maxVertexAttributes: 16, maxVertexBufferArrayStride: 2048, maxInterStageShaderVariables: 16,
    maxColorAttachments: 8, maxColorAttachmentBytesPerSample: 32,
    maxComputeWorkgroupStorageSize: 16384, maxComputeInvocationsPerWorkgroup: 256,
    maxComputeWorkgroupSizeX: 256, maxComputeWorkgroupSizeY: 256, maxComputeWorkgroupSizeZ: 64,
    maxComputeWorkgroupsPerDimension: 65535,
});

/**
 * Simulate a weaker adapter the way the acceptance criteria describe: min()
 * a real limit set against caps.
 * @param {Record<string, number>} caps
 */
const reducedLimits = (caps) => Object.fromEntries(
    Object.entries(SPEC_DEFAULTS).map(([k, v]) => [k, k in caps ? Math.min(v, caps[k]) : v]),
);

// --- 1. Limit negotiation --------------------------------------------------------

await test('Limit negotiation: a capable adapter is asked for exactly what is needed', async () => {
    const { limits, shortfalls } = negotiateLimits(SPEC_DEFAULTS);
    assert.deepEqual(shortfalls, [], 'the WebGPU defaults hold every supported dim and the clipmap');
    assert.deepEqual(limits, wantedLimits(), 'a capable adapter is asked for exactly what the renderer needs');
    assert.deepEqual(supportedVoxelDimsFor(limits), [...SUPPORTED_VOXEL_DIMS]);
    assert.deepEqual(deriveRequiredLimits({ limits: SPEC_DEFAULTS }), { limits, shortfalls }, 'deriveRequiredLimits() is negotiateLimits() over adapter.limits');
});

// 8 MiB storage bindings: 48³ fiber directions (5.3 MB) fit, 64³ (12.6 MB) do not.
const EIGHT_MIB = 8 * 1024 * 1024;
assert.ok(fiberAffinityByteLengthFor(48) <= EIGHT_MIB && fiberAffinityByteLengthFor(64) > EIGHT_MIB, 'fixture premise');
const reducedAdapter = reducedLimits({ maxStorageBufferBindingSize: EIGHT_MIB });
await test('Limits: 8 MiB storage bindings hold 48³ but not 64³', async () => {
    const { limits, shortfalls } = negotiateLimits(reducedAdapter);
    assert.deepEqual(shortfalls, [{ key: 'maxStorageBufferBindingSize', wanted: fiberAffinityByteLengthFor(64), supported: EIGHT_MIB }],
        'the shortfall is recorded, not silently clamped away');
    assert.equal(limits.maxStorageBufferBindingSize, EIGHT_MIB, 'never request more than the adapter offers (requestDevice would throw)');
    for (const [key, value] of Object.entries(limits)) {
        assert.ok(value <= reducedAdapter[key], `${key} requested above the adapter limit`);
    }
    const caps = webgpuCapabilities({ limits, shortfalls, features: [] });
    assert.deepEqual(caps.supportedVoxelDims, [32, 48], 'supportedVoxelDims excludes 64 on a reduced adapter');
    assert.equal(caps.maxVoxelDim, 48);
    assert.equal(caps.tier, 'reduced');
    assert.equal(caps.clipmapSupported, true, 'the clipmap does not depend on the storage binding size');
    assert.ok(caps.notes.some((n) => n.startsWith('64³') && n.includes('maxStorageBufferBindingSize')), 'the note names the limit');
});
await test('Limits: too few storage textures drop the clipmap', async () => {
    // Too few storage textures for the brick's correct pass.
    const { limits, shortfalls } = negotiateLimits(reducedLimits({ maxStorageTexturesPerShaderStage: 1 }));
    const caps = webgpuCapabilities({ limits, shortfalls });
    assert.equal(caps.clipmapSupported, false);
    assert.match(caps.clipmapReason, /maxStorageTexturesPerShaderStage/);
    assert.deepEqual(caps.supportedVoxelDims, [...SUPPORTED_VOXEL_DIMS]);
});
await test('Limits: an unreported limit is neither requested nor assumed', async () => {
    // A limit the adapter does not report is neither requested nor assumed.
    const partial = { ...SPEC_DEFAULTS };
    delete partial.maxTextureDimension3D;
    const { limits } = negotiateLimits(partial);
    assert.ok(!('maxTextureDimension3D' in limits));
    assert.equal(unmetLimits(limits, { maxTextureDimension3D: 192 })[0].key, 'maxTextureDimension3D', 'an unreported limit counts as unmet');
    assert.deepEqual(unmetLimits({ a: 5 }, { a: 5 }), []);
});
assert.deepEqual(voxelDimLimitRequirements(32), {
    maxStorageBufferBindingSize: fiberAffinityByteLengthFor(32),
    maxBufferSize: fiberAffinityByteLengthFor(32),
    maxComputeWorkgroupsPerDimension: fiberAffinityByteLengthFor(32) / 48 / 64,
});

// --- 2. createGPUContext() against a fake navigator.gpu ---------------------------

globalThis.GPUTextureUsage ??= { COPY_SRC: 1, COPY_DST: 2, TEXTURE_BINDING: 4, STORAGE_BINDING: 8, RENDER_ATTACHMENT: 16 };

/** @param {Record<string, number>} adapterLimits */
function fakeGpu(adapterLimits, { features = [], info = { vendor: 'acme', architecture: 'rdna-ish', device: '', description: '' } } = {}) {
    const calls = { requestDevice: [], configure: [] };
    const adapter = {
        limits: adapterLimits,
        features: new Set(features),
        info,
        async requestDevice(desc) {
            calls.requestDevice.push(desc);
            for (const [k, v] of Object.entries(desc.requiredLimits)) {
                if (v > adapterLimits[k]) throw new Error(`OperationError: ${k} ${v} > ${adapterLimits[k]}`);
            }
            // Granted limits: the defaults raised to what was requested, never
            // above what the adapter offers (a simulated adapter may report
            // less than the spec defaults; a device cannot exceed its adapter).
            const limits = {};
            for (const [k, v] of Object.entries(adapterLimits)) {
                limits[k] = Math.min(v, Math.max(SPEC_DEFAULTS[k] ?? 0, desc.requiredLimits[k] ?? 0));
            }
            return { limits, lost: new Promise(() => {}), addEventListener() {} };
        },
    };
    const gpu = { requestAdapter: async () => adapter, getPreferredCanvasFormat: () => 'bgra8unorm' };
    let configured = null;
    const context = {
        configure(c) { configured = c; calls.configure.push(c); },
        getConfiguration() { return configured; },
    };
    const canvas = { getContext: (kind) => (kind === 'webgpu' ? context : null) };
    return { gpu, canvas, calls };
}

const realNavigator = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
const withNavigatorGpu = async (gpu, fn) => {
    Object.defineProperty(globalThis, 'navigator', { value: { gpu }, configurable: true, writable: true });
    try { return await fn(); } finally {
        if (realNavigator) Object.defineProperty(globalThis, 'navigator', realNavigator);
        else delete globalThis.navigator;
    }
};
const quiet = async (fn) => {
    const { info, warn } = console;
    console.info = () => {}; console.warn = () => {};
    try { return await fn(); } finally { console.info = info; console.warn = warn; }
};

await quiet(async () => {
    // Reduced adapter: a device is created, within its limits, and the
    // capabilities say 64³ is not available.
    const fake = fakeGpu(reducedAdapter, { features: ['timestamp-query'] });
    const ctx = await withNavigatorGpu(fake.gpu, () => createGPUContext({ canvas: /** @type {any} */ (fake.canvas) }));
    assert.equal(fake.calls.requestDevice.length, 1);
    assert.deepEqual(ctx.capabilities.supportedVoxelDims, [32, 48]);
    assert.equal(ctx.capabilities.timestampQuery, true);
    assert.equal(ctx.capabilities.adapter.vendor, 'acme', 'adapter.info reaches the capabilities');
    assert.equal(ctx.capabilities.hdrOutput, false, 'no HDR without toneMapping support and an HDR display');
    assert.deepEqual(fake.calls.configure[0].toneMapping, { mode: 'standard' }, 'SDR by default');
    assert.equal(fake.calls.configure[0].format, 'bgra8unorm');

    // Below the 32³ floor: refused before a device or a canvas context exists,
    // so the factory can fall back to WebGL2 on the same canvas.
    const tiny = fakeGpu(reducedLimits({ maxStorageBufferBindingSize: 1024 * 1024 }));
    await assert.rejects(
        withNavigatorGpu(tiny.gpu, () => createGPUContext({ canvas: /** @type {any} */ (tiny.canvas) })),
        /cannot hold the 32³ field: maxStorageBufferBindingSize/,
    );
    assert.equal(tiny.calls.requestDevice.length, 0);
    assert.equal(tiny.calls.configure.length, 0);
});

// --- 3. Capabilities are frozen, on both backends ---------------------------------

await test('Capabilities are frozen, on both backends', async () => {
    const caps = webgpuCapabilities({ limits: snapshotLimits(SPEC_DEFAULTS), features: ['timestamp-query'], adapter: summarizeAdapterInfo({ vendor: 'v' }) });
    for (const value of [caps, caps.supportedVoxelDims, caps.limits, caps.shortfalls, caps.adapter, caps.features, caps.notes]) {
        assert.ok(Object.isFrozen(value), 'capabilities must be deeply frozen');
    }
    assert.throws(() => { /** @type {any} */ (caps).clipmapSupported = false; }, TypeError);
    assert.throws(() => { /** @type {any} */ (caps.supportedVoxelDims).push(96); }, TypeError);
    assert.equal(caps.tier, 'full');
    const report = formatDiagnosticsReport(caps, { shaderMessages: ['[shader x] 1:1 boom'] });
    assert.match(report, /backend: webgpu \(tier: full\)/);
    assert.match(report, /maxStorageBufferBindingSize: 134217728/);
    assert.match(report, /\[shader x\] 1:1 boom/);

    const gl = webglCapabilities({ limits: { maxTextureSize: 4096 }, extensions: ['EXT_color_buffer_float'] });
    assert.ok(Object.isFrozen(gl) && Object.isFrozen(gl.supportedVoxelDims));
    assert.equal(gl.backend, 'webgl');
    assert.equal(gl.clipmapSupported, false);
    assert.equal(gl.contextLossRecovery, true);
    assert.deepEqual(gl.supportedVoxelDims, [...SUPPORTED_VOXEL_DIMS], 'the CPU stepper runs every dim (at dim³ cost)');

    // [Anatomy] A loaded cortex turns the cortical patch off, and nothing else; the
    // reason stays the device's own where it never had one.
    const cortex = capabilitiesWithCortex(caps);
    assert.ok(caps.corticalPatchSupported && Object.isFrozen(cortex));
    assert.deepEqual({ ...cortex, corticalPatchSupported: true, corticalPatchReason: '' }, { ...caps });
    assert.match(cortex.corticalPatchReason, /loaded cortex/);
    assert.match(formatDiagnosticsReport(cortex), /cortical patch: no \(.*loaded cortex/);
    assert.match(capabilitiesWithCortex(gl).corticalPatchReason, /WebGPU only/);
    assert.ok(caps.maxCortexTriangles > gl.maxCortexTriangles && gl.maxCortexTriangles > 0);

    const pending = pendingCapabilities('webgl');
    assert.equal(pending.initialized, false);
    assert.deepEqual(pending.supportedVoxelDims, []);
    assert.equal(createCapabilities({ supportedVoxelDims: [64, 32] }).maxVoxelDim, 64);
});

// --- 4. Shader diagnostics ----------------------------------------------------------

await test('Shader diagnostics: compilation messages carry file, line and column', async () => {
    const code = 'fn a() {}\n@fragment fn main() -> @location(0) vec4<f32> {\n    return vec4<f32>(oops);\n}';
    const [d] = formatCompilationMessages('post-fx.js:postFragmentShader', code, [
        { type: 'error', lineNum: 3, linePos: 22, message: "unresolved value 'oops'" },
    ]);
    assert.equal(d.text.split('\n')[0], "[shader post-fx.js:postFragmentShader] 3:22 unresolved value 'oops'", '[shader <label>] line:col message');
    assert.match(d.text, /> return vec4<f32>\(oops\);/, 'the offending WGSL line is quoted');
    const [w] = formatCompilationMessages('x', code, [{ type: 'warning', lineNum: 0, linePos: 0, message: 'w' }]);
    assert.equal(w.text, '[shader x] -:- warning: w');

    const device = {
        createShaderModule: ({ label, code: c }) => ({
            label,
            getCompilationInfo: async () => ({ messages: c.includes('oops') ? [{ type: 'error', lineNum: 3, linePos: 22, message: 'bad' }] : [] }),
        }),
    };
    const seen = [];
    const { error } = console;
    console.error = () => {};
    try {
        await assert.rejects(
            createCheckedShaderModule(/** @type {any} */ (device), 'mesh.js:fragmentShader', code, { check: true, onDiagnostics: (ds) => seen.push(...ds) }),
            (err) => err instanceof ShaderCompilationError && /\[shader mesh\.js:fragmentShader\] 3:22 bad/.test(err.message),
        );
    } finally {
        console.error = error;
    }
    assert.equal(seen.length, 1, 'diagnostics reach the UI hook');
    const ok = await createCheckedShaderModule(/** @type {any} */ (device), 'ok', 'fn main() {}', { check: true });
    assert.equal(ok.label, 'ok');
    let checked = false;
    const unchecked = { createShaderModule: () => ({ getCompilationInfo: async () => { checked = true; return { messages: [] }; } }) };
    await createCheckedShaderModule(/** @type {any} */ (unchecked), 'u', 'x', { check: false });
    assert.equal(checked, false, 'production builds do not await compilation info');
});
await test('Shader diagnostics: error scopes bracket one pipeline', async () => {
    // Error scopes bracket exactly one pipeline's calls, synchronously.
    const makeDevice = ({ reject = null, scopeError = null } = {}) => {
        const log = [];
        return {
            log,
            pushErrorScope: (f) => log.push(`push:${f}`),
            popErrorScope: () => { log.push('pop'); return Promise.resolve(scopeError); },
            createPipelineLayout: () => { log.push('layout'); return {}; },
            createRenderPipelineAsync: (d) => { log.push(`render:${d.label}`); return reject ? Promise.reject(reject) : Promise.resolve({ label: d.label }); },
            createComputePipelineAsync: (d) => { log.push(`compute:${d.label}`); return Promise.resolve({ label: d.label }); },
        };
    };
    const good = makeDevice();
    const p = await createCheckedPipeline(/** @type {any} */ (good), 'render', 'mesh', () => ({ layout: good.createPipelineLayout() }));
    assert.equal(p.label, 'mesh');
    assert.deepEqual(good.log, ['push:validation', 'layout', 'render:mesh', 'pop'], 'the descriptor is built inside the scope');
    await assert.rejects(createCheckedPipeline(/** @type {any} */ (makeDevice({ reject: Object.assign(new Error('bad blend'), { reason: 'validation' }) })), 'render', 'fibers', () => ({})),
        /\[pipeline fibers\] \(validation\) bad blend/);
    await assert.rejects(createCheckedPipeline(/** @type {any} */ (makeDevice({ scopeError: { message: 'layout mismatch' } })), 'compute', 'field-step', () => ({})),
        /\[pipeline field-step\] layout mismatch/);
    await assert.rejects(createCheckedPipeline(/** @type {any} */ (makeDevice()), 'render', 'throws', () => { throw new Error('sync'); }),
        /\[pipeline throws\] sync/, 'a synchronous throw still pops the scope and names the pipeline');
});

// --- 5. Pipeline groups --------------------------------------------------------------

await test('Pipeline groups', async () => {
    class StubRenderer {
        constructor() {
            this.device = {};
            this.events = [];
            this.canvas = { dispatchEvent: (e) => this.events.push(e.type) };
            this.clipmap = { supported: false, setSupported(v, r) { this.supported = v; this.reason = r; } };
        }
    }
    applyPipelineMethods(StubRenderer);
    let release;
    const gate = new Promise((r) => { release = r; });
    StubRenderer.prototype.buildConnectomePipelines = async function() { await gate; return { fiberPipeline: 'F', somaPipeline: 'S' }; };
    StubRenderer.prototype.buildClipmapPipelines = async function() { return { brickComputePipeline: 'B' }; };
    StubRenderer.prototype.buildSynaptiXPipelines = async function() { throw new Error('[pipeline synaptix-bridges] nope'); };
    StubRenderer.prototype.buildPatchPipelines = async function() { return { patchPipeline: 'P' }; };

    const r = /** @type {any} */ (new StubRenderer());
    r.resetPipelineGroups();
    assert.equal(r.ensurePipelineGroup('connectome'), false, 'first use starts the compile and skips the draw');
    assert.equal(r.ensurePipelineGroup('connectome'), false);
    assert.deepEqual(r.getPipelineStatus().compiling, ['connectome']);
    assert.equal(compileStatusText(r.getPipelineStatus()).text, 'Compiling shaders… (connectome)');
    assert.equal(r.fiberPipeline, undefined, 'nothing is assigned before the whole group exists');
    release();
    assert.equal(await r.loadPipelineGroup('connectome'), true);
    assert.equal(r.ensurePipelineGroup('connectome'), true);
    assert.equal(r.fiberPipeline, 'F');
    assert.equal(r.somaPipeline, 'S');
    assert.equal(compileStatusText(r.getPipelineStatus()), null, 'the pill hides when nothing compiles');
    assert.ok(r.events.includes('neuroweaver:pipelines'));

    assert.equal(await r.loadPipelineGroup('clipmap'), true);
    assert.equal(r.clipmap.supported, true, 'the brick turns on once its pipelines exist');

    const { error } = console;
    console.error = () => {};
    try {
        assert.equal(await r.loadPipelineGroup('synaptix'), false);
    } finally {
        console.error = error;
    }
    assert.equal(r.ensurePipelineGroup('synaptix'), false, 'a failed group is not retried every frame');
    assert.deepEqual(r.getPipelineStatus().failed, [{ name: 'synaptix', error: '[pipeline synaptix-bridges] nope' }]);
    assert.equal(compileStatusText(r.getPipelineStatus()).error, true);

    // A device lost (or an HDR format switch) mid-compile: the stale result is dropped.
    const r2 = /** @type {any} */ (new StubRenderer());
    r2.resetPipelineGroups();
    const pending = r2.loadPipelineGroup('patch');
    r2.device = {};
    assert.equal(await pending, false);
    assert.equal(r2.patchPipeline, undefined, 'a pipeline from the old device is never assigned');
    const r3 = /** @type {any} */ (new StubRenderer());
    r3.resetPipelineGroups();
    const pending3 = r3.loadPipelineGroup('patch');
    r3.invalidateSceneFormatGroups();
    assert.equal(await pending3, false);
    assert.equal(r3.patchPipeline, undefined, 'a pipeline for the old scene format is never assigned');
    await assert.rejects(r3.loadPipelineGroup('nope'), /Unknown pipeline group/);
});

await test('A loaded cortex lays down its depth before its colour; the procedural surface is one draw', async () => {
    class StubRenderer {}
    applyPipelineMethods(StubRenderer);
    const r = /** @type {any} */ (new StubRenderer());
    Object.assign(r, { device: {}, pipeline: 'mesh', indexCount: 9, cortexMesh: null });
    r.buildCortexPipelines = async () => ({ cortexDepthPipeline: 'depth' });
    r.resetPipelineGroups();
    const drawn = () => {
        const calls = [];
        let pipeline = null;
        r.drawSurface({ setVertexBuffer() {}, setIndexBuffer() {}, setPipeline(p) { pipeline = p; }, drawIndexed(n) { calls.push(`${pipeline}:${n}`); } });
        return calls;
    };
    assert.deepEqual(drawn(), ['mesh:9']);
    assert.deepEqual(r.getPipelineStatus().compiling, [], 'nothing is compiled for it either');
    r.cortexMesh = {};
    assert.deepEqual(drawn(), ['mesh:9'], 'it is visible while the depth pipeline compiles');
    await r.loadPipelineGroup('cortex');
    assert.deepEqual(drawn(), ['depth:9', 'mesh:9']);
});

// --- 6. WebGL2 lifecycle ------------------------------------------------------------

await test('WebGL2 lifecycle: every GL object is in GL_RESOURCE_KEYS', async () => {
    // Every GL object a mixin creates must be in GL_RESOURCE_KEYS, or restore
    // and teardown silently miss it.
    const dir = join(ROOT, 'src', 'brain-renderer-webgl');
    const sources = readdirSync(dir).filter((f) => f.endsWith('.js')).map((f) => readFileSync(join(dir, f), 'utf8'));
    sources.push(readFileSync(join(ROOT, 'src', 'brain-renderer-webgl.js'), 'utf8'));
    const all = sources.join('\n');
    const vaos = new Set([...all.matchAll(/this\.(\w+) = gl\.createVertexArray\(\)/g)].map((m) => m[1]));
    const buffers = new Set([...all.matchAll(/this\.meshBuffers\.(\w+) = gl\.createBuffer\(\)/g)].map((m) => m[1]));
    const programs = new Set([...all.matchAll(/this\.(\w+) = createProgram\(/g)].map((m) => m[1]));
    const groups = ['geometry', 'bridge', 'tensorGrid', 'immune'].map((g) => GL_RESOURCE_KEYS[g]);
    const knownVaos = new Set(groups.flatMap((g) => g.vaos));
    const knownBuffers = new Set(groups.flatMap((g) => g.buffers));
    assert.ok(vaos.size >= 8 && buffers.size >= 16 && programs.size === 2, 'the grep must find the GL objects');
    for (const v of vaos) assert.ok(knownVaos.has(v), `VAO ${v} is created but missing from GL_RESOURCE_KEYS`);
    for (const b of buffers) assert.ok(knownBuffers.has(b), `buffer meshBuffers.${b} is created but missing from GL_RESOURCE_KEYS`);
    for (const p of programs) assert.ok(GL_RESOURCE_KEYS.programs.includes(p), `program ${p} missing from GL_RESOURCE_KEYS`);
    assert.equal(/getContext\('webgl2', \{/.test(all), false, 'context attributes come from webglContextAttributes()');

    const attrs = webglContextAttributes();
    assert.equal(attrs.alpha, false);
    assert.equal(attrs.powerPreference, 'high-performance');
    assert.equal(attrs.xrCompatible, true, 'WebXR needs an XR-compatible context');
    assert.equal(attrs.desynchronized, false, 'desynchronized is opt-in (?webglDesync)');

    const deleted = [];
    const gl = { deleteVertexArray: (v) => deleted.push(v), deleteBuffer: (b) => deleted.push(b), deleteProgram: (p) => deleted.push(p) };
    const r = { meshVao: 'vao', tensorVao: 'tvao', meshProgram: 'prog', meshBuffers: { position: 'pos', tensorPosition: 'tpos' } };
    releaseGLResources(r, /** @type {any} */ (gl), { groups: ['tensorGrid'], programs: false });
    assert.deepEqual(deleted, ['tvao', 'tpos']);
    assert.equal(r.meshVao, 'vao', 'other groups are untouched');
    releaseGLResources(r, null);
    assert.equal(r.meshVao, null);
    assert.equal(r.meshProgram, null);
    assert.equal(r.meshBuffers.position, null);
    assert.deepEqual(deleted, ['tvao', 'tpos'], 'after a context loss handles are dropped, not deleted');
});
await test('WebGL2 lifecycle: context loss and restore', async () => {
    const { BrainRendererWebGL } = await import('../src/brain-renderer-webgl.js');
    const listeners = {};
    const canvas = {
        clientWidth: 4, clientHeight: 4, width: 4, height: 4,
        addEventListener: (type, fn, opts) => {
            (listeners[type] ??= []).push(fn);
            opts?.signal?.addEventListener('abort', () => { listeners[type] = listeners[type].filter((f) => f !== fn); });
        },
    };
    const r = /** @type {any} */ (new BrainRendererWebGL(canvas));
    assert.equal(r.capabilities.initialized, false, 'pending until initialize()');
    const built = [];
    r.gl = {};
    r.buildGLResources = () => built.push('build');
    r.collectWebGLCapabilities = () => webglCapabilities({});
    let frames = 0;
    r.render = function() { if (this.isRunning && !this.isContextLost) frames++; };
    r.meshVao = 'vao';
    r.installContextLossHandlers();
    r.start();
    assert.equal(frames, 1);

    let prevented = false;
    const { warn, info } = console;
    console.warn = () => {}; console.info = () => {};
    try {
        listeners.webglcontextlost.forEach((fn) => fn({ preventDefault: () => { prevented = true; } }));
        assert.equal(prevented, true, 'preventDefault() is what lets the browser restore the context');
        assert.equal(r.isContextLost, true);
        assert.equal(r.isRunning, false, 'the loop stops on loss');
        assert.equal(r.meshVao, null, 'dead GL handles are dropped');
        r.start();
        assert.equal(frames, 1, 'no frame is drawn on a lost context');

        listeners.webglcontextrestored.forEach((fn) => fn());
    } finally {
        console.warn = warn; console.info = info;
    }
    assert.deepEqual(built, ['build'], 'programs and buffers are rebuilt on restore');
    assert.equal(r.isContextLost, false);
    assert.equal(r.isRunning, true, 'the loop resumes after restore');
    assert.equal(frames, 2);
    assert.equal(r.capabilities.initialized, true);

    r.destroy();
    assert.equal((listeners.webglcontextlost ?? []).length, 0, 'destroy() removes the context listeners');
});

// --- 7. UI helpers ------------------------------------------------------------------

await test('UI helpers', async () => {
    const option = (value) => ({ value: String(value), disabled: false, title: '', textContent: `${value}³` });
    const select = { options: [option(32), option(48), option(64)] };
    assert.deepEqual(applyVoxelDimCapabilities(select, pendingCapabilities('webgpu')), [], 'nothing is disabled before the device is known');
    const { limits, shortfalls } = negotiateLimits(reducedAdapter);
    const caps = webgpuCapabilities({ limits, shortfalls });
    assert.deepEqual(applyVoxelDimCapabilities(select, caps), [64]);
    assert.deepEqual(select.options.map((o) => o.disabled), [false, false, true], 'the UI disables 64³');
    assert.match(select.options[2].title, /maxStorageBufferBindingSize/);
    assert.match(select.options[2].textContent, /unavailable on this GPU/);
    applyVoxelDimCapabilities(select, caps);
    assert.equal(select.options[2].textContent.match(/unavailable/g).length, 1, 'idempotent');

    const text = describeGpuDiagnostics({ capabilities: caps, getFrameTimings: () => ({ gpuTimestamps: false, cpuFrameMs: 16.7 }) });
    assert.match(text, /fields\s+32³ 48³/);
    assert.match(text, /maxStorageBufferBindingSize 8388608 < 12582912/);
    assert.match(describeGpuDiagnostics({ capabilities: pendingCapabilities('webgpu') }), /initialising/);
});
