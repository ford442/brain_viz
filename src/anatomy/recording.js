// @ts-check
// src/anatomy/recording.js
// [Anatomy] A 4D NIfTI as frames of the field (docs/anatomy.md → *Playing a
// recording*). Runs in the import worker, which reads and resamples one time
// point when it is asked for one; nothing holds the whole recording.
//
// Opening the file reads it through once, to find the brain (the mask), the
// average of every voxel and the range of values in the mask. After that a frame
// is: the mean over each cell's masked voxels, then the same 0 to 1 scaling for
// every frame, so that two moments can be compared.

import { SUPPORTED_VOXEL_DIMS, voxelCountFor } from '../voxel-dim.js';
import { FieldSampling } from './field-sampling.js';
import { NiftiFrames, readNiftiHeader } from './nifti.js';
import { describeHeader, idFromFileName, spaceWarnings } from './parcellation.js';

/** Most samples along one axis of a cell when averaging. */
const FRAME_SAMPLES = 4;
/** Cells and frames the value range is measured on. */
const STAT_CELLS = 4096;
const STAT_FRAMES = 400;
/** The percentiles that become 0 and 1. */
const LOW_PERCENTILE = 0.02;
const HIGH_PERCENTILE = 0.98;
/** FSL's robust-range rule: the brain is brighter than this share of the range. */
const MASK_THRESHOLD = 0.1;
/** A signal that varies less than this around its mean is raw scanner output. */
const RAW_SIGNAL_VARIATION = 0.25;
const DEFAULT_FRAME_SECONDS = 2;
/** Frames kept, from the start, so that a loop does not wait for the file to be read again. */
const KEPT_FRAMES = 8;

/**
 * How values become 0 to 1. `level`: the value itself, between two percentiles.
 * `change`: the relative rise above the voxel's own average, which is what shows
 * activity in a raw scan, where every frame otherwise looks like the same head.
 * @typedef {'level'|'change'} Normalisation
 *
 * @typedef {Object} RecordingInfo
 * @property {string} id
 * @property {number} frames
 * @property {number} frameSeconds
 * @property {Normalisation} normalisation The one that suits the file.
 * @property {import('./parcellation.js').ImportReport} report
 * @property {{ dim: number, values: Uint8Array }} preview The average volume.
 */

/** @param {Float32Array|Float64Array} sorted @param {number} p */
const percentile = (sorted, p) => sorted[Math.min(sorted.length - 1, Math.max(0, Math.round(p * (sorted.length - 1))))];

export class NiftiRecording {
    /**
     * @param {Blob & { name: string }} file
     * @param {(share: number) => void} [progress]
     */
    static async open(file, progress = () => { }) {
        const header = await readNiftiHeader(file);
        if (header.frames < 2) throw new Error(`"${file.name}" is a single volume. A recording needs at least two time points.`);
        const recording = new NiftiRecording(file, header);
        try {
            await recording.analyse(progress);
        } catch (error) {
            recording.close();
            throw error;
        }
        return recording;
    }

    /** @param {Blob & { name: string }} file @param {import('./nifti.js').NiftiHeader} header */
    constructor(file, header) {
        this.file = file;
        this.header = header;
        this.reader = new NiftiFrames(file, header);
        /** Mean of each voxel over time; 0 outside the mask. @type {Float32Array} */
        this.mean = new Float32Array(header.dims[0] * header.dims[1] * header.dims[2]);
        /** @type {Record<Normalisation, [number, number]>} */
        this.range = { level: [0, 1], change: [0, 1] };
        /** @type {Normalisation} */
        this.normalisation = 'level';
        this.maskedVoxels = 0;
        /** @type {{ dim: number, starts: Uint32Array, voxels: Int32Array, mean: Float32Array }|null} */
        this.cells = null;
        /** @type {Map<string, Float32Array>} */
        this.kept = new Map();
    }

    /** @param {import('./nifti.js').NiftiValues} raw @param {number} voxel @returns {number} 0 for NaN and infinity. */
    value(raw, voxel) {
        const value = Number(raw[voxel]) * this.header.slope + this.header.intercept;
        return Number.isFinite(value) ? value : 0;
    }

