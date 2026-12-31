// @ts-check
// src/brain-renderer/field-pass.js
// [Sim Clock] The field steps of one frame on WebGPU: 0 to MAX_SUBSTEPS of them
// (docs/tensor-physics.md §12.4).
//
// Two phases, because queue.writeBuffer() lands before the command buffer runs:
// advanceSimulation() moves the clock and records one TensorParams image per
// step; encodeSimulation() writes them all to the uniform ring and encodes the
// passes, each addressing its own slot by dynamic offset.
//
// The coarse field ping-pongs between two buffers. `tensorBuffer` is always the
// newest field and `tensorScratchBuffer` the next destination: a step swaps the
// two handles together with every bind group that names them, so the brick, the
// scene pass, the readback and app code keep reading `this.tensorBuffer`,
// `this.bindGroup`, … and get the current one.
import { runSimulationFrame } from '../sim-frame.js';
import { MAX_SUBSTEPS, substepLimit } from '../sim-clock.js';
import { COMPUTE_UNIFORM_BYTE_SIZE } from '../shaders/uniform-layout.js';
import { writeTensorParams } from '../wasm-engine.js';
import { COMPUTE_UNIFORM_SLOT_BYTES } from './constants.js';

/** Bind groups that name the coarse field's buffers; `_fieldAlternates` holds the swapped twin of each. */
const FIELD_BIND_GROUPS = ['bindGroup', 'avatarABindGroup', 'computeBindGroup', 'brickBindGroup', 'fieldStatsBindGroup'];

export function applyFieldPassMethods(Target) {
    /**
     * Create a bind group that names the coarse field's buffers, and its twin
     * for after the next swap.
     * @param {string} key One of FIELD_BIND_GROUPS.
     * @param {(current: GPUBuffer, next: GPUBuffer) => GPUBindGroup} create
     */
    Target.prototype.createFieldBindGroup = function(key, create) {
        this[key] = create(this.tensorBuffer, this.tensorScratchBuffer);
        this._fieldAlternates[key] = create(this.tensorScratchBuffer, this.tensorBuffer);
    };

    /** The buffer a step just wrote becomes the field. */
    Target.prototype.swapFieldBuffers = function() {
        [this.tensorBuffer, this.tensorScratchBuffer] = [this.tensorScratchBuffer, this.tensorBuffer];
        for (const key of FIELD_BIND_GROUPS) {
            [this[key], this._fieldAlternates[key]] = [this._fieldAlternates[key], this[key]];
        }
    };

    /** Steps this frame may take: fewer when a step is slow (sim-clock.js substepLimit()). */
    Target.prototype.maxFieldSteps = function() {
        if (this.wasmMode && this.wasmEngine.available) return this.wasmEngine.stepCapacity;
        const measured = this.gpuTimer?.lastStepMs;
        if (measured) return substepLimit(measured);
        // Without timestamps the whole frame's GPU time bounds the step's from
        // above; two steps keep real time down to 32 frames a second regardless.
        return Math.max(2, substepLimit(this._gpuStepMsBound));
    };

    /**
     * Move the simulation on by this frame's steps, recording their parameters.
     * @param {number} [timestamp] The animation frame's; omitted takes one step.
     */
    Target.prototype.advanceSimulation = function(timestamp) {
        this._plannedSteps = [];
        runSimulationFrame(this, timestamp, this.maxFieldSteps(), (stimuli) => {
            // Playback drives the voxel buffer directly.
            if (!this.tensorPlaybackMode) this._plannedSteps.push(this.tensorParamsImage(stimuli));
        });
    };

    /**
     * Something overwrote the whole field while this frame was being planned (a
     * routine event): steps recorded before it would run after it. Drop them.
     */
    Target.prototype.discardPlannedSteps = function() {
        this._plannedSteps = [];
    };

    /** @param {import('../stimulus-queue.js').StepStimuli|null} stimuli */
    Target.prototype.tensorParamsImage = function(stimuli) {
        const image = new ArrayBuffer(COMPUTE_UNIFORM_BYTE_SIZE);
        writeTensorParams(new DataView(image), this.voxelDim, this.time, this.params, stimuli);
        return image;
    };

    /**
     * Step the coarse field and the fine brick.
     * @param {GPUCommandEncoder} encoder
     */
    Target.prototype.encodeSimulation = function(encoder) {
        const steps = this._plannedSteps;
        const brickSteps = new Set(this.brickStepsThisFrame());
        // The brick reads the same block, also when no coarse step runs (playback).
        const images = steps.length || !brickSteps.size ? steps : [this.tensorParamsImage(null)];
        if (images.length) {
            const ring = new Uint8Array(images.length * COMPUTE_UNIFORM_SLOT_BYTES);
            images.forEach((image, i) => ring.set(new Uint8Array(image), i * COMPUTE_UNIFORM_SLOT_BYTES));
            this.device.queue.writeBuffer(this.computeUniformBuffer, 0, ring);
        }

        const wasm = this.wasmMode && this.wasmEngine.available && !this.tensorPlaybackMode;
        if (wasm) this.uploadWasmField(steps);

        /** @type {GPUComputePassEncoder|null} */
        let pass = null;
        let passes = 0;
        for (let i = 0; i < MAX_SUBSTEPS && (i < steps.length || brickSteps.size); i++) {
            if (i < steps.length && !wasm) {
                pass ??= encoder.beginComputePass({ label: 'field', timestampWrites: this.gpuTimer?.timestampWrites('field', passes++) });
                pass.setPipeline(this.computePipeline);
                pass.setBindGroup(0, this.computeBindGroup, [i * COMPUTE_UNIFORM_SLOT_BYTES]);
                pass.dispatchWorkgroups(Math.ceil(this.voxelBufferSize / 64));
                this.swapFieldBuffers();
                this._cpuFieldIsNewest = false;
            }
            // The brick step reads the coarse field this step wrote (or the
            // upload above), and must run before the next one replaces it.
            if (brickSteps.delete(i)) {
                pass?.end();
                pass = null;
                this.encodeBrickPass(encoder, i);
            }
        }
        pass?.end();
    };

    /**
     * [Phase 1 WASM] Hybrid path: the C++ engine steps in a Worker. Hand it this
     * frame's steps, and upload the newest field it has finished since the last
     * frame, if any: the field runs a frame behind the params, and a slow step
     * costs field updates, not render frames (docs/wasm-engine.md → Off the main
     * thread).
     * @param {ArrayBuffer[]} steps
     */
    Target.prototype.uploadWasmField = function(steps) {
        this.wasmEngine.requestSteps(steps);
        const field = this.wasmEngine.getTensorData();
        if (!field) return;
        this._lastHumanTensor.set(field);
        this._cpuFieldIsNewest = true;
        // The renderer's own copy: on an isolated page `field` is a view of the
        // engine's SharedArrayBuffer, valid only now.
        this.device.queue.writeBuffer(this.tensorBuffer, 0, this._lastHumanTensor);
    };
}
