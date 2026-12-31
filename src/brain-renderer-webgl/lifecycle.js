// @ts-check
import { FrameGuard } from '../frame-guard.js';
import { substepLimit } from '../sim-clock.js';
import { runSimulationFrame } from '../sim-frame.js';

/** @param {import('./types.js').WebGLRendererClass} Klass */
export function applyLifecycleMethods(Klass) {
    Object.assign(Klass.prototype, /** @satisfies {import('./types.js').WebGLMixin} */ ({
        // [Sim Clock] This frame's field steps (src/sim-frame.js). Fewer are
        // allowed when a step is slow, as on WebGPU.
        advanceSimulation(timestamp) {
            runSimulationFrame(this, timestamp, substepLimit(this._lastFieldStepMs), (stimuli) => {
                if (!this.tensorPlaybackMode) this.updateTensorSimulation(stimuli);
            });
        },

        beginXRFrame(timestamp) {
            if (this.isContextLost) return;
            this.advanceSimulation(timestamp);
            this.sampleFieldStats();
            if (this.geometryDirty && (!this.lastGeometryRebuildTime || timestamp - this.lastGeometryRebuildTime >= this.geometryRebuildIntervalMs)) {
                this.buildAndUploadGeometry();
            }
            this.updateDynamicBuffers();
            this.updateCameraState();
        },

        drawXRView(mvp, viewport) {
            if (this.isContextLost) return;
            const gl = this.gl;
            gl.viewport(viewport.x, viewport.y, viewport.width, viewport.height);
            this.drawScene(mvp);
        },

        // Same contract as the WebGPU loop: a frame that throws costs that frame,
        // one that throws every time stops the loop (src/frame-guard.js).
        render(timestamp) {
            if (!this.isRunning || this.isContextLost) return;
            this._frameGuard ??= new FrameGuard('BrainRendererWebGL', (error) => {
                this.stop();
                this.onRenderFailed?.(error);
            });
            const goOn = this._frameGuard.run(() => this.renderFrame(timestamp));
            if (this.frameHandle) cancelAnimationFrame(this.frameHandle);
            this.frameHandle = goOn && this.isRunning && !this.frameHeld ? requestAnimationFrame((at) => this.render(at)) : null;
        },

        // Takes the steps due by `timestamp`; without one, exactly one step.
        renderFrame(timestamp) {
            // [Clipmap] Frame interval for getFrameTimings() (no GPU timestamps on WebGL2).
            const frameAt = performance.now();
            this._lastIntervalMs = this._lastRenderAt ? frameAt - this._lastRenderAt : null;
            this._lastRenderAt = frameAt;
            this.advanceSimulation(timestamp);
            if (this.isContextLost) return;
            this.sampleFieldStats();
            if (this.geometryDirty && (!this.lastGeometryRebuildTime || performance.now() - this.lastGeometryRebuildTime >= this.geometryRebuildIntervalMs)) {
                this.buildAndUploadGeometry();
            }

            this.resize();
            this.updateDynamicBuffers();
            const mvp = this.updateMatrices();

            const gl = this.gl;
            gl.clearColor(0.01, 0.02, 0.04, 1.0);
            gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);

            this.drawScene(mvp);
            this.framesRendered++;
            this.observeRenderScale({ cpuMs: performance.now() - frameAt });
        },

        setVoxelData(float32Array) {
            if (!float32Array || float32Array.length !== this.voxelCount) {
                return;
            }
            this._lastHumanTensor.set(float32Array);
            this.fieldStats.invalidate();
        },

        // Async to match the facade (BrainRenderer's WebGPU implementation awaits
        // a GPU buffer readback) — a caller using .then() must work on either backend.
        async getVoxelDataSnapshot() {
            return new Float32Array(this._lastHumanTensor);
        },

        setPartnerTensorData(float32Array) {
            if (!float32Array || float32Array.length !== this.voxelCount) {
                return false;
            }
            this._lastAITensor.set(float32Array);
            this.fieldStats.invalidate();
            return true;
        },

        setAITensorData(float32Array) {
            return this.setPartnerTensorData(float32Array);
        },

        setSynaptiXCoupling(state) {
            this.synaptixCouplingState = state;
        },

        start() {
            this.isRunning = true;
            // While the context is lost, remember the request; restore resumes.
            if (this.isContextLost) { this._resumeAfterRestore = true; return; }
            // A held loop stays held across a context restore (src/frame-stepper.js).
            if (!this.frameHeld) this.render();
        },

        stop() {
            this.isRunning = false;
            if (this.frameHandle) {
                cancelAnimationFrame(this.frameHandle);
                this.frameHandle = null;
            }
        },
    }));
}
