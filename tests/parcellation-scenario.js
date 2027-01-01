// tests/parcellation-scenario.js
// [Anatomy] Golden scenarios over a loaded parcellation: the shipped cortex, taken
// through the importer, at every field resolution. No fixtures are committed for
// them (64³ is a megabyte): scripts/gen_parcellation_fixture.mjs writes them for
// the C++ test when it runs, and scripts/wgsl_oracle.mjs steps them live.
import { openAsBlob } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { importCortex } from '../src/anatomy/cortex-glb.js';
import { atlasFromVolumes } from '../src/anatomy/loaded-atlas.js';
import { SUPPORTED_VOXEL_DIMS } from '../src/voxel-dim.js';
import { NEUROMOD_SCENARIO } from './golden-scenario.js';

const CORTEX = fileURLToPath(new URL('../public/anatomy/mni152-cortex.glb', import.meta.url));

/**
 * The neuromod run with the §6.5 cascade off, as in STIMULI_SCENARIO: among this
 * many voxels some would sit on its gate, where rounding decides (§9).
 * Mirrored by Scenario::Parcellation in wasm/tests/golden_step_test.cpp.
 */
export async function parcellationScenarios() {
    const file = Object.assign(await openAsBlob(CORTEX), { name: 'mni152-cortex.glb' });
    const { id, parcellation } = await importCortex(/** @type {any} */ (file), { maxTriangles: Infinity });
    return SUPPORTED_VOXEL_DIMS.map((voxelDim) => ({
        ...NEUROMOD_SCENARIO,
        name: `parcellation-${voxelDim}`,
        voxelDim,
        regionAtlas: atlasFromVolumes({ id, ...parcellation }, voxelDim),
        params: { ...NEUROMOD_SCENARIO.params, spikeThreshold: 2.0 },
    }));
}
