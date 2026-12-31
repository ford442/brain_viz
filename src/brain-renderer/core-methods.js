// @ts-check
import { createGPUContext, configureCanvas, destroyGPUResources, GPUTimer } from './gpu-context.js';
import { pendingCapabilities } from '../renderer-capabilities.js';
import { attachOrbitInput } from '../camera-orbit-input.js';

export function applyCoreMethods(Target) {
    /**
     * Canvas orbit/zoom input. Every listener carries one AbortController's
     * signal, aborted by destroy() (and by a repeat call here), so a renderer
     * that is discarded — e.g. a failed WebGPU init the factory falls back
     * from — stops handling input on the shared canvas.
     */
    Target.prototype.setupInputHandlers = function() {
        if (this._inputAbort) this._inputAbort.abort();
        this._inputAbort = new AbortController();
        const { signal } = this._inputAbort;
        // Drag / wheel / pinch: shared with the WebGL backend (src/camera-orbit-input.js).
        attachOrbitInput(this, this.canvas, signal);
    };

    /**
     * Permanently tear the renderer down: stop the loop, remove its canvas
     * listeners and free every GPU object. Idempotent. Not reinitialize()'s
     * path — that keeps the listeners and calls dispose() only.
     * @type {import('../renderer-contract.js').BrainRendererFacade['destroy']}
     */
    Target.prototype.destroy = function() {
        if (this.isDestroyed) return;
        this.isDestroyed = true;
        this.isRunning = false;
        if (this._inputAbort) { this._inputAbort.abort(); this._inputAbort = null; }
        this.dispose();
        // Its Worker (and SharedArrayBuffer) would outlive the renderer. Not in
        // dispose(): a device-loss recovery keeps the engine and its field.
        this.wasmMode = false;
        this.wasmEngine?.dispose?.();
    };

    // Camera contract (must stay behaviourally identical to the WebGL2 fallback in
    // src/brain-renderer-webgl.js): write the *target* camera state so the render
    // loop's smoothing drives the transition. Routines, the XR viewpoint presets
    // and the reactivity router all depend on this — an empty body silently
    // disables every cinematic camera move on the primary renderer.
    /** @type {import('../renderer-contract.js').BrainRendererFacade['setCameraParams']} */
    Target.prototype.setCameraParams = function({ rotation, zoom, fov } = {}) {
        if (rotation) {
            if (rotation.x !== undefined) this.targetRotation.x = rotation.x;
            if (rotation.y !== undefined) this.targetRotation.y = rotation.y;
        }
        if (zoom !== undefined) {
            this.targetZoom = Math.max(2, Math.min(10, zoom));
        }
        if (fov !== undefined) {
            this.targetFov = Math.max(0.1, Math.min(Math.PI - 0.1, fov));
        }
    };

    Target.prototype.initialize = async function() {
        // All adapter/device/canvas options live in ./gpu-context.js.
        const gpu = await createGPUContext({
            canvas: this.canvas,
            onDeviceLost: (info, device) => this.handleDeviceLost(info, device),
            onUncapturedError: (error) => {
                this.lastGPUError = error;
            }
        });
        this.adapter = gpu.adapter;
        this.device = gpu.device;
        this.context = gpu.context;
        this.gpuFeatures = gpu.features;
        this.isContextLost = false;
        // [Capabilities] Frozen; replaced (never mutated) on reinitialize().
        this.capabilities = gpu.capabilities;
        // SDR on every (re)init: HDR output is opt-in (setHdrOutput()).
        this.hdrOutput = false;
        this.sceneFormat = gpu.format;
        this.canvasFormat = gpu.format;
        this.resetPipelineGroups();
        // GPU-time budget probe; a no-op when the adapter lacks 'timestamp-query'.
        this.gpuTimer = new GPUTimer(this.device, gpu.hasTimestampQuery);
        
        // Geometry
        const geometry = this.buildGeometry();
        
        // 1. Solid Mesh Buffers
        this.vertexBuffer = this.createBuffer(geometry.getVertexData(), GPUBufferUsage.VERTEX);
        this.normalBuffer = this.createBuffer(geometry.getNormalData(), GPUBufferUsage.VERTEX);
        this.indexBuffer = this.createBuffer(geometry.getIndexData(), GPUBufferUsage.INDEX);
        this.indexCount = geometry.getIndexCount();
        
        // 2. Fiber Line Buffers
        this.fiberBuffer = this.createBuffer(geometry.getFiberData(), GPUBufferUsage.VERTEX);
        this.fiberNormalBuffer = this.createBuffer(geometry.getFiberNormalData(), GPUBufferUsage.VERTEX);
        this.fiberMetaBuffer = this.createBuffer(geometry.getFiberDataWithMetadata(), GPUBufferUsage.VERTEX);
        this.fiberPathBuffer = this.createBuffer(geometry.getFiberPathData(), GPUBufferUsage.VERTEX);
        this.pathwayMetaBuffer = this.createBuffer(geometry.getPathwayMetadata(), GPUBufferUsage.VERTEX);
        this.pathwaySelections = geometry.getPathwaySelections();
        this.fiberVertexCount = geometry.getFiberVertexCount();
        
        // 3. Setup Resource Groups
        this.initSomaResources(geometry);
        this.initSparkResources(geometry);
        this.initImmuneResources();
        this.initVolumetricResources();
        this.uploadFiberDirections(geometry);
        // [Clipmap] Keep the geometry (centerlines + surface function) for the
        // fine brick's affinity bakes and the cortical patch; drop its upload
        // arrays, which are ~120 MB of JS heap nothing reads after this.
        this.adoptGeometry(geometry);
        
        // Bind Groups Layouts
        // [Field Resolution] Kept on `this` so setVoxelDim() can rebuild the
        // bind groups against freshly-sized storage buffers without rebuilding
        // every pipeline (the layout itself is dim-independent).
        this.renderBindGroupLayout = this.device.createBindGroupLayout({
    label: 'scene',
    entries: [
        { binding: 0, visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT, buffer: { type: 'uniform' } },
        { binding: 1, visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT, buffer: { type: 'read-only-storage' } },
        { binding: 2, visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT, buffer: { type: 'read-only-storage' } },
        { binding: 3, visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT, buffer: { type: 'read-only-storage' } },
        { binding: 4, visibility: GPUShaderStage.VERTEX, buffer: { type: 'uniform' } },
        // [Clipmap] Fine-brick render copy + its repeat sampler (BRICK_RENDER_HELPERS).
        { binding: 5, visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT, texture: { sampleType: 'float', viewDimension: '3d' } },
        { binding: 6, visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT, sampler: { type: 'filtering' } },
        // [Anatomy] §3.1 region atlas (REGION_ATLAS_HELPERS): the label texture and
        // the region table, read by the mesh and fiber vertex shaders.
        { binding: 7, visibility: GPUShaderStage.VERTEX, texture: { sampleType: 'uint', viewDimension: '3d' } },
        { binding: 8, visibility: GPUShaderStage.VERTEX, buffer: { type: 'uniform' } }
    ]
        });

        // [Clipmap] Brick textures and layouts; starts its pipelines compiling
        // in the background. Before the render bind groups: they bind the
        // brick render texture.
        this.initClipmap();
        
        // Create Bind Group for Rendering
        // Binding 0: Uniforms (MVP, Time, Style, etc.)
        // Binding 1: Volumetric Data (Read-Only Storage)
        this.createRenderBindGroups();
        this.initSynaptiXBridges();
        this.initComputeResources();
        this.initFieldStats();
        // [Phase 7] Post-Processing layout + sampler.
        this.initPostResources();

        // [Async Pipelines] Frame 1 needs the mesh, field-step and post
        // pipelines; they compile off the main thread, together. Connectome,
        // SynaptiX-bridge and cortical-patch pipelines compile on first use
        // (pipelines.js). A shader or descriptor error rejects here with the
        // pipeline's label, and the factory falls back to WebGL2 with it.
        const coreReady = await this.loadPipelineGroup('core');
        if (!coreReady) {
            const failed = this._pipelineGroups?.get('core');
            throw new Error(failed?.error || 'WebGPU core pipelines were not created (device lost during startup?)');
        }

        // Ensure canvas dimensions are valid before creating depth texture
        const width = Math.max(1, this.canvas.width);
        const height = Math.max(1, this.canvas.height);
        this.depthTexture = this.device.createTexture({ size: [width, height], format: 'depth32float', usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING });
        this.createRenderTarget(width, height);

        console.log("Renderer V2.6 Verified with Post-Processing");
    };

    /**
     * Free every GPU object this renderer owns. Safe to call more than once and
     * safe to call on an already-lost device (destroy() on a lost device is a
     * no-op, but the handles must still be dropped so nothing stale is bound
     * against a replacement device).
     */
    Target.prototype.dispose = function() {
        this.isRunning = false;
        if (this.gpuTimer) { this.gpuTimer.destroy(); this.gpuTimer = null; }
        // In-flight pipeline compiles resolve against a dead device; dropping
        // the groups makes their results stale (loadPipelineGroup()).
        this.resetPipelineGroups();
        destroyGPUResources(this);
        if (this.context && typeof this.context.unconfigure === 'function') {
            try { this.context.unconfigure(); } catch (e) { /* context already gone */ }
        }
        if (this.device && typeof this.device.destroy === 'function') {
            // Mark it retired first: its `lost` promise resolves with reason
            // 'destroyed' a task later, and that is our own call, not a loss.
            this._retiredDevices.add(this.device);
            try { this.device.destroy(); } catch (e) { /* already lost */ }
        }
        this.device = null;
        this.context = null;
        this.adapter = null;
        this.capabilities = pendingCapabilities('webgpu');
    };

    /**
     * Re-acquire the GPU after a device loss. Always disposes first so a
     * recovery cycle cannot leak a full set of buffers/textures.
     */
    Target.prototype.reinitialize = async function() {
        this.dispose();
        await this.initialize();
        // The field and the partner survive on the CPU side: put them back
        // instead of restarting from an empty volume.
        this.device.queue.writeBuffer(this.tensorBuffer, 0, this._lastHumanTensor);
        this.device.queue.writeBuffer(this.aiTensorBuffer, 0, this._lastAITensor);
        this._cpuFieldIsNewest = true;
        return this;
    };

    /**
     * Device-loss owner. Renderer-level concerns (stopping the loop, marking the
     * context lost, releasing GPU objects) are handled here; the UI/timeline
     * reaction is delegated to an optional callback installed by the app layer.
     * @param {GPUDeviceLostInfo} info
     * @param {GPUDevice} [device] The device that was lost; ignored when it is one dispose() retired.
     */
    Target.prototype.handleDeviceLost = function(info, device) {
        // A device dispose()/reinitialize() destroyed ourselves is not a loss.
        // Any other 'destroyed' (the browser tearing the device down, e.g. a
        // swap-chain failure) IS one — it used to be swallowed whenever the
        // loop was not running yet, leaving a blank canvas and no error card.
        if (device && this._retiredDevices.has(device)) return;
        this.isContextLost = true;
        this.isRunning = false;
        if (this.gpuTimer) { this.gpuTimer.enabled = false; this.gpuTimer = null; }
        console.warn(`[BrainRenderer] WebGPU device lost (${info?.reason || 'unknown'}): ${info?.message || ''}`);
        this.resetPipelineGroups();
        destroyGPUResources(this);
        if (typeof this.onDeviceLost === 'function') {
            try {
                this.onDeviceLost(info);
            } catch (e) {
                console.error('[BrainRenderer] onDeviceLost handler failed:', e);
            }
        }
    };

    /** Re-apply the canvas configuration (e.g. after an external unconfigure). */
    Target.prototype.reconfigure = function() {
        if (!this.device || !this.context) return;
        configureCanvas(this.context, this.device, { hdr: Boolean(this.hdrOutput) });
    };

    Target.prototype.setParams = function(newParams) {
        if (newParams.aiInfluence !== undefined && newParams.partnerInfluence === undefined) {
    newParams = { ...newParams, partnerInfluence: newParams.aiInfluence };
        }
        if (newParams.partnerInfluence !== undefined) {
    newParams = { ...newParams, aiInfluence: newParams.partnerInfluence };
        }
        const geometryKeys = ['foldScale', 'foldStrength', 'fissureDepth', 'lobeFoldBias', 'corticalThickness', 'growth', 'networkTopology', 'fiberSymmetry', 'bundleCoherence'];
        const geometryChanged = geometryKeys.some((key) => newParams[key] !== undefined && newParams[key] !== this.params[key]);
        this.params = { ...this.params, ...newParams };
        if (geometryChanged) {
    this.geometryDirty = true;
        }
    };

    Target.prototype.setSynaptiXParams = function(newParams) {
        this.setParams(newParams);
    };

    /**
     * [Field Resolution] (Re)creates every bind group that references a
     * dim-sized storage buffer. Called once from initialize() and again from
     * setVoxelDim() after the buffers have been rebuilt — a bind group holds
     * the buffer it was created with, so a resized buffer is invisible until
     * the group is recreated.
     */
    Target.prototype.createRenderBindGroups = function() {
        const layout = this.renderBindGroupLayout;
        this.createFieldBindGroup('bindGroup', (field) => this.device.createBindGroup({
    layout,
    entries: [
        { binding: 0, resource: { buffer: this.uniformBuffer } },
        { binding: 1, resource: { buffer: field } },
        { binding: 2, resource: { buffer: this.aiTensorBuffer } },
        { binding: 3, resource: { buffer: this.fiberDirectionBuffer } },
        { binding: 4, resource: { buffer: this.pathwayStateBuffer } },
        { binding: 5, resource: this.brickRenderTexture.createView() },
        { binding: 6, resource: this.brickSampler },
        { binding: 7, resource: this.regionLabelTexture.createView() },
        { binding: 8, resource: { buffer: this.regionTableBuffer } }
    ]
        }));
        const makeAvatarBindGroup = (uniformBuffer, tensorBuffer) => this.device.createBindGroup({
    layout,
    entries: [
        { binding: 0, resource: { buffer: uniformBuffer } },
        { binding: 1, resource: { buffer: tensorBuffer } },
        { binding: 2, resource: { buffer: tensorBuffer } },
        { binding: 3, resource: { buffer: this.fiberDirectionBuffer } },
        { binding: 4, resource: { buffer: this.pathwayStateBuffer } },
        { binding: 5, resource: this.brickRenderTexture.createView() },
        { binding: 6, resource: this.brickSampler },
        { binding: 7, resource: this.regionLabelTexture.createView() },
        { binding: 8, resource: { buffer: this.regionTableBuffer } }
    ]
        });
        this.createFieldBindGroup('avatarABindGroup', (field) => makeAvatarBindGroup(this.avatarAUniformBuffer, field));
        this.partnerBindGroup = makeAvatarBindGroup(this.partnerUniformBuffer, this.aiTensorBuffer);
    };

    Target.prototype.setVoxelData = function(float32Array) {
        if (!float32Array || float32Array.length !== this.voxelCount) {
    console.warn(`[BrainRenderer] Ignored human tensor update with invalid size: ${float32Array?.length ?? 'null'}`);
    return;
        }
        this._lastHumanTensor.set(float32Array);
        this._cpuFieldIsNewest = true;
        this.fieldStats.invalidate();
        this.discardPlannedSteps();
        if (!this.device || this.isContextLost) return; // reinitialize() uploads the CPU copy
        this.device.queue.writeBuffer(this.tensorBuffer, 0, float32Array);
    };

    Target.prototype.getVoxelDataSnapshot = async function() {
        if (!this.device || this.isContextLost || this.tensorPlaybackMode || (this.wasmMode && this.wasmEngine?.available)) {
            return new Float32Array(this._lastHumanTensor);
        }
        const size = this.voxelCount * 4;
        const readback = this.device.createBuffer({ size, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
        try {
            const encoder = this.device.createCommandEncoder();
            encoder.copyBufferToBuffer(this.tensorBuffer, 0, readback, 0, size);
            this.device.queue.submit([encoder.finish()]);
            await readback.mapAsync(GPUMapMode.READ);
            const tensor = new Float32Array(readback.getMappedRange().slice(0));
            // Something newer may have replaced the field, or its size, meanwhile.
            if (!this._cpuFieldIsNewest && tensor.length === this.voxelCount) this._lastHumanTensor.set(tensor);
            return tensor;
        } finally {
            if (readback.mapState === 'mapped') readback.unmap();
            readback.destroy();
        }
    };

    Target.prototype.setPartnerTensorData = function(float32Array) {
        if (!float32Array || float32Array.length !== this.voxelCount) {
    console.warn(`[BrainRenderer] Ignored partner tensor update with invalid size: ${float32Array?.length ?? 'null'}`);
    return false;
        }
        this._lastAITensor.set(float32Array);
        this.fieldStats.invalidate();
        if (!this.device || this.isContextLost) return true; // reinitialize() uploads the CPU copy
        this.device.queue.writeBuffer(this.aiTensorBuffer, 0, float32Array);
        return true;
    };

    // Deprecated compatibility alias.
    Target.prototype.setAITensorData = function(float32Array) {
        return this.setPartnerTensorData(float32Array);
    };

    Target.prototype.setSynaptiXCoupling = function(state) {
        this.synaptixCouplingState = state;
    };

    Target.prototype.benchmarkSynaptiX = async function({ warmupFrames = 20, sampleFrames = 60 } = {}) {
        const measure = async (dual) => {
    this.setParams({ dualAvatarEnabled: dual, style: 4.0 });
    for (let i = 0; i < warmupFrames; i++) await new Promise(requestAnimationFrame);
    const samples = [];
    let previous = performance.now();
    for (let i = 0; i < sampleFrames; i++) {
        await new Promise(requestAnimationFrame);
        const now = performance.now();
        samples.push(now - previous);
        previous = now;
    }
    samples.sort((a, b) => a - b);
    return samples[Math.floor(samples.length / 2)] || 0;
        };
        const singleMedianMs = await measure(false);
        const dualMedianMs = await measure(true);
        const result = { singleMedianMs, dualMedianMs, frameTimeRatio: dualMedianMs / Math.max(0.001, singleMedianMs) };
        this.synaptixPerformance = { ...(this.synaptixPerformance || {}), ...result };
        return result;
    };

    Target.prototype.start = function() {
        // Nothing to draw with until reinitialize(): main-gpu-recovery.js starts the loop then.
        if (!this.device || this.isContextLost) return;
        this.isRunning = true;
        // A held loop stays held across a device recovery (src/frame-stepper.js).
        if (!this.frameHeld) this.render();
    };

    Target.prototype.stop = function() {
        this.isRunning = false;
        if (this.frameHandle) {
            cancelAnimationFrame(this.frameHandle);
            this.frameHandle = null;
        }
    };

}
