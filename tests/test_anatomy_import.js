// tests/test_anatomy_import.js
// What a person can throw at the importer: NIfTI files of every type, scaled,
// damaged, truncated and oversized; label tables; region tables.

import assert from 'node:assert/strict';
import test from 'node:test';
import { gzipSync } from 'node:zlib';

import { NIFTI_LIMITS, NiftiFrames, readNiftiHeader, readNiftiVolume } from '../src/anatomy/nifti.js';
import { importParcellation } from '../src/anatomy/parcellation.js';
import { readLabelTable, sideFromName, zoneFromName } from '../src/anatomy/label-table.js';
import { atlasFromVolumes, exportRegionTable, importRegionTable, isRegionTable, withRegions } from '../src/anatomy/loaded-atlas.js';
import { PROCEDURAL_REGIONS } from '../src/anatomy/procedural-atlas.js';
import { regionAtlasAt } from '../src/anatomy/atlas-state.js';
import { SUPPORTED_VOXEL_DIMS } from '../src/voxel-dim.js';
import { userFacingMessage } from '../src/ui/toast.js';
import { DATATYPES, asFile, asGzip, buildNifti, mniGrid } from './nifti-builder.js';

/** Every rejection is a sentence for the person who picked the file. */
async function rejects(run, pattern) {
    await assert.rejects(run, (error) => {
        assert.match(error.message, pattern);
        assert.equal(userFacingMessage(error, 'fallback'), error.message, 'the panel would hide this message');
        return true;
    });
}

const small = { dims: [4, 3, 2], affine: [[2, 0, 0, -4], [0, 2, 0, -3], [0, 0, 2, -2]] };
const ramp = ([i, j, k]) => i + 4 * j + 12 * k;

// ---------------------------------------------------------------------------
// 1. Reading
// ---------------------------------------------------------------------------
await test('Every data type, version, byte order and compression reads back', async () => {
    for (const type of Object.keys(DATATYPES)) {
        for (const version of [1, 2]) {
            for (const littleEndian of [true, false]) {
                const bytes = buildNifti({ ...small, type, version, littleEndian, value: ramp });
                for (const file of [asFile(bytes, 'a.nii'), asGzip(bytes, 'a.nii.gz')]) {
                    const header = await readNiftiHeader(file);
                    const what = `${type} v${version} ${littleEndian ? 'LE' : 'BE'} ${file.name}`;
                    assert.deepEqual([header.dims, header.type, header.version, header.orientation], [[4, 3, 2], type, version, 'RAS'], what);
                    const values = await readNiftiVolume(file, header);
                    assert.deepEqual(Array.from(values, Number), Array.from({ length: 24 }, (_, v) => v), what);
                }
            }
        }
    }
});

await test('Slope and intercept are honoured, and a slope of 0 or NaN means none', async () => {
    const scaling = async (slope, intercept) => {
        const header = await readNiftiHeader(asFile(buildNifti({ ...small, slope, intercept }), 'a.nii'));
        return [header.slope, header.intercept];
    };
    assert.deepEqual(await scaling(0.5, -2), [0.5, -2]);
    assert.deepEqual(await scaling(0, 5), [1, 0]);
    assert.deepEqual(await scaling(NaN, NaN), [1, 0]);
    // Labels stored as (value − 10) / 0.5 come out as whole numbers.
    const grid = mniGrid(6);
    const file = asFile(buildNifti({ ...grid, type: 'int16', slope: 0.5, intercept: 10, value: (_, mm) => (mm[0] < -20 ? (12 - 10) / 0.5 : -20) }), 'scaled.nii');
    const { regions } = await importParcellation(file);
    assert.deepEqual(regions.map((r) => r.name), ['Unlabelled', 'Label 12']);
});

