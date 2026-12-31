// @ts-check
import { vertexShader, fragmentShader, cortexDepthFragmentShader, computeShader, somaVertexShader, somaFragmentShader, sparkVertexShader, sparkFragmentShader, postVertexShader, postFragmentShader, pointCloudVertexShader, pointCloudFragmentShader } from '../shaders.js';
import { fiberVertexShader, fiberFragmentShader } from '../shaders/fiber.js';
import { RENDER_UNIFORM_BUFFER_SIZE, COMPUTE_UNIFORM_BUFFER_SIZE } from './constants.js';
import { immuneVertexShader, immuneFragmentShader } from '../shaders/immune.js';
import { createCheckedPipeline, createCheckedShaderModule } from './shader-diagnostics.js';
import { HDR_CANVAS_FORMAT, configureCanvas, detectHdrOutput } from './gpu-context.js';
import { createImmunePool, IMMUNE_STRIDE } from '../immune-particles.js';
import { COMPUTE_UNIFORM_BYTE_SIZE } from '../shaders/uniform-layout.js';
import { fiberAffinityByteLengthFor, tensorByteLengthFor } from '../voxel-dim.js';

/** Additive blending: sparks, somas, fibers, particles. */
const ADDITIVE_BLEND = {
    color: { srcFactor: 'src-alpha', dstFactor: 'one', operation: 'add' },
    alpha: { srcFactor: 'one', dstFactor: 'one', operation: 'add' }
};

/** Straight alpha blending: the translucent cortex mesh. */
const ALPHA_BLEND = {
    color: { srcFactor: 'src-alpha', dstFactor: 'one-minus-src-alpha', operation: 'add' },
    alpha: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha', operation: 'add' }
};

/** @type {GPUVertexBufferLayout[]} Position, and the normal padded to match the shared shader. */
const MESH_BUFFERS = [
    { arrayStride: 12, attributes: [{ shaderLocation: 0, offset: 0, format: 'float32x3' }] },
    { arrayStride: 16, attributes: [{ shaderLocation: 1, offset: 0, format: 'float32x4' }] },
];

