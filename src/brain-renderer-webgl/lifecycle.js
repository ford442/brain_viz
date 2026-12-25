// @ts-check
import { FrameGuard } from '../frame-guard.js';

/** @param {import('./types.js').WebGLRendererClass} Klass */
export function applyLifecycleMethods(Klass) {
    Object.assign(Klass.prototype, /** @satisfies {import('./types.js').WebGLMixin} */ ({
        // Decays the pulse started by triggerTMS() and re-injects a shrinking
        // stimulus each frame, same shape as the WebGPU render loop's inline
        // handling in src/brain-renderer/render-loop.js.
        _updateTms() {
            if (!this.tms) return;
            const elapsed = performance.now() - this.tms.startTime;
            if (elapsed > this.tms.duration) {
                this.tms = null;
                this.params.tmsActive = 0.0;
                this.params.tmsPulse = 0.0;
                return;
            }
            const rawProgress = elapsed / this.tms.duration;
            this.params.tmsPulse = Math.sin(rawProgress * Math.PI) * this.tms.strength;
            const pulseIntensity = this.params.tmsPulse * 0.1;
            if (pulseIntensity > 0.01) {
                const [x, y, z] = this.tms.center;
                this.injectStimulus(x, y, z, pulseIntensity, 0.0);
            }
        },

        beginXRFrame(timestamp) {
            if (this.isContextLost) return;
            if (this.geometryDirty && (!this.lastGeometryRebuildTime || timestamp - this.lastGeometryRebuildTime >= this.geometryRebuildIntervalMs)) {
                this.buildAndUploadGeometry();
            }
            this._updateTms();
            this.updateAltitudeState();
            this.time += 0.016;
            if (!this.tensorPlaybackMode) this.updateTensorSimulation();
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
        render() {
            if (!this.isRunning || this.isContextLost) return;
            this._frameGuard ??= new FrameGuard('BrainRendererWebGL', (error) => {
                this.stop();
                this.onRenderFailed?.(error);
            });
            const goOn = this._frameGuard.run(() => this.renderFrame());
            if (this.frameHandle) cancelAnimationFrame(this.frameHandle);
            this.frameHandle = goOn && this.isRunning && !this.frameHeld ? requestAnimationFrame(() => this.render()) : null;
        },

        renderFrame() {
            // [Clipmap] Frame interval for getFrameTimings() (no GPU timestamps on WebGL2).
            const frameAt = performance.now();
            this._lastIntervalMs = this._lastRenderAt ? frameAt - this._lastRenderAt : null;
            this._lastRenderAt = frameAt;
            if (this.geometryDirty && (!this.lastGeometryRebuildTime || performance.now() - this.lastGeometryRebuildTime >= this.geometryRebuildIntervalMs)) {
                this.buildAndUploadGeometry();
            }

            this.resize();
            this._updateTms();
            this.updateAltitudeState();
            this.time += 0.016;
            if (!this.tensorPlaybackMode) {
                this.updateTensorSimulation();
            }
            this.updateDynamicBuffers();
            const mvp = this.updateMatrices();

            const gl = this.gl;
            gl.clearColor(0.01, 0.02, 0.04, 1.0);
            gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);

            this.drawScene(mvp);
            this.framesRendered++;
        },

        setVoxelData(float32Array) {
            if (!float32Array || float32Array.length !== this.voxelCount) {
                return;
            }
            this._lastHumanTensor.set(float32Array);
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