await test('Units of metres and microns become millimetres', async () => {
    for (const [units, scale] of [[1, 1e-3], [3, 1e3]]) {
        const affine = small.affine.map((row) => row.map((v) => v * scale));
        const header = await readNiftiHeader(asFile(buildNifti({ ...small, affine, units }), 'a.nii'));
        header.voxelSize.forEach((v) => assert.ok(Math.abs(v - 2) < 1e-5));
    }
});

// ---------------------------------------------------------------------------
// 2. Refusing
// ---------------------------------------------------------------------------
const damaged = (header, spec = {}) => asFile(buildNifti({ ...small, ...spec, header }), 'bad.nii');

await test('A damaged header is refused with a readable reason', async () => {
    await rejects(() => readNiftiHeader(asFile(new Uint8Array(0), 'bad.nii')), /empty/);
    await rejects(() => readNiftiHeader(asFile(new Uint8Array(100), 'bad.nii')), /not a NIfTI file/);
    await rejects(() => readNiftiHeader(asFile(new TextEncoder().encode('x'.repeat(4000)), 'bad.nii')), /not a NIfTI file/);
    await rejects(() => readNiftiHeader(damaged((v) => v.setUint8(345, 0x69))), /\.hdr\/\.img pair/);
    await rejects(() => readNiftiHeader(damaged((v) => v.setInt16(40, 9, true))), /declares 9 dimensions/);
    await rejects(() => readNiftiHeader(damaged((v) => v.setInt16(40, 2, true))), /two dimensions/);
    await rejects(() => readNiftiHeader(damaged((v) => v.setInt16(44, -3, true))), /its dimensions are 4 × -3 × 2/);
    await rejects(() => readNiftiHeader(damaged((v) => v.setInt16(44, 0, true))), /damaged header/);
    await rejects(() => readNiftiHeader(damaged((v) => v.setInt16(42, 30000, true))), /limit is 2048/);
    await rejects(() => readNiftiHeader(damaged((v) => v.setInt16(70, 128, true))), /RGB colour/);
    await rejects(() => readNiftiHeader(damaged((v) => v.setInt16(70, 77, true))), /77 is not a NIfTI data type/);
    await rejects(() => readNiftiHeader(damaged((v) => v.setInt16(72, 32, true))), /32 bits for uint8/);
    await rejects(() => readNiftiHeader(damaged((v) => v.setFloat32(108, 10, true))), /cannot start at byte 10/);
    await rejects(() => readNiftiHeader(damaged((v) => v.setFloat32(108, 1e12, true))), /cannot start/);
    await rejects(() => readNiftiHeader(damaged((v) => { v.setInt16(40, 5, true); v.setInt16(48, 1, true); v.setInt16(50, 3, true); })), /several values per voxel/);
});

await test('A damaged orientation is refused with a readable reason', async () => {
    await rejects(() => readNiftiHeader(damaged(undefined, { sform: 0, qform: 0 })), /does not say how it is oriented/);
    await rejects(() => readNiftiHeader(damaged((v) => v.setFloat32(284, NaN, true))), /not numbers/);
    await rejects(() => readNiftiHeader(damaged((v) => { for (let i = 0; i < 12; i++) v.setFloat32(280 + i * 4, 0, true); })), /flattens the volume/);
    // Two axes along the same line.
    await rejects(() => readNiftiHeader(damaged(undefined, { affine: [[2, 2, 0, 0], [0, 0, 0, 0], [0, 0, 2, 0]] })), /flattens the volume/);
    await rejects(() => readNiftiHeader(damaged(undefined, { affine: [[900, 0, 0, 0], [0, 900, 0, 0], [0, 0, 900, 0]] })), /cannot be a human brain/);
    await rejects(() => readNiftiHeader(damaged(undefined, { sform: 0, qform: 1, quaternion: [NaN, 0, 0] })), /not numbers/);
});

