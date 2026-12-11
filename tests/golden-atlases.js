// tests/golden-atlases.js
// [Anatomy] The region atlases behind the golden fixtures, and the tiny binary
// format the C++ golden test reads them in (docs/tensor-physics.md §9).
//
// The C++ engine has no atlas generator of its own — the procedural rules
// exist once, in src/anatomy/procedural-atlas.js — so the golden test cannot
// rebuild an atlas the way it rebuilds the reference tract field. It loads the
// label volume and table from tests/fixtures/region-atlas-<id>-<dim>.nwra
// instead, which scripts/gen_tensor_fixture.mjs writes from the generators
// below and tests/test_region_atlas.js re-derives byte for byte.
//
// NWRA v1 (little-endian):
//   0   'NWRA'                      4 bytes
//   4   u32 version = 1
//   8   u32 dim
//   12  u32 rows                    region-table rows
//   16  f32[rows × 4]               (decay, diffusion, flowBias, zone) — packRegionTable()
//   …   u8[dim³]                    labels, z·dim² + y·dim + x
import { createRegionAtlas, packRegionTable } from '../src/anatomy/region-atlas.js';
import { makeProceduralAtlas, PROCEDURAL_ATLAS_ID } from '../src/anatomy/procedural-atlas.js';
import { ZONE_DEFAULT, ZONE_FRONTAL, ZONE_OCCIPITAL, ZONE_PARIETAL, ZONE_TEMPORAL } from '../src/physics/tensor-field.js';

export const SHELL_ATLAS_ID = 'shells-v1';

/**
 * A synthetic, deliberately non-box atlas: an ellipsoidal shell around a core,
 * cut by oblique planes. It exists to exercise the lookup, so its table does
 * what the procedural one never does — two labels in one zone with different
 * physics (prefrontal left/right), a flow bias outside the frontal zone
 * (somatosensory, §6.7), a positive flow bias that must be inert (cingulate),
 * and a zone-0 row that is not the Default physics (core). Not anatomy.
 *
 * The values are otherwise arbitrary, with one constraint: no voxel may sit on
 * the §6.5 cascade gate at the last step. The gate ramps over
 * CASCADE_GATE_WIDTH, a slope of ~150, so a voxel crossing it turns the
 * expected ~1e-5 float32-vs-double difference (§8.3) into a few 1e-3 and fails
 * the C++ comparison with no drift at all. prefrontal-right was first 0.985;
 * that put one voxel on the gate at step 23 (2.9e-3; the next-worst voxel was
 * 4.9e-4, like baseline-v1). Change a value here only with a clean
 * `npm run test:golden`.
 */
export const SHELL_REGIONS = Object.freeze([
    { name: 'outside', zone: ZONE_DEFAULT, decay: 0.96, diffusion: 0.1, flowBias: 0.0 },
    { name: 'core', zone: ZONE_DEFAULT, decay: 0.97, diffusion: 0.08, flowBias: 0.0 },
    { name: 'prefrontal-left', zone: ZONE_FRONTAL, decay: 0.995, diffusion: 0.14, flowBias: -1.0 },
    { name: 'prefrontal-right', zone: ZONE_FRONTAL, decay: 0.98, diffusion: 0.16, flowBias: 0.0 },
    { name: 'visual', zone: ZONE_OCCIPITAL, decay: 0.93, diffusion: 0.05, flowBias: 0.0 },
    { name: 'auditory', zone: ZONE_TEMPORAL, decay: 0.955, diffusion: 0.09, flowBias: 0.0 },
    { name: 'somatosensory', zone: ZONE_PARIETAL, decay: 0.945, diffusion: 0.11, flowBias: -0.5 },
    { name: 'cingulate', zone: ZONE_FRONTAL, decay: 0.99, diffusion: 0.07, flowBias: 0.3 },
]);

/**
 * Label of the cell centred at normalised (u, v, w) ∈ (−1, 1)³. Only +, −, ×,
 * ÷ and comparisons, so it is the same in every JavaScript engine.
 */
function shellLabel(u, v, w) {
    const r2 = (u / 0.9) ** 2 + (v / 0.75) ** 2 + (w / 0.95) ** 2;
    if (r2 > 1) return 0;
    if (r2 < 0.3) return 1;
    if (Math.abs(u) < 0.12 && v > 0.1) return 7;
    if (w + 0.35 * v > 0.35) return u < 0 ? 2 : 3;
    if (w - 0.25 * v < -0.45) return 4;
    if (Math.abs(u) > 0.55 + 0.2 * v) return 5;
    if (v > 0.25 - 0.3 * w) return 6;
    return 1;
}

/** The shells atlas at `dim` (rule-based: its generator regenerates it). */
export function makeShellAtlas(dim) {
    const labels = new Uint8Array(dim ** 3);
    const c = (i) => (2 * i + 1) / dim - 1;
    let index = 0;
    for (let z = 0; z < dim; z++) {
        for (let y = 0; y < dim; y++) {
            for (let x = 0; x < dim; x++) labels[index++] = shellLabel(c(x), c(y), c(z));
        }
    }
    return createRegionAtlas({ id: SHELL_ATLAS_ID, dim, labels, regions: SHELL_REGIONS, generator: makeShellAtlas });
}

/** Every atlas a golden scenario may name, by id. */
export const GOLDEN_ATLASES = Object.freeze({
    [PROCEDURAL_ATLAS_ID]: makeProceduralAtlas,
    [SHELL_ATLAS_ID]: makeShellAtlas,
});

/** File stem of an atlas fixture under tests/fixtures/. */
export function atlasFixtureStem(id, dim) {
    return `region-atlas-${id}-${dim}`;
}

/**
 * NWRA v1 bytes for an atlas (format at the top of this file).
 * @param {Readonly<import('../src/anatomy/region-atlas.js').RegionAtlas>} atlas
 * @returns {Uint8Array}
 */
export function serializeRegionAtlas(atlas) {
    const rows = atlas.regions.length;
    const table = packRegionTable(atlas.regions, rows);
    const bytes = new Uint8Array(16 + table.byteLength + atlas.labels.length);
    const view = new DataView(bytes.buffer);
    bytes.set([0x4e, 0x57, 0x52, 0x41], 0); // 'NWRA'
    view.setUint32(4, 1, true);
    view.setUint32(8, atlas.dim, true);
    view.setUint32(12, rows, true);
    table.forEach((v, i) => view.setFloat32(16 + i * 4, v, true));
    bytes.set(atlas.labels, 16 + table.byteLength);
    return bytes;
}
