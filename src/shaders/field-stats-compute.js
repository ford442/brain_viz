// src/shaders/field-stats-compute.js
// [Telemetry] Region statistics of the field, on the GPU (docs/field-telemetry.md).
// The CPU twin is computeFieldStats() (src/telemetry/field-stats.js).
//
// WGSL has no float atomics, so the sums are fixed point: every addend is in
// [0, 1] and is rounded to 1 / STATS_SCALE. A workgroup covers a 16³ block, so
// its u32 sums reach at most 4096 · 2^19 = 2^31; adding them to the totals
// carries into a second word, which leaves the totals 64 bits. Integer addition
// commutes, so the result does not depend on scheduling.
//
// Each invocation sums a 4³ sub-block in private variables and touches the
// shared sums only when the label changes: a region is usually one label for
// thousands of voxels, and 64 invocations adding to the same atomic per voxel
// is what would make this pass slow.
import { REGION_TABLE_ROWS } from '../anatomy/region-table.js';
import { FIELD_ACTIVE_THRESHOLD, STAT, STATS_PER_LABEL } from '../telemetry/field-stats.js';

/** Fixed-point units per 1.0. */
const STATS_SCALE = 2 ** 19;

/** Edge of the block one workgroup covers. */
export const STATS_BLOCK = 16;

/** Words per label in the totals: low and high of each statistic. */
export const STATS_LABEL_WORDS = STATS_PER_LABEL * 2;

export const fieldStatsShader = `
const STATS_PER_LABEL: u32 = ${STATS_PER_LABEL}u;
const BLOCK_WORDS: u32 = ${REGION_TABLE_ROWS * STATS_PER_LABEL}u;
const STATS_SCALE: f32 = ${STATS_SCALE}.0;
const NO_LABEL: u32 = 0xffffffffu;

@group(0) @binding(0) var<storage, read> humanField: array<f32>;
@group(0) @binding(1) var<storage, read> aiField: array<f32>;
@group(0) @binding(2) var regionLabels: texture_3d<u32>;
@group(0) @binding(3) var<storage, read_write> totals: array<atomic<u32>>;

var<workgroup> blockSums: array<atomic<u32>, ${REGION_TABLE_ROWS * STATS_PER_LABEL}>;
var<private> own: array<u32, ${STATS_PER_LABEL}>;

fn isPeak(stat: u32) -> bool {
    return stat == ${STAT.PEAK}u || stat == ${STAT.AI + STAT.PEAK}u;
}

fn fixedPoint(v: f32) -> u32 {
    return u32(v * STATS_SCALE + 0.5);
}

// The field's range; a NaN reads as silence.
fn fieldValue(v: f32) -> f32 {
    return select(0.0, min(v, 1.0), v > 0.0);
}

fn addField(at: u32, v: f32, p: vec3<f32>) {
    own[at + ${STAT.SUM}u] += fixedPoint(v);
    own[at + ${STAT.SQUARE}u] += fixedPoint(v * v);
    own[at + ${STAT.X}u] += fixedPoint(v * p.x);
    own[at + ${STAT.Y}u] += fixedPoint(v * p.y);
    own[at + ${STAT.Z}u] += fixedPoint(v * p.z);
    own[at + ${STAT.ACTIVE}u] += select(0u, 1u, v > ${FIELD_ACTIVE_THRESHOLD});
    own[at + ${STAT.PEAK}u] = max(own[at + ${STAT.PEAK}u], fixedPoint(v));
}

fn flushOwn(label: u32) {
    for (var stat = 0u; stat < STATS_PER_LABEL; stat++) {
        let value = own[stat];
        own[stat] = 0u;
        if (value == 0u) { continue; }
        let at = label * STATS_PER_LABEL + stat;
        if (isPeak(stat)) {
            atomicMax(&blockSums[at], value);
        } else {
            atomicAdd(&blockSums[at], value);
        }
    }
}

@compute @workgroup_size(4, 4, 4)
fn main(
    @builtin(workgroup_id) block: vec3<u32>,
    @builtin(local_invocation_id) cell: vec3<u32>,
    @builtin(local_invocation_index) lane: u32,
) {
    let dim = textureDimensions(regionLabels).x;
    let origin = block * ${STATS_BLOCK}u + cell * 4u;
    var current = NO_LABEL;
    for (var i = 0u; i < 64u; i++) {
        let v = origin + vec3<u32>(i & 3u, (i >> 2u) & 3u, i >> 4u);
        if (any(v >= vec3<u32>(dim))) { continue; }
        let index = (v.z * dim + v.y) * dim + v.x;
        let human = fieldValue(humanField[index]);
        let ai = fieldValue(aiField[index]);
        if (human == 0.0 && ai == 0.0) { continue; }
        let label = textureLoad(regionLabels, v, 0).r;
        if (label != current) {
            if (current != NO_LABEL) { flushOwn(current); }
            current = label;
        }
        let p = vec3<f32>(v) / f32(dim);
        addField(0u, human, p);
        addField(${STAT.AI}u, ai, p);
        own[${STAT.CROSS}u] += fixedPoint(human * ai);
    }
    if (current != NO_LABEL) { flushOwn(current); }

    workgroupBarrier();

    for (var at = lane; at < BLOCK_WORDS; at += 64u) {
        let value = atomicLoad(&blockSums[at]);
        if (value == 0u) { continue; }
        if (isPeak(at % STATS_PER_LABEL)) {
            atomicMax(&totals[at * 2u], value);
        } else {
            let before = atomicAdd(&totals[at * 2u], value);
            if (before + value < before) { atomicAdd(&totals[at * 2u + 1u], 1u); }
        }
    }
}
`;

/**
 * The totals as the sums fieldStatsFromSums() takes.
 * @param {Uint32Array} words STATS_LABEL_WORDS per label.
 * @returns {Float64Array}
 */
export function decodeFieldStats(words) {
    const sums = new Float64Array(words.length / 2);
    for (let i = 0; i < sums.length; i++) {
        const raw = words[i * 2] + words[i * 2 + 1] * 2 ** 32;
        const stat = i % STATS_PER_LABEL;
        const isCount = stat === STAT.ACTIVE || stat === STAT.AI + STAT.ACTIVE;
        sums[i] = isCount ? raw : raw / STATS_SCALE;
    }
    return sums;
}