await test('A truncated file is refused, compressed or not', async () => {
    const bytes = buildNifti({ ...mniGrid(8), value: () => 1 });
    for (const cut of [400, bytes.length - 1]) {
        for (const file of [asFile(bytes.slice(0, cut), 'cut.nii'), asGzip(bytes.slice(0, cut), 'cut.nii.gz')]) {
            await rejects(() => importParcellation(file), /is truncated/);
        }
    }
    const gz = gzipSync(bytes);
    await rejects(() => importParcellation(asFile(gz.slice(0, gz.length >> 1), 'cut.nii.gz')), /gzip data/);
    const corrupt = Uint8Array.from(gz);
    corrupt.fill(0xff, 12, 60);
    await rejects(() => importParcellation(asFile(corrupt, 'corrupt.nii.gz')), /gzip data/);
});

await test('An oversized file is refused from its header alone', async () => {
    // Declares 2048³ voxels, and holds none of them.
    const huge = damaged((v) => { for (let i = 0; i < 3; i++) v.setInt16(42 + i * 2, 2048, true); });
    await rejects(async () => readNiftiVolume(huge, await readNiftiHeader(huge)), /expands to 8\.0 GB; the limit for a volume is 256 MB/);
    const long = { dims: [100, 100, 100, 30000], type: 'float32', affine: small.affine };
    const declare = (v) => { long.dims.forEach((n, i) => v.setInt16(42 + i * 2, n, true)); v.setInt16(40, 4, true); };
    const recording = damaged(declare, { type: 'float32' });
    const header = await readNiftiHeader(recording);
    assert.throws(() => new NiftiFrames(recording, header), /30000 time points; the limit is 20000/);
});

await test('A gzip bomb is not inflated past the image its header declares', async () => {
    const bytes = buildNifti({ ...mniGrid(8), value: (_, mm) => (mm[0] < 0 ? 1 : 2) });
    // 300 MB of zeros after the image, 300 kB compressed.
    const bomb = asFile(gzipSync(Buffer.concat([bytes, Buffer.alloc(300 * 1024 ** 2)])), 'bomb.nii.gz');
    const before = process.memoryUsage().arrayBuffers;
    const { regions } = await importParcellation(bomb);
    assert.equal(regions.length, 3);
    assert.ok(process.memoryUsage().arrayBuffers - before < 60 * 1024 ** 2, 'the padding was inflated');
});

await test('A file that is not a parcellation says so', async () => {
    const grid = mniGrid(6);
    const file = (spec) => asFile(buildNifti({ ...grid, ...spec }), 'scan.nii');
    await rejects(() => importParcellation(file({ dims: [...grid.dims, 3] })), /time series of 3 volumes/);
    await rejects(() => importParcellation(file({})), /has no labels/);
    await rejects(() => importParcellation(file({ type: 'float32', value: (_, mm) => 1.5 + mm[0] * 0.001 })), /fractional values/);
    let seed = 1;
    const noise = () => (seed = (seed * 16807) % 2147483647);
    await rejects(() => importParcellation(file({ type: 'uint8', value: () => noise() % 200 })), /looks like a scan/);
    await rejects(() => importParcellation(file({ type: 'int32', value: () => noise() })), /more than 4096 different values/);
    await rejects(() => importParcellation(asFile(buildNifti({ dims: [8, 8, 8], affine: [[2, 0, 0, 900], [0, 2, 0, 0], [0, 0, 2, 0]], value: () => 1 }), 'far.nii')), /does not overlap the brain/);
});