export function applyPipelineMethods(Target) {
    /**
     * [Field Resolution] Creates the buffers whose size is a function of
     * `voxelCount`. Split out of initVolumetricResources() so setVoxelDim()
     * can rebuild exactly these — the uniform buffers below are dim-independent
     * and must survive a resolution change.
     */
    Target.prototype.createTensorStorageBuffers = function() {
        // VOXEL DATA
        // [Neuro-Weaver] 3D Texture Evolution: Flattened storage buffer for volumetric data
        this.voxelBufferSize = this.voxelCount;

        // Create Storage Buffer for Tensor Data (Read/Write in Compute, Read-Only in Vertex)
        this.tensorBuffer = this.device.createBuffer({
    size: tensorByteLengthFor(this.voxelDim),
    usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC
        });

        // [Tensor Physics] The next step's destination. docs/tensor-physics.md
        // §6: source and destination never alias — the shader used to step
        // tensorBuffer in place, so neighbour reads raced with neighbour writes.
        // A step swaps the two handles (field-pass.js), so tensorBuffer is always
        // the newest field; both therefore need the same usage.
        this.tensorScratchBuffer = this.device.createBuffer({
    size: tensorByteLengthFor(this.voxelDim),
    usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC
        });

        this.aiTensorBuffer = this.device.createBuffer({
    size: tensorByteLengthFor(this.voxelDim),
    usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST
        });
        // Initialize with zeros
        this.device.queue.writeBuffer(this.aiTensorBuffer, 0, new Float32Array(this.voxelCount));

        // [V3.2] Fiber Affinity Buffer: 3 vec4s per voxel (xyz=dir, w=weight) from actual bundles
        this.fiberDirectionBuffer = this.device.createBuffer({
    size: fiberAffinityByteLengthFor(this.voxelDim),
    usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST
        });

        // [Anatomy] §3.1 One region label per voxel (r8uint 3D texture),
        // uploaded from this.regionAtlas, which setVoxelDim() has already
        // brought to the new dim. See brain-renderer/region-atlas.js.
        this.createRegionLabelTexture();
    };

    Target.prototype.initVolumetricResources = function() {
        this.createTensorStorageBuffers();

        // Named-pathway state is deliberately separate from the shared render
        // uniform contract: two aligned vec4 blocks (control + transmitter color).
        this.pathwayStateBuffer = this.device.createBuffer({
    size: 32,
    usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST
        });
        this.updatePathwayStateBuffer();

        // Render uniforms. The size comes from the generated layout in
        // src/shaders/uniform-layout.js via constants.js (struct size rounded
        // up to the 256-byte uniform binding alignment) — never hardcode it.
        this.uniformBuffer = this.device.createBuffer({
    size: RENDER_UNIFORM_BUFFER_SIZE,
    usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST
        });
        this.avatarAUniformBuffer = this.device.createBuffer({
    size: RENDER_UNIFORM_BUFFER_SIZE,
    usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST
        });
        this.partnerUniformBuffer = this.device.createBuffer({
    size: RENDER_UNIFORM_BUFFER_SIZE,
    usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST
        });

        // [Sim Clock] A ring of TensorParams slots, one per substep.
        this.computeUniformBuffer = this.device.createBuffer({
    size: COMPUTE_UNIFORM_BUFFER_SIZE,
    usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST
        });

        // [Anatomy] §3.1 The region table (dim-independent).
        this.createRegionTableBuffer();
    };

    Target.prototype.uploadFiberDirections = function(geometry) {
        const data = geometry.getFiberAffinityData();
        if (data && data.byteLength === fiberAffinityByteLengthFor(this.voxelDim)) {
    this.device.queue.writeBuffer(this.fiberDirectionBuffer, 0, data);
    // [Tensor Physics] Kept so the WASM engine can be given the same tract
    // geometry the compute shader reads. Without it the C++ field diffuses
    // isotropically, which is a different simulation, not a faster one.
    this._fiberAffinityData = data;
    if (this.wasmEngine?.available) this.wasmEngine.setFiberAffinities(data);
        }
    };

    Target.prototype.initSomaResources = function(geometry) {
        const somaInstances = geometry.getSomaInstanceData();
        this.somaInstanceBuffer = this.createBuffer(somaInstances, GPUBufferUsage.VERTEX);
        this.somaInstanceCount = somaInstances.length / 9;

        // Create a simple low-poly sphere (Icosahedron) for the instance geometry
        const X = 0.5257311121191336;
        const Z = 0.8506508083520399;
        const N = 0.0;

        const icoVerts = new Float32Array([
    -X,N,Z, X,N,Z, -X,N,-Z, X,N,-Z,
    N,Z,X, N,Z,-X, N,-Z,X, N,-Z,-X,
    Z,X,N, -Z,X,N, Z,-X,N, -Z,-X,N
        ]);

        const icoIndices = new Uint16Array([
    0,4,1, 0,9,4, 9,5,4, 4,5,8, 4,8,1,
    8,10,1, 8,3,10, 5,3,8, 5,2,3, 2,7,3,
    7,10,3, 7,6,10, 7,11,6, 11,0,6, 0,1,6,
    6,1,10, 9,0,11, 9,11,2, 9,2,5, 7,2,11
        ]);

        this.somaVertexBuffer = this.createBuffer(icoVerts, GPUBufferUsage.VERTEX);
        this.somaIndexBuffer = this.createBuffer(icoIndices, GPUBufferUsage.INDEX);
        this.somaIndexCount = icoIndices.length;

        // [V3.1] Dense point-cloud instances
        const pointCloudData = geometry.getPointCloudData();
        this.pointCloudInstanceBuffer = this.createBuffer(pointCloudData, GPUBufferUsage.VERTEX);
        this.pointCloudInstanceCount = pointCloudData.length / 8;

        this.pointCloudQuadBuffer = this.createBuffer(new Float32Array([
    -1.0, -1.0,
     1.0, -1.0,
    -1.0,  1.0,
    -1.0,  1.0,
     1.0, -1.0,
     1.0,  1.0
        ]), GPUBufferUsage.VERTEX);
    };

    Target.prototype.initSparkResources = function(geometry) {
        const sparkSources = geometry.getSparkSourceData();
        this.sparkInstanceBuffer = this.createBuffer(sparkSources, GPUBufferUsage.VERTEX);
        this.sparkInstanceCount = sparkSources.length / 12;

        this.sparkQuadBuffer = this.createBuffer(new Float32Array([
    -1.0, -1.0,
     1.0, -1.0,
    -1.0,  1.0,
    -1.0,  1.0,
     1.0, -1.0,
     1.0,  1.0
        ]), GPUBufferUsage.VERTEX);
    };

    // [Phase 6] Immune cell migration particles.
    // The pool is allocated once (2k cap) and recycled; the GPU buffer is only
    // rewritten when a surge is seeded or cleared, so idle frames cost nothing
    // beyond the draw call (which is itself skipped when immuneActivity is 0).
    Target.prototype.initImmuneResources = function() {
        if (!this.immunePool) {
    this.immunePool = createImmunePool();
        }
        this.immuneInstanceCount = this.immunePool.capacity;
        this.immuneInstanceBuffer = this.device.createBuffer({
    size: Math.max(IMMUNE_STRIDE * 4, this.immunePool.data.byteLength),
    usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST
        });
        this.uploadImmunePool();

        this.immuneQuadBuffer = this.createBuffer(new Float32Array([
    -1.0, -1.0,
     1.0, -1.0,
    -1.0,  1.0,
    -1.0,  1.0,
     1.0, -1.0,
     1.0,  1.0
        ]), GPUBufferUsage.VERTEX);
    };

    Target.prototype.uploadImmunePool = function() {
        if (!this.device || !this.immuneInstanceBuffer || !this.immunePool) return;
        this.device.queue.writeBuffer(this.immuneInstanceBuffer, 0, this.immunePool.data);
        this.immunePool.dirty = false;
    };

    // --- Pipelines ----------------------------------------------------------
    //
    // [Async Pipelines] Every pipeline is compiled with create*PipelineAsync()
    // inside a validation error scope (shader-diagnostics.js), in groups:
    //
    //   core        mesh, coarse-field compute, post — awaited by initialize(),
    //               since frame 1 draws all three
    //   connectome  fibers, point cloud, somas, sparks, immune streams —
    //               compiled on the first Connectome frame
    //   synaptix    the two-cortex bridges — on the first multi-brain frame
    //   clipmap     brick step/restrict/correct — started by initClipmap() and
    //               left to finish in the background; the brick stays off until
    //               it does
    //   patch       the cortical patch — on the first frame that wants it
    //   cortex      depth of a loaded cortex — on the first frame that draws one
    //
    // A group's pipelines are assigned to the renderer together, only once all
    // of them exist, so a draw never sees half a group. While a lazily-built
    // group compiles, its draws are skipped and getPipelineStatus() / the
    // 'neuroweaver:pipelines' canvas event report it (the UI shows
    // "Compiling shaders…"). Nothing here blocks the main thread on a driver
    // compile, which the synchronous create*Pipeline() calls used to do on
    // the first frame and on every first style switch.
    //
    // Device-loss recovery needs no synchronous path: reinitialize() is
    // already async and simply re-runs initialize(), which resets the groups.

    /** @type {Record<string, string>} group → builder method. */
    const PIPELINE_GROUP_BUILDERS = {
        core: 'buildCorePipelines',
        connectome: 'buildConnectomePipelines',
        synaptix: 'buildSynaptiXPipelines',
        clipmap: 'buildClipmapPipelines',
        patch: 'buildPatchPipelines',
        cortex: 'buildCortexPipelines',
        telemetry: 'buildTelemetryPipelines',
    };

    /** Groups whose pipelines render into the scene target (rebuilt when its format changes). */
    const SCENE_FORMAT_GROUPS = ['connectome', 'synaptix', 'patch', 'cortex'];

    /**
     * A labelled shader module; compilation messages are checked in dev builds
     * and with `?gpuDebug` (shader-diagnostics.js), and reported to
     * recordShaderDiagnostics().
     * @param {string} label - '<file>.js:<export>'
     * @param {string} code
     */
    Target.prototype.shaderModule = function(label, code) {
        return createCheckedShaderModule(this.device, label, code, {
            onDiagnostics: (diagnostics) => this.recordShaderDiagnostics(diagnostics),
        });
    };

    /**
     * Keep the latest shader messages for the diagnostics panel and announce
     * them on the canvas ('neuroweaver:shader-diagnostics').
     * @param {import('./shader-diagnostics.js').ShaderDiagnostic[]} diagnostics
     */
    Target.prototype.recordShaderDiagnostics = function(diagnostics) {
        this.shaderDiagnostics = [...(this.shaderDiagnostics || []), ...diagnostics].slice(-50);
        this.canvas?.dispatchEvent?.(new CustomEvent('neuroweaver:shader-diagnostics', { detail: diagnostics }));
    };

    /** Forget every pipeline group (new device, or dispose()). */
    Target.prototype.resetPipelineGroups = function() {
        /** @type {Map<string, {name: string, state: 'pending'|'ready'|'failed', error: string|null, ms: number, promise: Promise<boolean>}>} */
        this._pipelineGroups = new Map();
    };

    /**
     * Start compiling a group (idempotent) and resolve to whether it is ready.
     * Results that arrive after the device or the group was replaced (device
     * loss, an HDR format switch) are dropped.
     * @param {string} name
     * @returns {Promise<boolean>}
     */
    Target.prototype.loadPipelineGroup = function(name) {
        if (!this._pipelineGroups) this.resetPipelineGroups();
        const existing = this._pipelineGroups.get(name);
        if (existing) return existing.promise;
        const builder = PIPELINE_GROUP_BUILDERS[name];
        if (!builder) return Promise.reject(new Error(`Unknown pipeline group '${name}'`));
        const device = this.device;
        const started = performance.now();
        const group = { name, state: /** @type {'pending'|'ready'|'failed'} */ ('pending'), error: /** @type {string|null} */ (null), ms: 0, promise: Promise.resolve(false) };
        this._pipelineGroups.set(name, group);
        const current = () => this.device === device && this._pipelineGroups?.get(name) === group;
        group.promise = Promise.resolve()
            .then(() => this[builder]())
            .then((pipelines) => {
                if (!current()) return false;
                Object.assign(this, pipelines);
                group.state = 'ready';
                group.ms = performance.now() - started;
                this.onPipelineGroupSettled(name, null);
                this.emitPipelineStatus();
                return true;
            }, (err) => {
                if (!current()) return false;
                group.state = 'failed';
                group.error = err?.message ?? String(err);
                group.ms = performance.now() - started;
                console.error(`[WebGPU] Pipeline group '${name}' failed:`, err);
                this.lastGPUError = err;
                this.onPipelineGroupSettled(name, err);
                this.emitPipelineStatus();
                return false;
            });
        this.emitPipelineStatus();
        return group.promise;
    };

    /**
     * True if `name` is ready; otherwise starts it (once) and returns false so
     * the caller skips this frame's draws for it.
     * @param {string} name
     */
    Target.prototype.ensurePipelineGroup = function(name) {
        const group = this._pipelineGroups?.get(name);
        if (group) return group.state === 'ready';
        if (this.device) this.loadPipelineGroup(name);
        return false;
    };

    /**
     * Per-group hook once a group is ready (err null) or has failed.
     * @param {string} name
     * @param {unknown} err
     */
    Target.prototype.onPipelineGroupSettled = function(name, err) {
        if (name === 'clipmap' && this.clipmap) {
            if (err) this.clipmap.setSupported(false, `brick pipelines failed: ${/** @type {any} */ (err)?.message ?? err}`);
            else this.clipmap.setSupported(true);
        }
    };

    /** WebGPU extension: pipeline-compilation status for the UI and diagnostics. */
    Target.prototype.getPipelineStatus = function() {
        const groups = [...(this._pipelineGroups?.values() ?? [])];
        return {
            compiling: groups.filter((g) => g.state === 'pending').map((g) => g.name),
            ready: groups.filter((g) => g.state === 'ready').map((g) => ({ name: g.name, ms: Math.round(g.ms) })),
            failed: groups.filter((g) => g.state === 'failed').map((g) => ({ name: g.name, error: g.error })),
            sceneFormat: this.sceneFormat ?? null,
            canvasFormat: this.canvasFormat ?? null,
            hdrOutput: Boolean(this.hdrOutput),
        };
    };

    Target.prototype.emitPipelineStatus = function() {
        this.canvas?.dispatchEvent?.(new CustomEvent('neuroweaver:pipelines', { detail: this.getPipelineStatus() }));
    };

    /**
     * Drop groups whose pipelines target the scene format; they rebuild on
     * next use. Their old pipelines stay assigned but are never drawn, because
     * ensurePipelineGroup() reports them not ready.
     */
    Target.prototype.invalidateSceneFormatGroups = function() {
        for (const name of SCENE_FORMAT_GROUPS) this._pipelineGroups?.delete(name);
        this.emitPipelineStatus();
    };

    /**
     * Additive-blend render pipeline over the shared render bind group layout:
     * the common shape of every instanced scene draw.
     * @param {string} label
     * @param {{vs: [string, string], fs: [string, string], vsEntry?: string, buffers: any[], cullMode?: GPUCullMode, depthWrite?: boolean, depthBias?: number, writeMask?: number, blend?: any, topology?: GPUPrimitiveTopology}} spec
     * @param {GPUTextureFormat} format
     */
    Target.prototype.buildScenePipeline = async function(label, spec, format) {
        const [vsModule, fsModule] = await Promise.all([this.shaderModule(...spec.vs), this.shaderModule(...spec.fs)]);
        return createCheckedPipeline(this.device, 'render', label, () => ({
            layout: this.device.createPipelineLayout({ bindGroupLayouts: [this.renderBindGroupLayout] }),
            vertex: { module: vsModule, entryPoint: spec.vsEntry ?? 'main', buffers: spec.buffers },
            fragment: { module: fsModule, entryPoint: 'main', targets: [{ format, blend: spec.blend ?? ADDITIVE_BLEND, writeMask: spec.writeMask ?? GPUColorWrite.ALL }] },
            primitive: { topology: spec.topology ?? 'triangle-list', cullMode: spec.cullMode ?? 'none' },
            depthStencil: { depthWriteEnabled: spec.depthWrite ?? false, depthCompare: 'less', depthBias: spec.depthBias ?? 0, format: 'depth32float' }
        }));
    };

    /** Solid cortex mesh (Organic / Cyber / Heatmap / SynaptiX). */
    Target.prototype.buildMeshPipeline = function(format) {
        return this.buildScenePipeline('mesh', {
            vs: ['mesh.js:vertexShader', vertexShader],
            fs: ['mesh.js:fragmentShader', fragmentShader],
            buffers: MESH_BUFFERS,
            blend: ALPHA_BLEND,
        }, format);
    };

    /**
     * Group 'cortex': depth only, a hair behind the surface, so that the mesh
     * pipeline's 'less' then passes on the nearest layer and nothing under it.
     */
    Target.prototype.buildCortexPipelines = async function() {
        return {
            cortexDepthPipeline: await this.buildScenePipeline('cortex-depth', {
                vs: ['mesh.js:vertexShader', vertexShader],
                fs: ['mesh.js:cortexDepthFragmentShader', cortexDepthFragmentShader],
                buffers: MESH_BUFFERS,
                depthWrite: true,
                depthBias: 16,
                writeMask: 0,
            }, this.sceneFormat),
        };
    };

    /**
     * Draw the brain surface with the bind group that is set. The folds of a
     * loaded cortex overlap: without the depth pass they blend in file order.
     * @param {GPURenderPassEncoder} pass
     */
    Target.prototype.drawSurface = function(pass) {
        pass.setVertexBuffer(0, this.vertexBuffer);
        pass.setVertexBuffer(1, this.normalBuffer);
        pass.setIndexBuffer(this.indexBuffer, 'uint32');
        if (this.cortexMesh && this.ensurePipelineGroup('cortex')) {
            pass.setPipeline(this.cortexDepthPipeline);
            pass.drawIndexed(this.indexCount);
        }
        pass.setPipeline(this.pipeline);
        pass.drawIndexed(this.indexCount);
    };

    /**
     * Post-processing to the swap chain. `HDR_OUTPUT` is a WGSL override: off,
     * the shader clamps to [0, 1] (what an 8-bit swap chain did implicitly);
     * on, values above 1.0 pass through to an extended-range canvas.
     * @param {GPUTextureFormat} format - The canvas format.
     * @param {boolean} hdr
     */
    Target.prototype.buildPostPipeline = async function(format, hdr) {
        const [vsModule, fsModule] = await Promise.all([
            this.shaderModule('post-fx.js:postVertexShader', postVertexShader),
            this.shaderModule('post-fx.js:postFragmentShader', postFragmentShader),
        ]);
        return createCheckedPipeline(this.device, 'render', hdr ? 'post-hdr' : 'post', () => ({
            layout: this.device.createPipelineLayout({ bindGroupLayouts: [this.postBindGroupLayout] }),
            vertex: { module: vsModule, entryPoint: 'main' },
            fragment: { module: fsModule, entryPoint: 'main', targets: [{ format }], constants: { HDR_OUTPUT: hdr ? 1 : 0 } },
            primitive: { topology: 'triangle-list' }
        }));
    };

    /** Coarse-field compute pipeline (docs/tensor-physics.md §6). */
    Target.prototype.buildComputePipeline = async function() {
        const module = await this.shaderModule('volumetric-compute.js:computeShader', computeShader);
        return createCheckedPipeline(this.device, 'compute', 'field-step', () => ({
            layout: this.device.createPipelineLayout({ bindGroupLayouts: [this.computeBindGroupLayout] }),
            compute: { module, entryPoint: 'main' }
        }));
    };

    /** Group 'core': everything frame 1 draws. */
    Target.prototype.buildCorePipelines = async function() {
        const [pipeline, computePipeline, postPipeline] = await Promise.all([
            this.buildMeshPipeline(this.sceneFormat),
            this.buildComputePipeline(),
            this.buildPostPipeline(this.canvasFormat, Boolean(this.hdrOutput)),
        ]);
        return { pipeline, computePipeline, postPipeline };
    };

    /** Group 'connectome': the Connectome style's instanced draws. */
    Target.prototype.buildConnectomePipelines = async function() {
        const format = this.sceneFormat;
        const [fiberPipeline, pointCloudPipeline, somaPipeline, sparkPipeline, immunePipeline] = await Promise.all([
            this.buildScenePipeline('fibers', {
                vs: ['fiber.js:fiberVertexShader', fiberVertexShader],
                fs: ['fiber.js:fiberFragmentShader', fiberFragmentShader],
                buffers: [
                    { arrayStride: 12, attributes: [{ shaderLocation: 0, offset: 0, format: 'float32x3' }] },
                    { arrayStride: 16, attributes: [{ shaderLocation: 1, offset: 0, format: 'float32x4' }] },
                    { arrayStride: 16, attributes: [{ shaderLocation: 2, offset: 0, format: 'float32x4' }] },
                    {
                        arrayStride: 24,
                        attributes: [
                            { shaderLocation: 3, offset: 0, format: 'float32x3' },
                            { shaderLocation: 4, offset: 12, format: 'float32x3' }
                        ]
                    },
                    { arrayStride: 16, attributes: [{ shaderLocation: 5, offset: 0, format: 'float32x4' }] }
                ],
                depthWrite: true,
            }, format),
            // [V3.1] Dense point-cloud instances.
            this.buildScenePipeline('point-cloud', {
                vs: ['pointcloud-render.js:pointCloudVertexShader', pointCloudVertexShader],
                fs: ['pointcloud-render.js:pointCloudFragmentShader', pointCloudFragmentShader],
                buffers: [
                    { arrayStride: 8, attributes: [{ shaderLocation: 0, offset: 0, format: 'float32x2' }] },
                    {
                        arrayStride: 32,
                        stepMode: 'instance',
                        attributes: [
                            { shaderLocation: 1, offset: 0, format: 'float32x3' },
                            { shaderLocation: 2, offset: 12, format: 'float32x4' }
                        ]
                    }
                ],
            }, format),
            // [V3.1] Instanced icosahedron somas.
            this.buildScenePipeline('somas', {
                vs: ['soma-render.js:somaVertexShader', somaVertexShader],
                fs: ['soma-render.js:somaFragmentShader', somaFragmentShader],
                vsEntry: 'main_soma',
                buffers: [
                    // 1. Mesh Geometry (Icosahedron)
                    { arrayStride: 12, attributes: [{ shaderLocation: 0, offset: 0, format: 'float32x3' }] },
                    // 2. Instance Data: [pos(3), meta(4), shape(2)]
                    { arrayStride: 36, stepMode: 'instance', attributes: [
                        { shaderLocation: 1, offset: 0, format: 'float32x3' },
                        { shaderLocation: 2, offset: 12, format: 'float32x4' },
                        { shaderLocation: 3, offset: 28, format: 'float32x2' }
                    ]}
                ],
                cullMode: 'back',
                depthWrite: true,
            }, format),
            // Emissive sparks / vesicles.
            this.buildScenePipeline('sparks', {
                vs: ['spark-render.js:sparkVertexShader', sparkVertexShader],
                fs: ['spark-render.js:sparkFragmentShader', sparkFragmentShader],
                buffers: [
                    { arrayStride: 8, attributes: [{ shaderLocation: 0, offset: 0, format: 'float32x2' }] },
                    {
                        arrayStride: 48,
                        stepMode: 'instance',
                        attributes: [
                            { shaderLocation: 1, offset: 0, format: 'float32x4' },
                            { shaderLocation: 2, offset: 16, format: 'float32x4' },
                            { shaderLocation: 3, offset: 32, format: 'float32x4' }
                        ]
                    }
                ],
            }, format),
            // [Phase 6] Immune cell migration particles.
            this.buildScenePipeline('immune', {
                vs: ['immune.js:immuneVertexShader', immuneVertexShader],
                fs: ['immune.js:immuneFragmentShader', immuneFragmentShader],
                buffers: [
                    { arrayStride: 8, attributes: [{ shaderLocation: 0, offset: 0, format: 'float32x2' }] },
                    {
                        arrayStride: IMMUNE_STRIDE * 4,
                        stepMode: 'instance',
                        attributes: [
                            { shaderLocation: 1, offset: 0, format: 'float32x4' },  // origin + stagger
                            { shaderLocation: 2, offset: 16, format: 'float32x4' }, // target + spawnTime
                            { shaderLocation: 3, offset: 32, format: 'float32x4' }, // control + seed
                            { shaderLocation: 4, offset: 48, format: 'float32x4' }  // speed, intensity, pad
                        ]
                    }
                ],
            }, format),
        ]);
        return { fiberPipeline, pointCloudPipeline, somaPipeline, sparkPipeline, immunePipeline };
    };

    /** [Field Resolution] (Re)creates the compute bind group; see createRenderBindGroups(). */
    Target.prototype.createComputeBindGroup = function() {
        this.createFieldBindGroup('computeBindGroup', (field, next) => this.device.createBindGroup({
    layout: this.computeBindGroupLayout,
    entries: [{ binding: 0, resource: { buffer: field } },
              { binding: 1, resource: { buffer: this.computeUniformBuffer, size: COMPUTE_UNIFORM_BYTE_SIZE } },
              { binding: 2, resource: { buffer: this.fiberDirectionBuffer } },
              { binding: 3, resource: { buffer: this.aiTensorBuffer } },
              { binding: 4, resource: { buffer: next } },
              // [Anatomy] §3.1 region atlas
              { binding: 5, resource: this.regionLabelTexture.createView() },
              { binding: 6, resource: { buffer: this.regionTableBuffer } }]
        }));
    };

    /**
     * Compute bind group layout + bind group for anisotropic diffusion. The
     * pipeline itself is in the 'core' group (buildComputePipeline()).
     * [Field Resolution] Layout kept on `this` so setVoxelDim() can rebuild
     * the bind group against resized buffers without rebuilding the pipeline.
     */
    Target.prototype.initComputeResources = function() {
        this.computeBindGroupLayout = this.device.createBindGroupLayout({
     label: 'field-step',
     entries: [{ binding: 0, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'read-only-storage' } },
               // One TensorParams slot per substep (field-pass.js).
               { binding: 1, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'uniform', hasDynamicOffset: true } },
               { binding: 2, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'read-only-storage' } },
               { binding: 3, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'read-only-storage' } },
               { binding: 4, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'storage' } },
               // [Anatomy] §3.1 region atlas: labels + table. A texture and a
               // uniform, not storage — binding 4 is already the 4th storage
               // buffer of the stage (the compatibility-mode maximum).
               { binding: 5, visibility: GPUShaderStage.COMPUTE, texture: { sampleType: 'uint', viewDimension: '3d' } },
               { binding: 6, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'uniform' } }]
        });
        this.createComputeBindGroup();
    };

    /**
     * [Phase 7] Post-processing bind group layout + sampler. Explicit rather
     * than 'auto' so the bind group outlives a post pipeline rebuild (an
     * 'auto' layout belongs to one pipeline, and the HDR toggle swaps it).
     */
    Target.prototype.initPostResources = function() {
        this.postBindGroupLayout = this.device.createBindGroupLayout({
    label: 'post',
    entries: [
        { binding: 0, visibility: GPUShaderStage.FRAGMENT, buffer: { type: 'uniform' } },
        { binding: 1, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'float' } },
        { binding: 2, visibility: GPUShaderStage.FRAGMENT, sampler: { type: 'filtering' } },
        { binding: 3, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'depth' } }
    ]
        });
        this.sampler = this.device.createSampler({
    magFilter: 'linear',
    minFilter: 'linear',
        });
    };

    Target.prototype.createRenderTarget = function(width, height) {
        if (this.renderTarget) this.renderTarget.destroy();

        // The scene renders here at sceneFormat (the canvas format in SDR,
        // rgba16float with HDR output so bright additive passes are not
        // clipped before post), then post samples it into the swap chain.
        this.renderTarget = this.device.createTexture({
    label: 'scene-target',
    size: [width, height],
    format: this.sceneFormat,
    usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING
        });

        // Recreate Bind Group
        this.postBindGroup = this.device.createBindGroup({
    layout: this.postBindGroupLayout,
    entries: [
        { binding: 0, resource: { buffer: this.uniformBuffer } },
        { binding: 1, resource: this.renderTarget.createView() },
        { binding: 2, resource: this.sampler },
        { binding: 3, resource: this.depthTexture.createView() }
    ]
        });
    };

    /**
     * WebGPU extension: switch the canvas between SDR (default) and
     * extended-range HDR output (docs/webgl-fallback.md → HDR output).
     *
     * The new format's always-on pipelines (mesh, post) are compiled *before*
     * anything is switched, so the frame keeps rendering in the old format
     * until the new one is whole. Format-dependent lazy groups are dropped
     * and recompile on next use. Resolves false when HDR is unavailable (API
     * or display), or the device went away mid-switch.
     * @param {boolean} enabled
     * @returns {Promise<boolean>}
     */
    Target.prototype.setHdrOutput = async function(enabled) {
        const hdr = Boolean(enabled);
        if (!this.device || !this.context) return false;
        if (hdr === Boolean(this.hdrOutput)) return true;
        if (hdr) {
            const live = detectHdrOutput(this.context);
            if (!live.api || !live.display) return false;
        }
        const device = this.device;
        const format = hdr ? HDR_CANVAS_FORMAT : navigator.gpu.getPreferredCanvasFormat();
        const [pipeline, postPipeline] = await Promise.all([
            this.buildMeshPipeline(format),
            this.buildPostPipeline(format, hdr),
        ]);
        if (device !== this.device || !this.context) return false;
        configureCanvas(this.context, device, { hdr });
        this.hdrOutput = hdr;
        this.sceneFormat = format;
        this.canvasFormat = format;
        this.pipeline = pipeline;
        this.postPipeline = postPipeline;
        this.invalidateSceneFormatGroups();
        this.createRenderTarget(Math.max(1, this.canvas.width), Math.max(1, this.canvas.height));
        this.emitPipelineStatus();
        return true;
    };

    Target.prototype.createBuffer = function(data, usage) {
        const buffer = this.device.createBuffer({ size: data.byteLength, usage: usage | GPUBufferUsage.COPY_DST });
        this.device.queue.writeBuffer(buffer, 0, data);
        return buffer;
    };

}
