// tests/test_anatomy_space.js
// World space (src/anatomy/space.js, docs/anatomy.md → World space): axis order,
// handedness, and that one marker in one hemisphere ends up on that side of the
// field, the mesh and the BCI projection, however the file stores its axes.

import assert from 'node:assert/strict';
import test from 'node:test';

import { FIELD_HALF_EXTENT, HEMISPHERE_X, MM_PER_UNIT, engineToMni, engineToVoxel, mniToEngine } from '../src/anatomy/space.js';
import { importParcellation } from '../src/anatomy/parcellation.js';
import { atlasFromVolumes } from '../src/anatomy/loaded-atlas.js';
import { makeProceduralAtlas } from '../src/anatomy/procedural-atlas.js';
import { regionShapes } from '../src/telemetry/region-shapes.js';
import { TensorResampler } from '../src/bci/tensor-resampler.js';
import { BRAIN_RANGE } from '../src/physics/tensor-field.js';
import { Mat4 } from '../src/math-utils.js';
import { PATHWAYS } from '../src/pathways.js';
import { SUPPORTED_VOXEL_DIMS } from '../src/voxel-dim.js';
import { asFile, buildNifti, mniGrid } from './nifti-builder.js';

const close = (a, b, epsilon = 1e-9) => a.forEach((v, i) => assert.ok(Math.abs(v - b[i]) < epsilon, `${a} is not ${b}`));

await test('Each anatomical direction goes to its own engine axis', () => {
    const origin = mniToEngine(0, 0, 0);
    const step = (r, a, s) => mniToEngine(r, a, s).map((v, i) => (v - origin[i]) * MM_PER_UNIT);
    close(step(1, 0, 0), [-1, 0, 0]);
    close(step(0, 1, 0), [0, 0, 1]);
    close(step(0, 0, 1), [0, 1, 0]);
});

await test('The transform is a rotation, not a mirror', () => {
    const origin = mniToEngine(0, 0, 0);
    const [r, a, s] = [[1, 0, 0], [0, 1, 0], [0, 0, 1]].map((v) => mniToEngine(...v).map((c, i) => (c - origin[i]) * MM_PER_UNIT));
    const det = r[0] * (a[1] * s[2] - a[2] * s[1]) - r[1] * (a[0] * s[2] - a[2] * s[0]) + r[2] * (a[0] * s[1] - a[1] * s[0]);
    assert.ok(Math.abs(det - 1) < 1e-9, `determinant ${det}`);
});

await test('engineToMni inverts mniToEngine', () => {
    for (const p of [[0, -18, 8], [-42, 30, 12], [61, -99.5, -50]]) close(engineToMni(...mniToEngine(...p)), p);
});

await test('The brain fits the field, frontal pole at +z and vertex at +y', () => {
    assert.equal(Math.fround(FIELD_HALF_EXTENT), BRAIN_RANGE);
    const extremes = { front: [0, 73, 0], back: [0, -106, 0], top: [0, -20, 82], bottom: [0, -55, -70], left: [-73, -20, 0], right: [73, -20, 0] };
    const at = Object.fromEntries(Object.entries(extremes).map(([name, p]) => [name, mniToEngine(...p)]));
    for (const p of Object.values(at)) assert.ok(Math.hypot(...p) < FIELD_HALF_EXTENT, `${p} is outside the brain's sphere`);
    assert.ok(at.front[2] > 1.4 && at.back[2] < -1.4 && at.top[1] > 1.1 && at.bottom[1] < -1.1);
    assert.ok(at.left[0] * HEMISPHERE_X.left > 1 && at.right[0] * HEMISPHERE_X.right > 1);
});

