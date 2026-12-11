// @ts-check
// src/anatomy/region-atlas.js
// [Anatomy] The region atlas: one label per voxel plus the table the labels
// index — docs/tensor-physics.md §3.1. This is the data the field's regional
// physics comes from, on every path:
//
//   - the JS reference stepper reads it directly (stepTensorField's
//     `regionAtlas`), so the WebGL2 fallback and the golden fixtures do;
//   - the WebGPU renderer uploads the labels as an r8uint 3D texture and the
//     table as a uniform array (src/brain-renderer/pipelines.js), which the
//     coarse step, the fine brick and the render shaders read;
//   - the C++ engine receives both through bte_set_region_atlas().
//
// Nothing here knows any anatomy. Atlases come from generators (the built-in
// procedural one, src/anatomy/procedural-atlas.js) or, later, from loaded
// parcellations; this module only validates, resamples and packs them.

import { assertVoxelDim, voxelCountFor } from '../voxel-dim.js';
import { REGION_ROW_FLOATS, REGION_TABLE_ROWS, REGION_ZONE_COUNT } from './region-table.js';

/**
 * A validated, immutable region atlas at one field resolution. Treat `labels`
 * as read-only: createRegionAtlas() copies what it is given, so nothing the
 * caller holds aliases it.
 *
 * @typedef {Object} RegionAtlas
 * @property {string} id - Stable identifier ('procedural', an atlas file's name…).
 * @property {number} dim - Field resolution the labels are at (a SUPPORTED_VOXEL_DIMS member).
 * @property {Uint8Array} labels - `dim³` labels, `z·dim² + y·dim + x`; each indexes `regions`.
 * @property {ReadonlyArray<Readonly<import('../physics/tensor-field.js').RegionRow>>} regions - The region table, 1 to REGION_TABLE_ROWS rows.
 * @property {((dim: number) => RegionAtlas)|null} generator - Rebuilds this atlas exactly at another
 *   resolution (a rule-based atlas), or null for a fixed label volume, which resampleRegionAtlas()
 *   mode-filters instead.
 */

/**
 * Bounds on a row, from the spec (§3.1). They are what keeps the §3.4 and
 * §6.7 arguments true for any atlas, not only the procedural one:
 *   - decay in [0.5, 1]: `1 - (1 - decay)` is exact there (Sterbenz), which is
 *     what makes the neuromodulator defaults an identity (§6.1); above 1 it
 *     would be gain;
 *   - diffusion in [0, 0.25]: §6.7 mixes toward the upstream voxel by
 *     `diffusion · 0.4`, scaled by at most 4 (§3.4) and 1.32 (§6.5) — 0.53,
 *     so the mix never overshoots;
 *   - flowBias in [−1, 1].
 */
export const REGION_ROW_LIMITS = Object.freeze({
    decay: Object.freeze([0.5, 1.0]),
    diffusion: Object.freeze([0.0, 0.25]),
    flowBias: Object.freeze([-1.0, 1.0]),
});

/**
 * @param {unknown} row
 * @param {number} index
 * @returns {Readonly<import('../physics/tensor-field.js').RegionRow>}
 */
function validateRegionRow(row, index) {
    if (!row || typeof row !== 'object') throw new Error(`[Region Atlas] region ${index} is not an object.`);
    const r = /** @type {Record<string, unknown>} */ (row);
    const zone = r.zone;
    if (!Number.isInteger(zone) || /** @type {number} */ (zone) < 0 || /** @type {number} */ (zone) >= REGION_ZONE_COUNT) {
        throw new Error(`[Region Atlas] region ${index}: zone must be an integer in [0, ${REGION_ZONE_COUNT - 1}], got ${String(zone)}.`);
    }
    /** @type {Record<string, number>} */
    const values = {};
    for (const [key, [lo, hi]] of Object.entries(REGION_ROW_LIMITS)) {
        const v = r[key];
        if (typeof v !== 'number' || !Number.isFinite(v) || v < lo || v > hi) {
            throw new Error(`[Region Atlas] region ${index}: ${key} must be a number in [${lo}, ${hi}], got ${String(v)}.`);
        }
        values[key] = v;
    }
    const name = typeof r.name === 'string' && r.name ? r.name : `region-${index}`;
    return Object.freeze({
        name,
        zone: /** @type {number} */ (zone),
        decay: values.decay,
        diffusion: values.diffusion,
        flowBias: values.flowBias,
    });
}

