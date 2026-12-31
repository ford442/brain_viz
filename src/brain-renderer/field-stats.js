// @ts-check
// src/brain-renderer/field-stats.js
// [Telemetry] Field statistics on the WebGPU backend (docs/field-telemetry.md):
// a compute pass over the newest field, and a ring of mappable buffers that
// brings its result back without the render loop ever waiting for one.
//
// While the CPU copy of the field is the newest one (the WASM engine, playback)
// the CPU twin runs on that instead.
import { computeFieldStats, fieldStatsFromSums } from '../telemetry/field-stats.js';
import { STATS_BLOCK, STATS_LABEL_WORDS, decodeFieldStats, fieldStatsShader } from '../shaders/field-stats-compute.js';
import { REGION_TABLE_ROWS } from '../anatomy/region-table.js';
import { createCheckedPipeline } from './shader-diagnostics.js';

const STATS_BYTES = REGION_TABLE_ROWS * STATS_LABEL_WORDS * 4;

/** Readback buffers, by property name (GPU_BUFFER_KEYS). Three: one per frame in flight, and one mapped. */
const READBACK_KEYS = ['fieldStatsReadbackA', 'fieldStatsReadbackB', 'fieldStatsReadbackC'];

/**
 * @typedef {Object} StatsSlot
 * @property {GPUBuffer} buffer
 * @property {boolean} busy From the copy into it until it is unmapped.
 */

export function applyFieldStatsMethods(Target) {
    /** Buffers and layout. None depends on voxelDim, so setVoxelDim() leaves samples in flight alone. */
    Target.prototype.initFieldStats = function() {
        this.fieldStatsBuffer = this.device.createBuffer({
            label: 'field-stats',
            size: STATS_BYTES,
            usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST,
        });
        for (const key of READBACK_KEYS) {
            this[key] = this.device.createBuffer({ label: key, size: STATS_BYTES, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
        }
        /** @type {StatsSlot[]} */
        this._statsSlots = READBACK_KEYS.map((key) => ({ buffer: this[key], busy: false }));
        /** @type {{ slot: StatsSlot, bytes: number, time: number, atlas: any }|null} */
        this._encodedStats = null;
        this.fieldStatsBindGroupLayout = this.device.createBindGroupLayout({
            label: 'field-stats',
            entries: [
                { binding: 0, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'read-only-storage' } },
                { binding: 1, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'read-only-storage' } },
                { binding: 2, visibility: GPUShaderStage.COMPUTE, texture: { sampleType: 'uint', viewDimension: '3d' } },
                { binding: 3, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'storage' } },
            ],
        });
        this.createFieldStatsBindGroup();
    };

    /** [Field Resolution] (Re)creates the bind group; see createRenderBindGroups(). */
    Target.prototype.createFieldStatsBindGroup = function() {
        this.createFieldBindGroup('fieldStatsBindGroup', (field) => this.device.createBindGroup({
            layout: this.fieldStatsBindGroupLayout,
            entries: [
                { binding: 0, resource: { buffer: field } },
                { binding: 1, resource: { buffer: this.aiTensorBuffer } },
                { binding: 2, resource: this.regionLabelTexture.createView() },
                { binding: 3, resource: { buffer: this.fieldStatsBuffer } },
            ],
        }));
    };

    /** Pipeline group 'telemetry'. */
    Target.prototype.buildTelemetryPipelines = async function() {
        const module = await this.shaderModule('field-stats-compute.js:fieldStatsShader', fieldStatsShader);
        const fieldStatsPipeline = await createCheckedPipeline(this.device, 'compute', 'field-stats', () => ({
            layout: this.device.createPipelineLayout({ bindGroupLayouts: [this.fieldStatsBindGroupLayout] }),
            compute: { module, entryPoint: 'main' },
        }));
        return { fieldStatsPipeline };
    };

    /**
     * Sample the field if one is due, after this frame's steps. Every buffer in
     * flight means the GPU is behind: the sample waits for a later frame.
     * @param {GPUCommandEncoder} encoder
     */
    Target.prototype.encodeFieldStats = function(encoder) {
        const { fieldStats } = this;
        // The last frame threw before it was submitted.
        if (this._encodedStats) this._encodedStats.slot.busy = false;
        this._encodedStats = null;
        const time = this.fieldTime();
        if (!fieldStats.due(time)) return;
        if (this._cpuFieldIsNewest) {
            fieldStats.taken(time);
            fieldStats.publish(computeFieldStats(this._lastHumanTensor, this._lastAITensor, this.regionAtlas, time));
            return;
        }
        if (!this.ensurePipelineGroup('telemetry')) return;
        const slot = this._statsSlots.find((/** @type {StatsSlot} */ s) => !s.busy);
        if (!slot) return;

        const bytes = this.regionAtlas.regions.length * STATS_LABEL_WORDS * 4;
        encoder.clearBuffer(this.fieldStatsBuffer, 0, bytes);
        const pass = encoder.beginComputePass({ label: 'field-stats', timestampWrites: this.gpuTimer?.timestampWrites('stats') });
        pass.setPipeline(this.fieldStatsPipeline);
        pass.setBindGroup(0, this.fieldStatsBindGroup);
        const blocks = Math.ceil(this.voxelDim / STATS_BLOCK);
        pass.dispatchWorkgroups(blocks, blocks, blocks);
        pass.end();
        encoder.copyBufferToBuffer(this.fieldStatsBuffer, 0, slot.buffer, 0, bytes);
        slot.busy = true;
        this._encodedStats = { slot, bytes, time, atlas: this.regionAtlas };
        fieldStats.taken(time);
    };

    /** Start mapping the sample just submitted. Call after submit(); nothing waits for it. */
    Target.prototype.readbackFieldStats = function() {
        const sample = this._encodedStats;
        if (!sample) return;
        this._encodedStats = null;
        const slots = this._statsSlots;
        const { slot, bytes, time, atlas } = sample;
        slot.buffer.mapAsync(GPUMapMode.READ, 0, bytes).then(() => {
            const words = new Uint32Array(slot.buffer.getMappedRange(0, bytes).slice(0));
            slot.buffer.unmap();
            slot.busy = false;
            // The device may have been replaced meanwhile; its successor has its own ring.
            if (this._statsSlots === slots) this.fieldStats.publish(fieldStatsFromSums(decodeFieldStats(words), atlas, time));
        }).catch(() => {
            // Device lost or renderer disposed: destroyed buffers never map.
            slot.busy = false;
        });
    };

    /** Simulated time of the newest field: the WASM engine's trails the clock by the steps it still owes. */
    Target.prototype.fieldTime = function() {
        const owed = this.wasmMode && !this.tensorPlaybackMode ? this.wasmEngine.stepsOwed ?? 0 : 0;
        return this.simClock.time - owed * this.simClock.dt;
    };
}
