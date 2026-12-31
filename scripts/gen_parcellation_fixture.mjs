#!/usr/bin/env node
// scripts/gen_parcellation_fixture.mjs
// [Anatomy] What the C++ golden test compares its engine with over a loaded
// parcellation, at every resolution (tests/parcellation-scenario.js). Run by
// scripts/test_golden.sh into its build directory; not committed.
//
//   node scripts/gen_parcellation_fixture.mjs <directory>
//
// Per resolution: parcellation-<dim>.nwra (labels + table, tests/golden-atlases.js)
// and parcellation-<dim>.bin (the JS reference's field, float32 little-endian).
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { serializeRegionAtlas } from '../tests/golden-atlases.js';
import { runGoldenScenario } from '../tests/golden-scenario.js';
import { parcellationScenarios } from '../tests/parcellation-scenario.js';

const [directory] = process.argv.slice(2);
if (!directory) {
    console.error('Usage: node scripts/gen_parcellation_fixture.mjs <directory>');
    process.exit(2);
}
for (const scenario of await parcellationScenarios()) {
    writeFileSync(join(directory, `${scenario.name}.nwra`), serializeRegionAtlas(scenario.regionAtlas));
    const field = runGoldenScenario(scenario);
    writeFileSync(join(directory, `${scenario.name}.bin`), new Uint8Array(field.buffer, field.byteOffset, field.byteLength));
}