    /** One pass through the file. @param {(share: number) => void} progress */
    async analyse(progress) {
        const { header, reader, mean } = this;
        const { frames } = header;
        // The cells whose values will set the range, at the coarsest resolution.
        const dim = SUPPORTED_VOXEL_DIMS[0];
        const sampling = new FieldSampling(header, dim, FRAME_SAMPLES);
        /** @type {Int32Array[]} */
        const inside = [];
        sampling.forEachCell((_, voxels) => { if (voxels.every((v) => v >= 0)) inside.push(Int32Array.from(voxels)); });
        if (!inside.length) throw new Error(`"${this.file.name}" does not overlap the brain. Register it to MNI152, then import it again.`);
        const step = Math.max(1, Math.floor(inside.length / STAT_CELLS));
        const cells = inside.filter((_, i) => i % step === 0);
        const stride = Math.max(1, Math.ceil(frames / STAT_FRAMES));
        const used = Math.ceil(frames / stride);
        const series = new Float32Array(cells.length * used);
        let negative = false;
        for (let n = 0; n < used; n++) {
            const raw = await reader.read(n * stride);
            for (let v = 0; v < mean.length; v++) {
                const value = this.value(raw, v);
                if (value < 0) negative = true;
                mean[v] += value / used;
            }
            cells.forEach((voxels, c) => {
                let sum = 0;
                for (let s = 0; s < voxels.length; s++) sum += this.value(raw, voxels[s]);
                series[c * used + n] = sum / voxels.length;
            });
            progress(n / used);
        }
        // The end of the file, which the stride may have stepped over: a truncated recording is refused now, not mid-playback.
        await reader.read(frames - 1);

        // The mask. Averages of signed data (a statistic) say nothing about where the head is; there, zero is background.
        const sample = Float32Array.from({ length: Math.min(mean.length, 100_000) }, (_, i) => mean[Math.floor((i * mean.length) / Math.min(mean.length, 100_000))]).sort();
        const low = percentile(sample, LOW_PERCENTILE), high = percentile(sample, HIGH_PERCENTILE);
        const threshold = negative ? 0 : Math.max(0, low + MASK_THRESHOLD * (high - low));
        for (let v = 0; v < mean.length; v++) {
            if (negative ? mean[v] !== 0 : mean[v] > threshold) this.maskedVoxels++;
            else mean[v] = 0;
        }
        /** @type {number[]} */
        const levels = [], changes = [], variations = [];
        cells.forEach((voxels, c) => {
            if (!voxels.every((v) => mean[v] !== 0)) return;
            const row = series.subarray(c * used, (c + 1) * used);
            const average = row.reduce((sum, value) => sum + value, 0) / used;
            let variance = 0;
            for (const value of row) {
                levels.push(value);
                changes.push(value / average - 1);
                variance += (value - average) ** 2 / used;
            }
            variations.push(Math.sqrt(variance) / Math.abs(average));
        });
        if (!levels.length) throw new Error(`"${this.file.name}" holds no signal inside the brain.`);
        const sortedLevels = Float32Array.from(levels).sort(), sortedChanges = Float32Array.from(changes).sort();
        // The high percentile, or a higher one when so little of the brain is active that it is no higher than the low end.
        const range = (/** @type {number} */ from, /** @type {Float32Array} */ sorted) => /** @type {[number, number]} */ (
            [from, [HIGH_PERCENTILE, 0.999, 1].map((p) => percentile(sorted, p)).find((to) => to > from) ?? from + 1]);
        this.range.level = range(percentile(sortedLevels, LOW_PERCENTILE), sortedLevels);
        // Falls below the average show as rest, not as half-lit.
        this.range.change = range(0, sortedChanges);
        const variation = percentile(Float32Array.from(variations).sort(), 0.5);
        this.normalisation = !negative && variation < RAW_SIGNAL_VARIATION ? 'change' : 'level';
        progress(1);
    }