/**
 * Validate and freeze an atlas. Throws on anything the field could not step
 * with: a dim the engine does not support, a label volume of the wrong size,
 * a table that is empty, longer than REGION_TABLE_ROWS or has a row outside
 * REGION_ROW_LIMITS, or a label with no row.
 *
 * Row values are kept exactly as given (doubles): the JS reference steps in
 * double, and the procedural rows must reach it as the same literals the
 * golden fixtures were made with. The GPU and C++ copies are float32
 * (packRegionTable()).
 *
 * @param {{id: string, dim: number, labels: Uint8Array,
 *          regions: ReadonlyArray<import('../physics/tensor-field.js').RegionRow>,
 *          generator?: ((dim: number) => RegionAtlas)|null}} spec
 * @returns {Readonly<RegionAtlas>}
 */
export function createRegionAtlas({ id, dim, labels, regions, generator = null }) {
    if (typeof id !== 'string' || !id) throw new Error('[Region Atlas] an atlas needs a non-empty id.');
    assertVoxelDim(dim, `region atlas '${id}'`);
    const count = voxelCountFor(dim);
    if (!(labels instanceof Uint8Array) || labels.length !== count) {
        throw new Error(`[Region Atlas] '${id}': expected a Uint8Array of ${count} labels for ${dim}³, got ${labels?.length ?? String(labels)}.`);
    }
    if (!Array.isArray(regions) || regions.length < 1 || regions.length > REGION_TABLE_ROWS) {
        throw new Error(`[Region Atlas] '${id}': the region table needs 1 to ${REGION_TABLE_ROWS} rows.`);
    }
    const rows = Object.freeze(regions.map(validateRegionRow));
    let maxLabel = 0;
    for (let i = 0; i < count; i++) if (labels[i] > maxLabel) maxLabel = labels[i];
    if (maxLabel >= rows.length) {
        throw new Error(`[Region Atlas] '${id}': label ${maxLabel} has no row (the table has ${rows.length}).`);
    }
    return Object.freeze({ id, dim, labels: new Uint8Array(labels), regions: rows, generator });
}

/**
 * The region table as float32 rows of (decay, diffusion, flowBias, zone) —
 * the GPU uniform (`rows` = REGION_TABLE_ROWS) and the C ABI (`rows` = the
 * atlas's own row count). Rows past the table repeat row 0, so even a label
 * that validation somehow let through reads a real region, not zeros.
 *
 * @param {ReadonlyArray<Readonly<import('../physics/tensor-field.js').RegionRow>>} regions
 * @param {number} [rows]
 * @returns {Float32Array}
 */
export function packRegionTable(regions, rows = REGION_TABLE_ROWS) {
    const out = new Float32Array(rows * REGION_ROW_FLOATS);
    for (let i = 0; i < rows; i++) {
        const r = regions[i < regions.length ? i : 0];
        out.set([r.decay, r.diffusion, r.flowBias, r.zone], i * REGION_ROW_FLOATS);
    }
    return out;
}

/**
 * What the C++ engine needs of an atlas (bte_set_region_atlas): the labels and
 * exactly its own rows. Structured-cloneable, so the WASM proxy can post it to
 * the engine's worker (an atlas's `generator` cannot cross).
 *
 * @param {Readonly<RegionAtlas>} atlas
 * @returns {{dim: number, labels: Uint8Array, table: Float32Array}}
 */
export function regionAtlasPayload(atlas) {
    return { dim: atlas.dim, labels: atlas.labels, table: packRegionTable(atlas.regions, atlas.regions.length) };
}

/**
 * Per target cell on one axis: the source cells it overlaps and by how much,
 * in units of 1 / (sourceDim · targetDim) so every weight is an exact integer.
 * Cell t of the target spans [t·S, (t+1)·S); cell s of the source [s·T, (s+1)·T).
 *
 * @param {number} sourceDim
 * @param {number} targetDim
 * @returns {{spans: Array<Array<[number, number]>>, centre: Int32Array}}
 */