// ---------------------------------------------------------------------------
// 3. Label values → a region table
// ---------------------------------------------------------------------------
await test('Labels become rows with physics from their lobe, at every resolution', async () => {
    const grid = mniGrid(3);
    // Value 1035 is at the front by name and by position; 2011 is at the back; 17 is named for a deep structure.
    const value = (_, mm) => (mm[1] > 30 ? 1035 : mm[1] < -70 ? 2011 : Math.hypot(...mm) < 15 ? 17 : 0);
    const names = new Map([[1035, 'ctx-lh-superiorfrontal'], [17, 'Left-Hippocampus']]);
    const imported = await importParcellation(asFile(buildNifti({ ...grid, type: 'int32', value }), 'aparc.nii'), { names });
    assert.equal(imported.id, 'aparc');
    assert.deepEqual(imported.regions.map(({ name, zone }) => [name, zone]), [['Unlabelled', 0], ['Left-Hippocampus', 3], ['ctx-lh-superiorfrontal', 1], ['Label 2011', 2]]);
    const { name: _, ...frontal } = PROCEDURAL_REGIONS[1];
    assert.deepEqual({ ...imported.regions[2] }, { name: 'ctx-lh-superiorfrontal', ...frontal });
    const atlas = atlasFromVolumes(imported, 32);
    for (const dim of SUPPORTED_VOXEL_DIMS) {
        const at = regionAtlasAt(atlas, dim);
        assert.equal(at.dim, dim);
        assert.deepEqual(at.labels, imported.volumes[dim], `${dim}³ is resampled from the file, not from ${atlas.dim}³`);
        assert.deepEqual([...new Set(at.labels)].sort(), [0, 1, 2, 3]);
    }
    assert.deepEqual(regionAtlasAt(regionAtlasAt(atlas, 64), 32).labels, atlas.labels, 'going back is lossless');
});

await test('A thin cortex survives the mode filter', async () => {
    // A 3 mm shell in 6 mm cells: never the majority of any of them.
    const value = (_, mm) => { const r = Math.hypot(mm[0], mm[1] + 18, mm[2] - 8); return r > 60 && r < 63 ? 1 : 0; };
    const { volumes } = await importParcellation(asFile(buildNifti({ ...mniGrid(1.5), value }), 'shell.nii'));
    const cells = volumes[32].reduce((n, l) => n + l, 0);
    assert.ok(cells > 900, `only ${cells} cells left`);
});

await test('More regions than a byte can hold are joined within a lobe and side', async () => {
    const grid = mniGrid(3);
    // 9 mm blocks: some 3000 labels.
    const block = (v) => Math.floor((v + 126) / 18);
    const value = (_, mm) => (Math.hypot(mm[0] / 70, (mm[1] + 18) / 90, (mm[2] - 8) / 70) < 1 ? 1 + block(mm[0]) + 16 * block(mm[1]) + 256 * block(mm[2]) : 0);
    const imported = await importParcellation(asFile(buildNifti({ ...grid, type: 'int32', value }), 'many.nii'));
    assert.equal(imported.regions.length, 256);
    assert.ok(imported.report.warnings.some((w) => /the field holds 255/.test(w)), imported.report.warnings.join('\n'));
    assert.ok(imported.regions.some((r) => /joined\)$/.test(r.name)));
    atlasFromVolumes(imported, 32);
});

await test('Names on the wrong side are reported', async () => {
    const value = (_, mm) => (mm[0] < -20 ? 1 : mm[0] > 20 ? 2 : 0);
    const swapped = new Map([[1, 'Right Frontal Pole'], [2, 'Left Frontal Pole']]);
    const { report } = await importParcellation(asFile(buildNifti({ ...mniGrid(6), value }), 'flipped.nii'), { names: swapped });
    assert.ok(report.warnings.some((w) => /Left and right look swapped: 2 of 2/.test(w)));
});

await test('Label tables: BIDS, CSV, FreeSurfer and JSON', async () => {
    const table = (text, name = 't.tsv') => readLabelTable(asFile(new TextEncoder().encode(text), name));
    const expected = [[1, 'Left Frontal Pole'], [2, 'Right Frontal Pole']];
    for (const text of [
        'index\tname\tcolor\n1\tLeft Frontal Pole\t#781283\n2\tRight Frontal Pole\t#781284\n',
        'name,label\r\n"Left Frontal Pole",1\r\nRight Frontal Pole,2\r\n',
        '# colour table\n1  Left Frontal Pole   70 130 180 0\n2  Right Frontal Pole  245 245 245 0\n',
        '{"1": "Left Frontal Pole", "2": "Right Frontal Pole"}',
        '[{"index": 1, "name": "Left Frontal Pole"}, {"index": 2, "name": "Right Frontal Pole"}]',
    ]) assert.deepEqual([...await table(text)], expected, text);
    await rejects(() => table('hello\nworld\n'), /has no region names/);
});

