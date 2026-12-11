// @ts-check
// src/anatomy/region-table.js
// [Anatomy] The shape of the §3.1 region table (docs/tensor-physics.md), as
// numbers every consumer of the region atlas shares: the JS reference
// stepper, the WGSL helpers (render-shared.js REGION_ATLAS_HELPERS), the GPU
// upload, and — through the generated wasm/brain_tensor_params.h — the C++
// engine. Dependency-free on purpose, so a shader module can import it without
// pulling in the physics.

/**
 * Rows in the region table. Labels are one byte per voxel, so a label can
 * name at most 256 regions; the GPU table is always this long (unused rows
 * repeat row 0), the C ABI takes only the rows an atlas uses.
 */
export const REGION_TABLE_ROWS = 256;

/** Floats per row: (decay, diffusion, flowBias, zone). */
export const REGION_ROW_FLOATS = 4;

/** Bytes in the GPU region table: a uniform `array<vec4<f32>, REGION_TABLE_ROWS>`. */
export const REGION_TABLE_BYTE_SIZE = REGION_TABLE_ROWS * REGION_ROW_FLOATS * 4;

/**
 * §3.4 zones a row may name: 0 (no lobe) and the four `retentionBias` lobes.
 * A row's `zone` picks the lobe whose retention modulates it, so many labels
 * can share a zone (a parcellation has dozens of frontal parcels).
 */
export const REGION_ZONE_COUNT = 5;
