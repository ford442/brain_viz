// @ts-check
// src/telemetry/field-stats.js
// [Telemetry] What the field is doing, per region: mean, variance, peak, active
// fraction and centroid of the human and AI fields, and how the two co-vary —
// docs/field-telemetry.md.
//
// Regions come from the region atlas (docs/tensor-physics.md §3.1), so
// "frontal" here is the same set of voxels the field's physics calls frontal.
//
// computeFieldStats() is the CPU twin of the GPU pass
// (src/shaders/field-stats-compute.js): what the WebGL2 backend, the WASM engine
// and tensor playback use, and what the pass is tested against. Both fill one
// block of sums per label and hand it to fieldStatsFromSums().
//
// These are statistics of a simulation, not measurements of anyone's brain.

import { BRAIN_RANGE } from '../physics/tensor-field.js';
import { REGION_ZONE_COUNT } from '../anatomy/region-table.js';

/** @typedef {Readonly<import('../anatomy/region-atlas.js').RegionAtlas>} Atlas */

/** The regions every atlas has, whatever its labels: its §3.4 zones, zone 0 being `deep`. */
export const FIELD_REGIONS = Object.freeze(['frontal', 'occipital', 'parietal', 'temporal', 'deep']);

/** Region name by §3.4 zone. */
export const ZONE_REGIONS = Object.freeze(['deep', 'frontal', 'occipital', 'temporal', 'parietal']);

/** A region whose mean is below this has no centroid: it would be rounding, not a place. */
const SILENT = 1e-4;

/** A voxel is active above this. */
export const FIELD_ACTIVE_THRESHOLD = 0.1;

/**
 * The block of sums one label accumulates. X/Y/Z are activity × voxel index /
 * dim, so every addend is in [0, 1]; PEAK is a maximum, the rest are sums.
 */
export const STAT = Object.freeze({
    SUM: 0, SQUARE: 1, X: 2, Y: 3, Z: 4, ACTIVE: 5, PEAK: 6,
    /** Added to the above for the AI field. */
    AI: 7,
    CROSS: 14,
});
export const STATS_PER_LABEL = 15;

/**
 * @typedef {Object} FieldMoments One field in one region.
 * @property {number} mean
 * @property {number} variance
 * @property {number} peak
 * @property {number} active Fraction of the region's voxels above FIELD_ACTIVE_THRESHOLD.
 * @property {[number, number, number]|null} centroid Activity-weighted, field space (±BRAIN_RANGE); null when silent.
 */

/**
 * @typedef {Object} RegionStats
 * @property {string} name
 * @property {number} zone The §3.4 zone.
 * @property {number} count Voxels.
 * @property {FieldMoments} human
 * @property {FieldMoments} ai
 * @property {number} cross Mean of human × AI.
 * @property {number} correlation Pearson, over the region's voxels; 0 where either field is flat.
 */

/**
 * @typedef {Object} FieldStats One sample.
 * @property {number} time Simulated time of the field it describes (s).
 * @property {number} sequence Counts samples; set when it is published.
 * @property {number} dim
 * @property {string} atlasId
 * @property {RegionStats[]} labels One per row of the atlas's region table.
 * @property {Record<string, RegionStats>} regions The five FIELD_REGIONS.
 * @property {RegionStats} field The whole volume.
 */

/** @type {WeakMap<object, Uint32Array>} */
const LABEL_COUNTS = new WeakMap();

/** Voxels per label. Atlases are immutable, so once each. @param {Atlas} atlas */
function labelCounts(atlas) {
    let counts = LABEL_COUNTS.get(atlas);
    if (!counts) {
        counts = new Uint32Array(atlas.regions.length);
        for (let i = 0; i < atlas.labels.length; i++) counts[atlas.labels[i]]++;
        LABEL_COUNTS.set(atlas, counts);
    }
    return counts;
}

/** What the statistics read: the field's range, NaN as silence. @param {number} v */
const fieldValue = (v) => (v > 0 ? (v < 1 ? v : 1) : 0);

/**
 * @param {Float32Array} human
 * @param {Float32Array|null} ai
 * @param {Atlas} atlas At the fields' resolution.
 * @param {number} [time]
 * @returns {FieldStats}
 */
export function computeFieldStats(human, ai, atlas, time = 0) {
    const { dim, labels } = atlas;
    if (human.length !== labels.length || (ai && ai.length !== labels.length)) {
        throw new Error(`[Field Stats] the ${dim}³ atlas needs fields of ${labels.length} voxels, got ${human.length}${ai ? ` and ${ai.length}` : ''}.`);
    }
    const sums = new Float64Array(atlas.regions.length * STATS_PER_LABEL);
    let i = 0;
    for (let z = 0; z < dim; z++) {
        for (let y = 0; y < dim; y++) {
            for (let x = 0; x < dim; x++, i++) {
                const h = fieldValue(human[i]);
                const a = ai ? fieldValue(ai[i]) : 0;
                if (h === 0 && a === 0) continue;
                const base = labels[i] * STATS_PER_LABEL;
                accumulate(sums, base, h, x / dim, y / dim, z / dim);
                accumulate(sums, base + STAT.AI, a, x / dim, y / dim, z / dim);
                sums[base + STAT.CROSS] += h * a;
            }
        }
    }
    return fieldStatsFromSums(sums, atlas, time);
}