await test('A brain facing the camera has its left on the viewer\'s right', () => {
    // The renderers' own camera at rotation (0, 0): the frontal pole faces the viewer.
    const view = Mat4.lookAt([0, 0, 4], [0, 0, 0], [0, 1, 0]);
    const viewProjection = Mat4.multiply(view, Mat4.perspective(Math.PI / 4, 1, 0.1, 100));
    const screen = ([x, y, z]) => [0, 1, 3].map((row) => viewProjection[row] * x + viewProjection[4 + row] * y + viewProjection[8 + row] * z + viewProjection[12 + row]);
    const [lx, , lw] = screen(mniToEngine(-60, 0, 0));
    assert.ok(lx / lw > 0.1, 'the left hemisphere is drawn on the wrong side');
    const front = screen(mniToEngine(0, 70, 0))[2];
    assert.ok(front < screen(mniToEngine(0, -100, 0))[2], 'the frontal pole should be nearest');
});

await test('engineToVoxel is the §4.2 lookup and −1 outside', () => {
    assert.equal(engineToVoxel(0, 0, 0, 32), (16 * 32 + 16) * 32 + 16);
    assert.equal(engineToVoxel(-1.6, -1.6, -1.6, 32), 0);
    assert.equal(engineToVoxel(1.6, 0, 0, 32), -1);
});

await test('Everything that names a side agrees on it', () => {
    const { frontal, temporal } = regionShapes(makeProceduralAtlas(32));
    for (const lobe of [frontal, temporal]) {
        assert.ok(lobe.left.center[0] * HEMISPHERE_X.left > 0);
        assert.ok(lobe.right.center[0] * HEMISPHERE_X.right > 0);
    }
    const middle = 15.5;
    for (const { landmarks } of Object.values(PATHWAYS)) {
        for (const [key, { voxel }] of Object.entries(landmarks)) {
            const side = key.endsWith('Left') ? 'left' : key.endsWith('Right') ? 'right' : null;
            if (side) assert.ok((voxel[0] - middle) * HEMISPHERE_X[side] > 0, `${key} is on the wrong side`);
        }
    }
});

// ---------------------------------------------------------------------------
// The marker: a 24 mm ball in the left temporal lobe, stored every way a file can.
// ---------------------------------------------------------------------------
const MARKER = [-52, -20, -10];
const inMarker = (mm) => Math.hypot(...mm.map((v, i) => v - MARKER[i])) < 12;
// Something elsewhere too, so that a flip cannot hide in a file with one label.
const label = (_, mm) => (inMarker(mm) ? 7 : Math.hypot(mm[0], mm[1] - 40, mm[2] - 20) < 12 ? 3 : 0);

/** The quaternion and qfac for an axis-aligned affine. */
function qformOf(affine) {
    const m = affine.map((row) => row.slice(0, 3));
    const size = [0, 1, 2].map((c) => Math.hypot(m[0][c], m[1][c], m[2][c]));
    const r = m.map((row) => row.map((v, c) => v / size[c]));
    const det = r[0][0] * (r[1][1] * r[2][2] - r[1][2] * r[2][1]) - r[0][1] * (r[1][0] * r[2][2] - r[1][2] * r[2][0]) + r[0][2] * (r[1][0] * r[2][1] - r[1][1] * r[2][0]);
    const qfac = det < 0 ? -1 : 1;
    if (qfac < 0) for (const row of r) row[2] *= -1;
    // nifti_mat44_to_quatern
    let a = r[0][0] + r[1][1] + r[2][2] + 1, b, c, d;
    if (a > 0.5) {
        a = 0.5 * Math.sqrt(a);
        [b, c, d] = [0.25 * (r[2][1] - r[1][2]) / a, 0.25 * (r[0][2] - r[2][0]) / a, 0.25 * (r[1][0] - r[0][1]) / a];
    } else {
        const [xd, yd, zd] = [1 + r[0][0] - r[1][1] - r[2][2], 1 + r[1][1] - r[0][0] - r[2][2], 1 + r[2][2] - r[0][0] - r[1][1]];
        if (xd > 1) { b = 0.5 * Math.sqrt(xd); c = 0.25 * (r[0][1] + r[1][0]) / b; d = 0.25 * (r[0][2] + r[2][0]) / b; a = 0.25 * (r[2][1] - r[1][2]) / b; }
        else if (yd > 1) { c = 0.5 * Math.sqrt(yd); b = 0.25 * (r[0][1] + r[1][0]) / c; d = 0.25 * (r[1][2] + r[2][1]) / c; a = 0.25 * (r[0][2] - r[2][0]) / c; }
        else { d = 0.5 * Math.sqrt(zd); b = 0.25 * (r[0][2] + r[2][0]) / d; c = 0.25 * (r[1][2] + r[2][1]) / d; a = 0.25 * (r[1][0] - r[0][1]) / d; }
        if (a < 0) [b, c, d] = [-b, -c, -d];
    }
    return { quaternion: [b, c, d], qoffset: affine.map((row) => row[3]), pixdim: [qfac, ...size] };
}