await test('A name says which lobe and side a region is in', () => {
    const zones = {
        1: ['ctx-lh-superiorfrontal', 'Left Precentral Gyrus', '7Networks_LH_Cont_PFCl_1', '7Networks_RH_SalVentAttn_FrOperIns_1', 'Orbital_L'],
        2: ['ctx-rh-pericalcarine', 'Cuneal Cortex', '7Networks_LH_Vis_3', 'V1'],
        3: ['Right Temporal Pole', 'Left-Hippocampus', '7Networks_LH_Limbic_TempPole_2', 'Insular Cortex'],
        4: ['ctx-lh-precuneus', 'Postcentral Gyrus', '7Networks_LH_Default_pCunPCC_1', '7Networks_RH_Cont_Par_2'],
        0: ['Left-Thalamus', 'Brain-Stem', 'Left-Cerebellum-Cortex'],
    };
    for (const [zone, names] of Object.entries(zones)) for (const name of names) assert.equal(zoneFromName(name), Number(zone), name);
    assert.equal(zoneFromName('Label 12'), null);
    assert.deepEqual(['7Networks_LH_Vis_1', 'ctx-rh-cuneus', 'Left Pole', 'Orbital_L', 'Brain-Stem'].map(sideFromName), ['left', 'right', 'left', 'left', null]);
});

// ---------------------------------------------------------------------------
// 4. The region-table editor's round trip
// ---------------------------------------------------------------------------
await test('An edited table round-trips through JSON and follows the resolution', async () => {
    const value = (_, mm) => (mm[1] > 20 ? 1 : mm[1] < -60 ? 2 : 0);
    const imported = await importParcellation(asFile(buildNifti({ ...mniGrid(6), value }), 'two.nii'));
    const atlas = atlasFromVolumes(imported, 32);
    const edited = withRegions(atlas, atlas.regions.map((row, i) => (i === 1 ? { ...row, decay: 0.9, zone: 4 } : row)));
    assert.equal(regionAtlasAt(edited, 64).regions[1].decay, 0.9, 'the edit follows a resolution change');
    assert.deepEqual(regionAtlasAt(edited, 64).labels, imported.volumes[64]);
    const text = exportRegionTable(edited);
    assert.ok(isRegionTable(text));
    const restored = importRegionTable(atlas, text);
    assert.deepEqual(restored.atlas.regions, edited.regions);
    assert.deepEqual([restored.applied, restored.skipped], [3, 0]);

    const change = (patch) => JSON.stringify({ ...JSON.parse(text), ...patch });
    assert.throws(() => importRegionTable(atlas, '{'), /not valid JSON/);
    assert.throws(() => importRegionTable(atlas, '{}'), /not a region table/);
    assert.throws(() => importRegionTable(atlas, change({ version: 2 })), /newer version/);
    assert.throws(() => importRegionTable(atlas, change({ regions: [{ label: 1, name: 'Label 1', zone: 'frontal', decay: 1.5, diffusion: 0.1, flowBias: 0 }] })), /decay must be a number from 0.5 to 1/);
    assert.throws(() => importRegionTable(atlas, change({ regions: [{ label: 1, name: 'Label 1', zone: '__proto__', decay: 0.9, diffusion: 0.1, flowBias: 0 }] })), /zone must be one of/);
    assert.throws(() => importRegionTable(atlas, change({ regions: [null, { name: 'nowhere' }] })), /No region in this table matches/);
});