/**
 * One voxel of one field.
 * @param {Float64Array} sums
 * @param {number} at Where the field's sums start.
 * @param {number} v
 * @param {number} x Voxel position / dim, as are y and z.
 * @param {number} y
 * @param {number} z
 */
function accumulate(sums, at, v, x, y, z) {
    if (v === 0) return;
    sums[at + STAT.SUM] += v;
    sums[at + STAT.SQUARE] += v * v;
    sums[at + STAT.X] += v * x;
    sums[at + STAT.Y] += v * y;
    sums[at + STAT.Z] += v * z;
    if (v > FIELD_ACTIVE_THRESHOLD) sums[at + STAT.ACTIVE]++;
    if (v > sums[at + STAT.PEAK]) sums[at + STAT.PEAK] = v;
}

/**
 * @param {Float64Array} sums STATS_PER_LABEL values per row of the atlas.
 * @param {Atlas} atlas
 * @param {number} time
 * @returns {FieldStats}
 */
export function fieldStatsFromSums(sums, atlas, time) {
    const counts = labelCounts(atlas);
    const zones = Array.from({ length: REGION_ZONE_COUNT }, () => ({ block: new Float64Array(STATS_PER_LABEL), count: 0 }));
    const all = { block: new Float64Array(STATS_PER_LABEL), count: 0 };
    const labels = atlas.regions.map((row, label) => {
        const block = sums.subarray(label * STATS_PER_LABEL, (label + 1) * STATS_PER_LABEL);
        for (const total of [zones[row.zone], all]) {
            total.count += counts[label];
            merge(total.block, block);
        }
        return regionStats(row.name ?? `region-${label}`, row.zone, counts[label], block);
    });
    /** @type {Record<string, RegionStats>} */
    const regions = {};
    for (const name of FIELD_REGIONS) {
        const zone = ZONE_REGIONS.indexOf(name);
        regions[name] = regionStats(name, zone, zones[zone].count, zones[zone].block);
    }
    return { time, sequence: 0, dim: atlas.dim, atlasId: atlas.id, labels, regions, field: regionStats('field', 0, all.count, all.block) };
}

/** @param {Float64Array} into @param {Float64Array} from */
function merge(into, from) {
    for (let i = 0; i < STATS_PER_LABEL; i++) {
        if (i === STAT.PEAK || i === STAT.AI + STAT.PEAK) into[i] = Math.max(into[i], from[i]);
        else into[i] += from[i];
    }
}

/**
 * @param {string} name @param {number} zone @param {number} count @param {Float64Array} block
 * @returns {RegionStats}
 */
function regionStats(name, zone, count, block) {
    const n = Math.max(1, count);
    const human = moments(block, 0, n);
    const ai = moments(block, STAT.AI, n);
    const cross = block[STAT.CROSS] / n;
    const spread = Math.sqrt(human.variance * ai.variance);
    return {
        name, zone, count, human, ai, cross,
        // Below 1e-6 the spread is the GPU sums' rounding, not a pattern.
        correlation: spread > 1e-6 ? Math.max(-1, Math.min(1, (cross - human.mean * ai.mean) / spread)) : 0,
    };
}

/** @param {Float64Array} block @param {number} at @param {number} n @returns {FieldMoments} */
function moments(block, at, n) {
    const sum = block[at + STAT.SUM];
    const mean = sum / n;
    /** @param {number} s */
    const position = (s) => ((block[at + s] / sum) * 2 - 1) * BRAIN_RANGE;
    return {
        mean,
        variance: Math.max(0, block[at + STAT.SQUARE] / n - mean * mean),
        peak: block[at + STAT.PEAK],
        active: block[at + STAT.ACTIVE] / n,
        centroid: mean > SILENT ? [position(STAT.X), position(STAT.Y), position(STAT.Z)] : null,
    };
}

/**
 * Mean activity of one field in each of FIELD_REGIONS.
 * @param {Float32Array} tensor
 * @param {Atlas} atlas
 * @returns {Record<string, number>}
 */
export function regionMeans(tensor, atlas) {
    const { regions } = computeFieldStats(tensor, null, atlas);
    return Object.fromEntries(FIELD_REGIONS.map((name) => [name, regions[name].human.mean]));
}
