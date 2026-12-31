// @ts-check

/** @param {import('./types.js').WebGLRendererClass} Klass */
export function applyStateMethods(Klass) {
    Object.assign(Klass.prototype, /** @satisfies {import('./types.js').WebGLMixin} */ ({
        setParams(newParams) {
            if (newParams.aiInfluence !== undefined && newParams.partnerInfluence === undefined) {
                newParams = { ...newParams, partnerInfluence: newParams.aiInfluence };
            }
            if (newParams.partnerInfluence !== undefined) {
                newParams = { ...newParams, aiInfluence: newParams.partnerInfluence };
            }
            const geometryKeys = ['foldScale', 'foldStrength', 'fissureDepth', 'lobeFoldBias', 'corticalThickness', 'growth', 'fiberSymmetry', 'bundleCoherence'];
            const geometryChanged = geometryKeys.some((key) => newParams[key] !== undefined && newParams[key] !== this.params[key]);
            this.params = { ...this.params, ...newParams };
            if (geometryChanged) {
                this.geometryDirty = true;
            }
        },

        setSynaptiXParams(newParams) {
            this.setParams(newParams);
        },

        setDebugOptions(newOptions) {
            this.debugOptions = { ...this.debugOptions, ...newOptions };
        },

        getDebugOptions() {
            return { ...this.debugOptions };
        },

        triggerLesion(center, radius) {
            this.params.lesionCenterX = center[0];
            this.params.lesionCenterY = center[1];
            this.params.lesionCenterZ = center[2];
            this.params.lesionRadius = Math.max(0, radius);
        },

        calmState() {
            this.params.frequency = 2.0;
            this.params.amplitude = 0.5;
            this.params.smoothing = 0.9;
            this.params.colorShift = 0.0;
            this.params.sparkle = 0.0;
            this.params.pointCloudDensity = 1.0;
            this.params.fiberCoupling = 0.5;
            this.params.shake = 0.0;
            this.params.stress = 0.0;
            this.params.cortisol = 0.0;
            this.params.heavyMetal = 0.0;
            this.params.cognitiveLoad = 0.0;
            this.cancelTMS();
            this.params.fluidActive = 0.0;
            this.params.immuneActivity = 0.0;
            this.clearImmuneParticles();
            this.params.fogDensity = 0.0;
            this.params.aberration = 0.0;
            this.params.grain = 0.0;
            this.params.focus = 0.5;
            this.params.aperture = 0.0;
            this.params.ambientLight = 0.2;
            this.params.dirIntensity = 0.8;
            this.params.lightDirX = 1.0;
            this.params.lightDirY = 1.0;
            this.params.lightDirZ = 1.0;
        },

        resetActivity() {
            this._lastHumanTensor.fill(0);
            this.fieldStats.invalidate();
            this.stimulusQueue.clear();
            this._lastAITensor.fill(0);
        },

        async enableWasmMode() {
            console.warn('[BrainRendererWebGL] WASM compute mode is unavailable in the WebGL fallback.');
            return false;
        },

        disableWasmMode() {
            this.wasmMode = false;
        },

        // No WASM engine on this backend; the benchmark button reports nothing.
        async runWasmBenchmark() {
            return null;
        },
    }));
}