const FILES = [];
for (const codes of ['RAS', 'LAS', 'LPS', 'LPI', 'RPI', 'ASR', 'SAL', 'PIR']) {
    const grid = mniGrid(4, codes);
    FILES.push([`sform ${codes}`, { ...grid, value: label }]);
    FILES.push([`qform ${codes}`, { ...grid, value: label, sform: 0, qform: 4, ...qformOf(grid.affine) }]);
}
FILES.push(['NIfTI-2 sform LAS', { ...mniGrid(4, 'LAS'), value: label, version: 2 }]);
FILES.push(['NIfTI-2 qform LPS', { ...mniGrid(4, 'LPS'), value: label, version: 2, sform: 0, qform: 4, ...qformOf(mniGrid(4, 'LPS').affine) }]);
FILES.push(['big-endian LAS', { ...mniGrid(4, 'LAS'), value: label, littleEndian: false, type: 'int16' }]);
// Both set and disagreeing: the sform wins, as in nibabel. The qform here would mirror it.
FILES.push(['sform over qform', { ...mniGrid(4, 'RAS'), value: label, sform: 4, qform: 5, ...qformOf([[-4, 0, 0, 90], [0, 4, 0, -126], [0, 0, 4, -72]]) }]);

for (const [name, spec] of FILES) {
    await test(`A marker on the left stays on the left: ${name}`, async () => {
        const imported = await importParcellation(asFile(buildNifti(spec), `${name}.nii`), { names: new Map([[7, 'Left temporal marker'], [3, 'Frontal marker']]) });
        assert.deepEqual(imported.report.warnings, []);
        const row = imported.regions.findIndex((region) => region.name === 'Left temporal marker');
        const expected = mniToEngine(...MARKER);
        for (const dim of SUPPORTED_VOXEL_DIMS) {
            const sum = [0, 0, 0];
            let count = 0;
            imported.volumes[dim].forEach((l, i) => {
                if (l !== row) return;
                count++;
                [i % dim, ((i / dim) | 0) % dim, (i / (dim * dim)) | 0].forEach((c, axis) => { sum[axis] += ((c + 0.5) / dim * 2 - 1) * FIELD_HALF_EXTENT; });
            });
            assert.ok(count > 0, `no marker at ${dim}³`);
            sum.forEach((v, axis) => assert.ok(Math.abs(v / count - expected[axis]) < 0.05, `${dim}³: centre ${sum.map((c) => c / count)}, expected ${expected}`));
            assert.equal(imported.volumes[dim][engineToVoxel(...expected, dim)], row, 'the voxel at the marker has its label');
        }
        // The BCI projection: TP9, the electrode behind the left ear, lights the marker.
        const atlas = atlasFromVolumes(imported, 32);
        const shape = regionShapes(atlas).temporal;
        assert.ok(shape.left.count > 0 && shape.right.count === 0, 'the marker is a left temporal region');
        const tensor = new TensorResampler(undefined, atlas).project({
            quality: 1, bands: {}, channels: { TP9: { quality: 1, bands: { alpha: 1, beta: 1, gamma: 1 } } },
        });
        assert.equal(atlas.labels[tensor.indexOf(Math.max(...tensor))], row, 'TP9 peaks inside the left marker');
    });
}
