// @ts-check
import { seedImmuneSurge, clearImmunePool } from '../immune-particles.js';
import { regionAtlasPayload } from '../anatomy/region-atlas.js';

export function applyStimulusMethods(Target) {
    // [Phase 6] Immune cell migration.
    // Seeds a surge of leukocytes streaming from the pial vasculature toward
    // the inflammation site. `target` defaults to the last injected stimulus so
    // a bare `histamine` event still reads spatially.
    Target.prototype.spawnImmuneParticles = function(target, intensity = 1.0) {
        if (!this.immunePool) return 0;
        const site = (Array.isArray(target) && target.length >= 3 && !target.some(isNaN))
    ? target
    : (this.stimulus && this.stimulus.pos) || [0, 0, 0];
        const count = seedImmuneSurge(this.immunePool, site, intensity, this.time, this._immuneSurgeSeed = ((this._immuneSurgeSeed || 0) + 97.3));
        this.params.immuneActivity = Math.max(0.0, Math.min(1.0, intensity));
        return count;
    };

    /** Clear all immune particles (phagocytosis complete / glial cleanup). */
    Target.prototype.clearImmuneParticles = function() {
        clearImmunePool(this.immunePool);
        this.params.immuneActivity = 0.0;
    };

    Target.prototype.triggerLesion = function(center, radius) {
        this.params.lesionCenterX = center[0];
        this.params.lesionCenterY = center[1];
        this.params.lesionCenterZ = center[2];
        this.params.lesionRadius = radius;
    };

    Target.prototype.calmState = function() {
        // Clear all activity by resetting parameters to a "Calm" state.
        // Setting amplitude low prevents new chaotic waves.
        // Setting smoothing high (0.98) causes existing activity to decay very slowly,
        // creating a "settling down" effect rather than an abrupt cutoff.
        this.params.amplitude = 0.1;
        this.params.frequency = 0.5;
        this.params.smoothing = 0.98;
        this.params.colorShift = 0.0;
        this.params.sparkle = 0.0;
        this.params.aberration = 0.0;
        this.params.grain = 0.0;
        this.params.aperture = 0.0;
        this.params.stress = 0.0;
        this.params.cortisol = 0.0;
        this.params.immuneActivity = 0.0;
        clearImmunePool(this.immunePool);

        this.cancelTMS();
        this.params.cognitiveLoad = 0.0;
    };

    Target.prototype.resetActivity = function() {
        // Instantly clear the volumetric tensor data
        const emptyData = new Float32Array(this.voxelCount);
        this._lastHumanTensor.fill(0);
        this._cpuFieldIsNewest = true;
        this.fieldStats.invalidate();
        this.stimulusQueue.clear();
        this.discardPlannedSteps();
        if (this.device && !this.isContextLost) this.device.queue.writeBuffer(this.tensorBuffer, 0, emptyData);
        // Also reset WASM engine buffer so both paths stay in sync
        if (this.wasmEngine.available) this.wasmEngine.reset();
    };

    Target.prototype.enableWasmMode = async function() {
        const ok = await this.wasmEngine.init();
        // The seed below reads the CPU copy, which GPU steps leave behind.
        if (ok) await this.getVoxelDataSnapshot();
        if (ok) {
    this.wasmMode = true;
    // Hand the engine the same tract geometry the compute shader reads, and
    // the field the GPU has built up so far, so switching paths mid-session
    // continues the simulation instead of restarting it from zero.
    if (this._fiberAffinityData) this.wasmEngine.setFiberAffinities(this._fiberAffinityData);
    // [Anatomy] §3.1 …and the same region atlas: the engine has no generator
    // of its own and would otherwise step every voxel with the Default row.
    if (this.regionAtlas) this.wasmEngine.setRegionAtlas(regionAtlasPayload(this.regionAtlas));
    if (this._lastHumanTensor) this.wasmEngine.setTensorData(this._lastHumanTensor);
    console.log('[BrainRenderer] WASM simulation mode ENABLED');
        } else {
    console.warn('[BrainRenderer] WASM unavailable — staying on WebGPU compute');
        }
        return ok;
    };

    Target.prototype.disableWasmMode = function() {
        this.wasmMode = false;
        console.log('[BrainRenderer] WASM simulation mode DISABLED — using WebGPU compute');
    };

    // Asynchronous: the engine (and so the benchmark) runs in its worker.
    Target.prototype.runWasmBenchmark = async function(steps = 100) {
        if (!this.wasmEngine.available) {
    console.warn('[BrainRenderer] WASM not initialised — call enableWasmMode() first');
    return null;
        }
        return this.wasmEngine.benchmark(steps);
    };

}