function axisOverlaps(sourceDim, targetDim) {
    const S = sourceDim, T = targetDim;
    /** @type {Array<Array<[number, number]>>} */
    const spans = [];
    const centre = new Int32Array(T);
    for (let t = 0; t < T; t++) {
        const lo = t * S, hi = (t + 1) * S;
        /** @type {Array<[number, number]>} */
        const cells = [];
        for (let s = Math.floor(lo / T); s * T < hi; s++) {
            const w = Math.min(hi, (s + 1) * T) - Math.max(lo, s * T);
            if (w > 0) cells.push([s, w]);
        }
        spans.push(cells);
        // The source cell holding the target cell's centre (the tie-break).
        centre[t] = Math.min(S - 1, Math.floor(((2 * t + 1) * S) / (2 * T)));
    }
    return { spans, centre };
}

/**
 * Resample a label volume by **mode filter**, never by interpolation: a label
 * is a name, and the average of "frontal" and "occipital" is not "temporal".
 * Each target cell takes the label covering most of its volume (overlaps are
 * exact integers); a tie goes to the label at the cell's centre when it is
 * among the tied, else to the lowest tied label. Deterministic, and exact for
 * integer ratios: upsampling replicates, and 32 → 64 → 32 is the identity.
 *
 * @param {Uint8Array} labels - `sourceDim³` labels
 * @param {number} sourceDim
 * @param {number} targetDim
 * @returns {Uint8Array} `targetDim³` labels
 */
export function resampleLabels(labels, sourceDim, targetDim) {
    if (labels.length !== sourceDim ** 3) {
        throw new Error(`[Region Atlas] resampleLabels: expected ${sourceDim ** 3} labels for ${sourceDim}³, got ${labels.length}.`);
    }
    if (sourceDim === targetDim) return new Uint8Array(labels);
    const { spans, centre } = axisOverlaps(sourceDim, targetDim);
    const S = sourceDim, S2 = S * S, T = targetDim;
    const out = new Uint8Array(T * T * T);
    const weight = new Float64Array(REGION_TABLE_ROWS);
    /** @type {number[]} */
    const touched = [];
    for (let z = 0; z < T; z++) {
        for (let y = 0; y < T; y++) {
            for (let x = 0; x < T; x++) {
                for (const [sz, wz] of spans[z]) {
                    for (const [sy, wy] of spans[y]) {
                        const base = sz * S2 + sy * S;
                        const wzy = wz * wy;
                        for (const [sx, wx] of spans[x]) {
                            const label = labels[base + sx];
                            if (weight[label] === 0) touched.push(label);
                            weight[label] += wzy * wx;
                        }
                    }
                }
                let best = -1;
                let bestWeight = -1;
                for (const label of touched) {
                    const w = weight[label];
                    if (w > bestWeight || (w === bestWeight && label < best)) { best = label; bestWeight = w; }
                }
                const atCentre = labels[centre[z] * S2 + centre[y] * S + centre[x]];
                out[z * T * T + y * T + x] = weight[atCentre] === bestWeight ? atCentre : best;
                for (const label of touched) weight[label] = 0;
                touched.length = 0;
            }
        }
    }
    return out;
}

/**
 * The same atlas at another field resolution — what setVoxelDim() calls on
 * both backends. A rule-based atlas is regenerated (exact at every dim: the
 * procedural lobes at 64³ are the rules evaluated at 64³, not a 32³ volume
 * blown up); a fixed label volume is mode-filtered (resampleLabels()).
 * Returns `atlas` itself when it is already at `dim`.
 *
 * @param {Readonly<RegionAtlas>} atlas
 * @param {number} dim
 * @returns {Readonly<RegionAtlas>}
 */
export function resampleRegionAtlas(atlas, dim) {
    assertVoxelDim(dim, 'resampleRegionAtlas');
    if (atlas.dim === dim) return atlas;
    if (atlas.generator) {
        const regenerated = atlas.generator(dim);
        if (regenerated.dim !== dim) {
            throw new Error(`[Region Atlas] '${atlas.id}': its generator returned ${regenerated.dim}³ for ${dim}³.`);
        }
        return regenerated;
    }
    return createRegionAtlas({
        id: atlas.id,
        dim,
        labels: resampleLabels(atlas.labels, atlas.dim, dim),
        regions: atlas.regions,
    });
}
