// @ts-check
// src/anatomy/procedural-atlas.js
// [Anatomy] The built-in procedural atlas: the stylised lobes the field has
// always had, as data — docs/tensor-physics.md §3.1.1.
//
// The four coordinate rules below used to be written three times (the JS
// reference, the C++ engine and WGSL), each evaluating them per voxel per
// step. They are now written once, here, and evaluated once per resolution to
// build a label volume; every stepper reads the labels. That is what lets a
// real parcellation replace them without a line of physics changing.
//
// This is the zero-download first-run atlas and the one the golden fixtures
// predating the atlas were made with: it reproduces the old boxes exactly
// (the baseline fixtures did not move when the lookup replaced the tests).
// Do not add a copy of these rules anywhere else; tests/test_region_atlas.js
// fails if one appears in src/, wasm/ or scripts/.

import {
    DEFAULT_REGION,
    ZONE_FRONTAL,
    ZONE_OCCIPITAL,
    ZONE_PARIETAL,
    ZONE_TEMPORAL,
    voxelToWorld,
} from '../physics/tensor-field.js';
import { voxelCountFor } from '../voxel-dim.js';
import { createRegionAtlas } from './region-atlas.js';

const fr = Math.fround;

export const PROCEDURAL_ATLAS_ID = 'procedural';

/**
 * §3.1.1 The procedural region table. Label i is row i; labels equal the §3.4
 * zones here, which a loaded parcellation's need not.
 */
export const PROCEDURAL_REGIONS = Object.freeze([
    DEFAULT_REGION,
    Object.freeze({ name: 'frontal', zone: ZONE_FRONTAL, decay: 0.998, diffusion: 0.15, flowBias: -1.0 }),
    Object.freeze({ name: 'occipital', zone: ZONE_OCCIPITAL, decay: 0.92, diffusion: 0.04, flowBias: 0.0 }),
    Object.freeze({ name: 'temporal', zone: ZONE_TEMPORAL, decay: 0.95, diffusion: 0.1, flowBias: 0.0 }),
    Object.freeze({ name: 'parietal', zone: ZONE_PARIETAL, decay: 0.94, diffusion: 0.12, flowBias: 0.0 }),
]);

/**
 * §3.1.1 The procedural rules: the label of the voxel at §4.1 world position
 * (wx, wy, wz), tested in this order. The one place they are written.
 *
 * The boundaries are compared against the *float32* value of each literal, at
 * float32 positions (voxelToWorld): a voxel centre often lands exactly on a
 * boundary (wy = 0.6 for y = 22 at dim 32), and float32 0.6 is 0.6000000238…,
 * so `wy > 0.6` is true in double and false in float. §8.3.
 *
 * @param {number} wx
 * @param {number} wy
 * @param {number} wz
 * @returns {number} a PROCEDURAL_REGIONS index
 */
export function proceduralRegionLabel(wx, wy, wz) {
    if (wz > fr(0.5)) return 1;            // frontal
    if (wz < fr(-0.5)) return 2;           // occipital
    if (Math.abs(wx) > fr(0.8)) return 3;  // temporal
    if (wy > fr(0.6)) return 4;            // parietal
    return 0;                              // default
}

/**
 * The procedural atlas at `dim`. Its generator is itself, so a resolution
 * change re-evaluates the rules at the new dim instead of resampling labels.
 *
 * @param {number} dim
 * @returns {Readonly<import('./region-atlas.js').RegionAtlas>}
 */
export function makeProceduralAtlas(dim) {
    const labels = new Uint8Array(voxelCountFor(dim));
    const world = Array.from({ length: dim }, (_, i) => voxelToWorld(i, dim));
    let index = 0;
    for (let z = 0; z < dim; z++) {
        for (let y = 0; y < dim; y++) {
            for (let x = 0; x < dim; x++) {
                labels[index++] = proceduralRegionLabel(world[x], world[y], world[z]);
            }
        }
    }
    return createRegionAtlas({ id: PROCEDURAL_ATLAS_ID, dim, labels, regions: PROCEDURAL_REGIONS, generator: makeProceduralAtlas });
}