    /** Each cell's masked voxels, and its average. Rebuilt when the field's resolution changes. @param {number} dim */
    cellsAt(dim) {
        if (this.cells?.dim === dim) return this.cells;
        const starts = new Uint32Array(voxelCountFor(dim) + 1);
        const averages = new Float32Array(voxelCountFor(dim));
        let voxels = new Int32Array(voxelCountFor(dim));
        let at = 0;
        new FieldSampling(this.header, dim, FRAME_SAMPLES).forEachCell((cell, samples) => {
            if (at + samples.length > voxels.length) {
                const larger = new Int32Array(voxels.length * 2 + samples.length);
                larger.set(voxels);
                voxels = larger;
            }
            const start = at;
            let sum = 0;
            for (let s = 0; s < samples.length; s++) {
                const v = samples[s];
                if (v < 0 || this.mean[v] === 0) continue;
                voxels[at++] = v;
                sum += this.mean[v];
            }
            starts[cell + 1] = at;
            averages[cell] = at > start ? sum / (at - start) : 0;
        });
        this.kept.clear();
        this.cells = { dim, starts, voxels: voxels.slice(0, at), mean: averages };
        return this.cells;
    }

    /**
     * One time point as a `dim³` field, 0 to 1, 0 outside the brain.
     * @param {number} index
     * @param {number} dim
     * @param {Normalisation} normalisation
     * @param {AbortSignal} [signal]
     * @returns {Promise<Float32Array<ArrayBuffer>>} The caller's to keep.
     */
    async frame(index, dim, normalisation, signal) {
        const cells = this.cellsAt(dim);
        const key = `${index} ${normalisation}`;
        const kept = this.kept.get(key);
        if (kept) return kept.slice();
        const raw = await this.reader.read(index, signal);
        const { starts, voxels, mean } = cells;
        const [low, high] = this.range[normalisation];
        const out = new Float32Array(voxelCountFor(dim));
        for (let cell = 0; cell < out.length; cell++) {
            const start = starts[cell], end = starts[cell + 1];
            if (start === end) continue;
            let sum = 0;
            for (let s = start; s < end; s++) sum += this.value(raw, voxels[s]);
            const level = sum / (end - start);
            const value = normalisation === 'change' ? level / mean[cell] - 1 : level;
            out[cell] = Math.max(0, Math.min(1, (value - low) / (high - low)));
        }
        if (index < KEPT_FRAMES) this.kept.set(key, out.slice());
        return out;
    }

    /** @returns {RecordingInfo} */
    info() {
        const { header, file, normalisation } = this;
        const warnings = spaceWarnings(header);
        let { frameSeconds } = header;
        if (!frameSeconds) {
            frameSeconds = DEFAULT_FRAME_SECONDS;
            warnings.push(`The header does not say how far apart the time points are; ${DEFAULT_FRAME_SECONDS} s is assumed.`);
        } else if (frameSeconds > 60) {
            warnings.push(`The header puts ${+frameSeconds.toPrecision(3)} s between time points; read as milliseconds.`);
            frameSeconds /= 1000;
        }
        const dim = SUPPORTED_VOXEL_DIMS[SUPPORTED_VOXEL_DIMS.length - 1];
        const { mean } = this.cellsAt(dim);
        const top = percentile(mean.filter((v) => v !== 0).map(Math.abs).sort(), HIGH_PERCENTILE) || 1;
        const seconds = header.frames * frameSeconds;
        return {
            id: idFromFileName(file.name),
            frames: header.frames,
            frameSeconds,
            normalisation,
            report: {
                file: file.name,
                summary: `${header.frames} time points, ${seconds >= 90 ? `${(seconds / 60).toFixed(1)} min` : `${+seconds.toFixed(1)} s`}`,
                notes: [
                    describeHeader(header),
                    `Every ${+frameSeconds.toPrecision(4)} s, blended in between.`,
                    `Brain mask: ${Math.round((100 * this.maskedVoxels) / this.mean.length)}% of the volume.`,
                ],
                warnings,
            },
            preview: { dim, values: Uint8Array.from(mean, (v) => Math.min(255, (Math.abs(v) / top) * 255)) },
        };
    }

    close() {
        this.reader.close();
        this.kept.clear();
        this.cells = null;
    }
}
