// @ts-check
import { isMultiBrainActive } from '../multi-brain-layout.js';
import { FrameGuard } from '../frame-guard.js';
import { drawingBufferSize } from '../render-scale.js';

/**
 * Frames the GPU may be behind. The queue itself has no limit: a GPU that needs
 * 500 ms per frame was handed 60 a second, so input lag and queued memory grew
 * for as long as the tab was open while the frame rate still looked fine.
 */
export const MAX_FRAMES_IN_FLIGHT = 2;

export function applyRenderLoopMethods(Target) {
    /**
     * [V2.3] Draw one frame now and schedule the next. Always draws, and without a
     * timestamp always takes one field step: checks step the field by calling it
     * in a row. A frame that throws costs that frame; one that throws every time
     * stops the loop and calls onRenderFailed (src/frame-guard.js).
     * @param {number} [timestamp] See renderFrame().
     */
    Target.prototype.render = function(timestamp) {
        if (!this.isRunning) return;
        this._frameGuard ??= new FrameGuard('BrainRenderer', (error) => {
            this.stop();
            this.onRenderFailed?.(error);
        });
        if (this._frameGuard.run(() => this.renderFrame(timestamp))) this._scheduleFrame();
    };

    /** The loop: the next animation frame, or the first one the GPU has caught up by. */
    Target.prototype._scheduleFrame = function() {
        // The handle is replaced, never added to: start() while a frame is pending
        // must not leave two loops running.
        if (this.frameHandle) cancelAnimationFrame(this.frameHandle);
        this.frameHandle = this.isRunning && !this.frameHeld
            ? requestAnimationFrame((timestamp) => { if (this._gpuIsBehind()) this._scheduleFrame(); else this.render(timestamp); })
            : null;
    };

    /** Whether to sit this animation frame out until the GPU has caught up. */
    Target.prototype._gpuIsBehind = function() {
        return this._inFlight.device === this.device && this._inFlight.frames >= MAX_FRAMES_IN_FLIGHT;
    };

    /** Count the frame just submitted until the GPU has finished it. */
    Target.prototype._trackSubmittedFrame = function() {
        // Per device: work of a lost device must not hold up its successor.
        if (this._inFlight.device !== this.device) this._inFlight = { device: this.device, frames: 0, doneAt: 0 };
        const inFlight = this._inFlight;
        inFlight.frames++;
        const steps = this._plannedSteps.length;
        const submittedAt = performance.now();
        const done = () => {
            inFlight.frames--;
            const now = performance.now();
            // GPU work of this frame alone: it could not start before the last one ended.
            if (steps) this._gpuStepMsBound = (now - Math.max(submittedAt, inFlight.doneAt)) / steps;
            inFlight.doneAt = now;
        };
        this.device.queue.onSubmittedWorkDone().then(done, done);
    };

    /**
     * Step the field and draw one frame.
     * @param {number} [timestamp] The animation frame's: takes the steps due by
     *   then (src/sim-clock.js). Omitted: exactly one step.
     */
    Target.prototype.renderFrame = function(timestamp) {
        const frameStartedAt = performance.now();
        const { device } = this;

        // [Sim Clock] Routine events, stimuli and the per-step parameters. An
        // event may do anything to the renderer, so this runs before the frame
        // reads its state — and a lost device ends the frame.
        this.advanceSimulation(timestamp);
        if (this.device !== device || this.isContextLost) return;

        if (this.geometryDirty && (!this.lastGeometryRebuildTime || performance.now() - this.lastGeometryRebuildTime >= this.geometryRebuildIntervalMs)) {
    this.rebuildGeometry();
        }
        
        // [Render Scale] Device pixels, never more than the device can allocate:
        // an 8K wall would otherwise fail createTexture() on every frame.
        const { width, height } = drawingBufferSize(this.renderScale, this.canvas, device.limits.maxTextureDimension2D);
        if (this.canvas.width !== width || this.canvas.height !== height) {
            this.canvas.width = width;
            this.canvas.height = height;
            this.depthTexture.destroy();
            this.depthTexture = device.createTexture({ size: [width, height], format: 'depth32float', usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING });
            this.createRenderTarget(width, height);
        }

        // [Clipmap] Decide the brick/patch work for this frame before the
        // uniforms are written — updateUniforms() reads clipmapFrame.
        this.updateClipmapFrame();
        this.updateUniforms();
        this.updatePathwayStateBuffer();
        if (this.params.style >= 4.0) this.updateSynaptiXBridges();
        
        const commandEncoder = this.device.createCommandEncoder();
        if (this.gpuTimer) this.gpuTimer.beginFrame();

        // [Sim Clock] The coarse field's steps, each followed by the brick's:
        // before the scene pass, which samples both.
        this.encodeSimulation(commandEncoder);
        this.encodeFieldStats(commandEncoder);

        // --- PASS 1: RENDER SCENE TO TEXTURE ---
        const renderPass = commandEncoder.beginRenderPass({
    colorAttachments: [{
        view: this.renderTarget.createView(),
        clearValue: { r: 0.0, g: 0.0, b: 0.0, a: 1.0 }, 
        loadOp: 'clear', storeOp: 'store'
    }],
    depthStencilAttachment: { view: this.depthTexture.createView(), depthClearValue: 1.0, depthLoadOp: 'clear', depthStoreOp: 'store' },
    // undefined unless the adapter supports 'timestamp-query'.
    timestampWrites: this.gpuTimer ? this.gpuTimer.timestampWrites('scene') : undefined
        });
        
        renderPass.setBindGroup(0, this.bindGroup);
        
        const isConnectome = this.params.style >= 2.0 && this.params.style < 3.0;
        const pointDensity = Math.max(0.0, this.params.pointCloudDensity ?? 1.0);
        const pointCloudDrawCount = Math.floor(this.pointCloudInstanceCount * Math.min(1.0, pointDensity));
        const somaDrawCount = Math.floor(this.somaInstanceCount * Math.min(1.0, 0.35 + pointDensity * 0.65));

        // [Async Pipelines] The connectome pipelines compile on the first
        // Connectome frame; until they land the scene pass is cleared only and
        // the UI shows "Compiling shaders…" (getPipelineStatus()).
        if (isConnectome && this.ensurePipelineGroup('connectome')) {
    // --- CONNECTOME / SYNAPTIX MODE ---

    // 1. Draw Fibers
    renderPass.setPipeline(this.fiberPipeline);
    renderPass.setVertexBuffer(0, this.fiberBuffer);
    renderPass.setVertexBuffer(1, this.fiberNormalBuffer);
    renderPass.setVertexBuffer(2, this.fiberMetaBuffer);
    renderPass.setVertexBuffer(3, this.fiberPathBuffer);
    renderPass.setVertexBuffer(4, this.pathwayMetaBuffer);
    renderPass.draw(this.fiberVertexCount);

    // 2. Draw Dense Point Cloud (Boutons / Varicosities) [V3.1]
    if (pointCloudDrawCount > 0) {
        renderPass.setPipeline(this.pointCloudPipeline);
        renderPass.setVertexBuffer(0, this.pointCloudQuadBuffer);
        renderPass.setVertexBuffer(1, this.pointCloudInstanceBuffer);
        renderPass.draw(6, pointCloudDrawCount);
    }

    // 3. Draw Instanced Mesh Somas (Hubs / Medium) [V3.1 Pipeline]
    if (somaDrawCount > 0) {
        renderPass.setPipeline(this.somaPipeline);
        renderPass.setVertexBuffer(0, this.somaVertexBuffer); // Mesh
        renderPass.setVertexBuffer(1, this.somaInstanceBuffer); // Rich instance data
        renderPass.setIndexBuffer(this.somaIndexBuffer, 'uint16');
        renderPass.drawIndexed(this.somaIndexCount, somaDrawCount);
    }

    // 4. Draw Emissive Sparks / Vesicles
    if (this.sparkInstanceCount > 0) {
        renderPass.setPipeline(this.sparkPipeline);
        renderPass.setVertexBuffer(0, this.sparkQuadBuffer);
        renderPass.setVertexBuffer(1, this.sparkInstanceBuffer);
        renderPass.draw(6, this.sparkInstanceCount);
    }

    // 5. Draw Immune Cell Migration Streams [Phase 6]
    // Skipped entirely while there is no inflammation, so the subsystem is
    // free outside of a histamine / immune_migration event.
    if (this.immunePipeline && this.immuneInstanceCount > 0 && (this.params.immuneActivity || 0.0) > 0.001) {
        if (this.immunePool && this.immunePool.dirty) {
            this.uploadImmunePool();
        }
        renderPass.setPipeline(this.immunePipeline);
        renderPass.setVertexBuffer(0, this.immuneQuadBuffer);
        renderPass.setVertexBuffer(1, this.immuneInstanceBuffer);
        renderPass.draw(6, this.immunePool ? this.immunePool.activeCount : 0);
    }
        }

        if (isMultiBrainActive(this.params)) {
    renderPass.setPipeline(this.pipeline);
    renderPass.setVertexBuffer(0, this.vertexBuffer);
    renderPass.setVertexBuffer(1, this.normalBuffer);
    renderPass.setIndexBuffer(this.indexBuffer, 'uint32');
    renderPass.setBindGroup(0, this.avatarABindGroup);
    renderPass.drawIndexed(this.indexCount);
    renderPass.setBindGroup(0, this.partnerBindGroup);
    renderPass.drawIndexed(this.indexCount);

    // Bridges compile on the first multi-brain frame; the two cortices draw meanwhile.
    if (this.ensurePipelineGroup('synaptix')) {
        renderPass.setPipeline(this.synaptixBridgePipeline);
        renderPass.setBindGroup(0, this.synaptixBridgeBindGroup);
        renderPass.setVertexBuffer(0, this.synaptixBridgeBuffer);
        renderPass.draw(this.synaptixBridgeVertexCount);
    }

    const singleWorkUnits = this.indexCount + this.fiberVertexCount + this.somaIndexCount * somaDrawCount + pointCloudDrawCount * 6 + this.sparkInstanceCount * 6;
    const dualWorkUnits = this.indexCount * 2 + this.synaptixBridgeVertexCount;
    this.synaptixPerformance = {
        singleWorkUnits,
        dualWorkUnits,
        workRatio: dualWorkUnits / Math.max(1, singleWorkUnits)
    };
        } else if (!isConnectome) {
    // --- SOLID MESH MODE (Organic / Cyber / Heatmap / SynaptiX overlay) ---
    renderPass.setPipeline(this.pipeline);
    renderPass.setVertexBuffer(0, this.vertexBuffer);
    renderPass.setVertexBuffer(1, this.normalBuffer);
    renderPass.setIndexBuffer(this.indexBuffer, 'uint32');
    renderPass.drawIndexed(this.indexCount);
    // [Clipmap Phase C] Below the recursive-zoom threshold, the cortical
    // patch draws the cortex inside the fine brick's footprint (the mesh
    // fragment shader fades itself out there — patchFootprint()).
    this.drawCorticalPatch(renderPass);
        }
        
        renderPass.end();

        // --- PASS 2: POST-PROCESSING TO SCREEN ---
        const postPass = commandEncoder.beginRenderPass({
    colorAttachments: [{
        view: this.context.getCurrentTexture().createView(),
        loadOp: 'clear', storeOp: 'store',
        clearValue: { r: 0, g: 0, b: 0, a: 1 }
    }],
    timestampWrites: this.gpuTimer ? this.gpuTimer.timestampWrites('post') : undefined
        });

        postPass.setPipeline(this.postPipeline);
        postPass.setBindGroup(0, this.postBindGroup);
        postPass.draw(6); // Draw full-screen quad
        postPass.end();

        if (this.gpuTimer) this.gpuTimer.resolve(commandEncoder, this._plannedSteps.length);
        this.device.queue.submit([commandEncoder.finish()]);
        this.readbackFieldStats();
        this.framesRendered++;
        this._trackSubmittedFrame();
        if (this.gpuTimer) this.gpuTimer.readback();
        this.observeClipmapFrame(frameStartedAt);
    };

    Target.prototype.getSynaptiXPerformanceStats = function() {
        return { ...(this.synaptixPerformance || { singleWorkUnits: 0, dualWorkUnits: 0, workRatio: 1 }) };
    };

}
