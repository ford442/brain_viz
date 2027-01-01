// tests/test_anatomy_assets.js
// The shipped cortex and the script that builds one: licences recorded, bytes
// reproducible, and a synthetic brain that comes out the right way round.

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { openAsBlob, readFileSync, readdirSync } from 'node:fs';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { buildCortex } from '../scripts/build_anatomy_assets.mjs';
import { importCortex } from '../src/anatomy/cortex-glb.js';
import { FIELD_HALF_EXTENT, HEMISPHERE_X, engineToVoxel, mniToEngine } from '../src/anatomy/space.js';
import { asFile, buildNifti, mniGrid } from './nifti-builder.js';

/** @param {number} voxel @param {number} dim @returns {number[]} Engine x, y, z. */
const voxelToEngine = (voxel, dim) => [voxel % dim, Math.floor(voxel / dim) % dim, Math.floor(voxel / dim ** 2)]
    .map((cell) => ((cell + 0.5) / dim * 2 - 1) * FIELD_HALF_EXTENT);

const DIR = fileURLToPath(new URL('../public/anatomy/', import.meta.url));

await test('Every shipped anatomical file is listed with its licence and checksum', () => {
    const licences = readFileSync(join(DIR, 'LICENSES.md'), 'utf8');
    for (const name of readdirSync(DIR).filter((file) => file !== 'LICENSES.md')) {
        const section = licences.split(/^## /m).find((part) => part.startsWith(`\`${name}\``));
        assert.ok(section, `${name} is not in LICENSES.md`);
        assert.ok(section.includes(createHash('sha256').update(readFileSync(join(DIR, name))).digest('hex')), `${name} is not the file LICENSES.md describes`);
    }
});

await test('The shipped cortex loads: in MNI space, labelled on both sides, within what WebGPU draws', async () => {
    const file = Object.assign(await openAsBlob(join(DIR, 'mni152-cortex.glb')), { name: 'mni152-cortex.glb' });
    const cortex = await importCortex(file, { maxTriangles: 300000 });
    assert.deepEqual(cortex.report.warnings, []);
    assert.equal(cortex.indices.length / 3, 99920);
    assert.equal(cortex.parcellation.regions.length, 101);
    for (const dim of [32, 48, 64]) {
        const { volumes: { [dim]: labels }, regions } = cortex.parcellation;
        assert.equal(new Set(labels).size, 101, `every parcel is in the field at ${dim}³`);
        // Every LH parcel lies on the left, at engine x > 0, and every RH parcel on the right;
        // the visual parcels lie behind the frontal ones.
        const mean = (pattern, axis) => {
            const at = [...labels.keys()].filter((voxel) => pattern.test(regions[labels[voxel]].name));
            return at.reduce((sum, voxel) => sum + voxelToEngine(voxel, dim)[axis], 0) / at.length;
        };
        for (const { name } of regions.slice(1)) {
            assert.equal(Math.sign(mean(new RegExp(`^${name}$`), 0)), name.includes('_LH_') ? HEMISPHERE_X.left : HEMISPHERE_X.right, `${name} at ${dim}³`);
        }
        assert.ok(mean(/_Vis_/, 2) < -0.5 && mean(/_PFC/, 2) > 0.5, `front and back at ${dim}³`);
    }
});

await test('The build script keeps left on the left, whatever the axes of its volumes', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'nw-anatomy-'));
    try {
        // An egg with a bump on the left, and a label on it.
        const solid = ([r, a, s]) => Math.hypot(r / 60, (a + 18) / 80, (s - 8) / 60) < 1 || Math.hypot(r + 62, a + 18, s - 8) < 22;
        const label = ([r]) => (r < -50 ? 7 : r > 50 ? 9 : 0);
        for (const codes of ['RAS', 'LPS']) {
            const grid = mniGrid(4, codes);
            await writeFile(join(dir, `${codes}-solid.nii`), buildNifti({ ...grid, type: 'float32', value: (_, mm) => (solid(mm) ? 1 : 0) }));
            await writeFile(join(dir, `${codes}-labels.nii`), buildNifti({ ...grid, value: (_, mm) => (solid(mm) ? label(mm) : 0) }));
            await writeFile(join(dir, 'names.tsv'), 'index\tname\n7\tLeft bump\n9\tRight side\n');
            const options = {
                volumes: [{ path: join(dir, `${codes}-solid.nii`), weight: 1 }], labels: join(dir, `${codes}-labels.nii`), names: join(dir, 'names.tsv'),
                triangles: 3000, source: 'synthetic', license: 'none',
            };
            const { glb, triangles } = await buildCortex(options);
            assert.ok(triangles > 1000 && triangles <= 3000, `${triangles} triangles`);
            assert.deepEqual((await buildCortex(options)).glb, glb, 'the same inputs give the same bytes');

            const cortex = await importCortex(asFile(glb, 'egg.glb'), { maxTriangles: 1e6 });
            const x = cortex.positions.filter((_, i) => i % 3 === 0);
            const left = x.reduce((a, b) => Math.max(a, b)), right = -x.reduce((a, b) => Math.min(a, b));
            assert.ok(Math.abs(left - 84 / 60) < 0.06 && Math.abs(right - 1) < 0.06, `${codes}: reaches ${left} left and ${right} right`);
            assert.deepEqual(cortex.parcellation.regions.map((region) => region.name), ['Unlabelled', 'Left bump', 'Right side']);
            assert.equal(cortex.parcellation.volumes[32][engineToVoxel(...mniToEngine(-82, -18, 8), 32)], 1);
            assert.ok(cortex.sulcalDepth.some((d) => d < -0.5), 'the bump is a crown');
        }
    } finally {
        await rm(dir, { recursive: true });
    }
});
