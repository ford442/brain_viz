// tests/test_anatomy_panel.js
// What the Anatomy panel drives, without a page: which of the loaded parts comes
// and goes with which file, the region-table editor, and the orientation views.

import assert from 'node:assert/strict';
import { openAsBlob } from 'node:fs';
import test from 'node:test';

import { regionAtlasAt } from '../src/anatomy/atlas-state.js';
import { createCortexMesh } from '../src/anatomy/cortex-mesh.js';
import { importAnatomyFile } from '../src/anatomy/import-client.js';
import { LoadedAnatomy } from '../src/anatomy/loaded-anatomy.js';
import { exportRegionTable } from '../src/anatomy/loaded-atlas.js';
import { PREVIEW_VIEWS, drawOrientation } from '../src/anatomy/orientation-preview.js';
import { mniToEngine } from '../src/anatomy/space.js';
import { TensorPlayer } from '../src/tensor-player.js';
import { cortexGlb, makeCortex } from './cortex-builder.js';
import { fakeWorker } from './fake-import-worker.js';
import { asFile, asGzip, buildNifti, mniGrid } from './nifti-builder.js';

/** An app around the parts of a renderer that hold an anatomy. */
function makeApp(dim = 32) {
    const renderer = {
        voxelDim: dim, tensorPlaybackMode: false, capabilities: { maxCortexTriangles: 100000 },
        atlas: regionAtlasAt(null, dim), cortex: null, atlasSets: 0,
        getRegionAtlas: () => renderer.atlas,
        setRegionAtlas(atlas) { renderer.atlasSets++; return (renderer.atlas = regionAtlasAt(atlas, renderer.voxelDim)); },
        getCortexMesh: () => renderer.cortex,
        setCortexMesh(mesh) { renderer.cortex = mesh; },
        setVoxelData() { },
    };
    const tensorPlayer = new TensorPlayer(/** @type {any} */ (renderer));
    const player = { currentTime: 0, isPlaying: false, lastPauseTime: 0 };
    const workers = [];
    const anatomy = new LoadedAnatomy(/** @type {any} */ ({ renderer, tensorPlayer, player }), {
        importFile: (file, settings) => importAnatomyFile(file, { ...settings, spawn: () => { workers.push(fakeWorker()); return /** @type {any} */ (workers.at(-1)); } }),
    });
    return { renderer, tensorPlayer, anatomy, workers };
}

const grid = mniGrid(6);
const text = (content, name) => asFile(new TextEncoder().encode(content), name);
const labels = asGzip(buildNifti({ ...grid, value: (_, mm) => (mm[0] < -10 ? 1 : mm[0] > 10 ? 2 : 0) }), 'halves.nii.gz');
const names = text('index\tname\n1\tLeft half\n2\tRight half\n', 'halves.tsv');
const bold = asFile(buildNifti({ dims: [...grid.dims, 4], affine: grid.affine, type: 'int16', value: ([, , , t], mm) => (Math.hypot(...mm) < 60 ? 1000 + t * 20 * (mm[1] > 0 ? 1 : 0) : 0) }), 'bold.nii');
const cortex = asFile(await cortexGlb(makeCortex(16), { exact: true, names: ['LF', 'LB', 'RF', 'RB'] }), 'cortex.glb');
const plainCortex = asFile(await cortexGlb(makeCortex(16), { exact: true, attributes: false }), 'plain.glb');

await test('A surface brings its own regions, and they go with it', async () => {
    const { renderer, anatomy } = makeApp(48);
    await anatomy.open([cortex]);
    assert.equal(renderer.cortex.id, 'cortex');
    assert.deepEqual([renderer.atlas.regions.map((r) => r.name), renderer.atlas.dim], [['Unlabelled', 'LF', 'LB', 'RF', 'RB'], 48]);
    // A parcellation of the person's own takes the regions over…
    await anatomy.open([labels, names]);
    assert.equal(renderer.cortex.id, 'cortex');
    assert.deepEqual(renderer.atlas.regions.map((r) => r.name), ['Unlabelled', 'Left half', 'Right half']);
    // …and stays when the surface is taken off.
    anatomy.clear('surface');
    assert.equal(renderer.cortex, null);
    assert.equal(renderer.atlas.id, 'halves');
    anatomy.clear('regions');
    assert.equal(renderer.atlas.id, 'procedural');

    await anatomy.open([cortex]);
    await anatomy.open([plainCortex]);
    assert.equal(renderer.atlas.id, 'procedural', 'the old surface\'s regions do not belong to the new one');
    await anatomy.open([cortex]);
    anatomy.clear('surface');
    assert.equal(renderer.atlas.id, 'procedural');
});

await test('Region names can come later, and only with something to name', async () => {
    const { renderer, anatomy } = makeApp();
    await assert.rejects(anatomy.open([names]), /names the regions of a parcellation/);
    await anatomy.open([labels]);
    assert.equal(renderer.atlas.regions[1].name, 'Label 1');
    await anatomy.open([names]);
    assert.equal(renderer.atlas.regions[1].name, 'Left half');
});

await test('A failed or cancelled import changes nothing', async () => {
    const { renderer, anatomy, workers } = makeApp();
    await anatomy.open([cortex]);
    const before = [renderer.cortex, renderer.atlas, anatomy.surface, anatomy.regions];
    await assert.rejects(anatomy.open([asFile(new Uint8Array(400), 'zeros.nii')]));
    const slow = anatomy.open([labels]);
    anatomy.cancel();
    await assert.rejects(slow, { name: 'AbortError' });
    assert.deepEqual([renderer.cortex, renderer.atlas, anatomy.surface, anatomy.regions], before);
    assert.equal(anatomy.running, null);
    assert.ok(workers.every((worker) => worker.terminated));
    // Files chosen together are all taken, or none: here the last one is damaged.
    const table = text(exportRegionTable(renderer.atlas).replace('"Unlabelled"', '"Elsewhere"'), 'table.json');
    const damaged = asFile(new Uint8Array(400), 'zeros.nii');
    await assert.rejects(anatomy.open([plainCortex, labels, bold, damaged]));
    assert.ok(workers.at(-2).terminated, 'the recording that will not be played is closed');
    await assert.rejects(anatomy.open([labels, table]), /No region in this table matches/);
    assert.deepEqual([renderer.cortex, renderer.atlas, anatomy.surface, anatomy.regions, anatomy.recording], [...before, null]);
    // A second import replaces one that is still running.
    const first = anatomy.open([labels]);
    const second = anatomy.open([plainCortex]);
    await assert.rejects(first, { name: 'AbortError' });
    await second;
    assert.equal(renderer.cortex.id, 'plain');
});

await test('The region table: edit, reset, export, import', async () => {
    const { renderer, anatomy } = makeApp();
    await anatomy.open([labels, names]);
    const imported = renderer.atlas.regions;
    assert.equal(anatomy.edited, false);
    anatomy.editRegion(1, { decay: 0.7 });
    anatomy.editRegion(1, { zone: 4 });
    anatomy.editRegion(2, { diffusion: 0.2 });
    assert.deepEqual([renderer.atlas.regions[1].decay, renderer.atlas.regions[1].zone, renderer.atlas.regions[2].diffusion], [0.7, 4, 0.2]);
    assert.throws(() => anatomy.editRegion(1, { decay: 1.5 }), /decay/);
    // The edits hold at another resolution, over labels from the file.
    renderer.voxelDim = 64;
    renderer.setRegionAtlas(renderer.atlas);
    assert.deepEqual([renderer.atlas.dim, renderer.atlas.regions[1].decay, new Set(renderer.atlas.labels).size], [64, 0.7, 3]);
    const table = text(exportRegionTable(renderer.atlas), 'edited.json');

    anatomy.editRegion(1);
    assert.deepEqual([renderer.atlas.regions[1], renderer.atlas.regions[2].diffusion], [imported[1], 0.2]);
    anatomy.resetRegions();
    assert.equal(anatomy.edited, false);
    assert.match(await anatomy.open([table]), /3 regions set/);
    assert.deepEqual([renderer.atlas.regions[1].decay, renderer.atlas.regions[2].diffusion, anatomy.edited], [0.7, 0.2, true]);

    // The procedural brain's table can be edited too.
    anatomy.clear();
    assert.equal(anatomy.edited, false);
    anatomy.editRegion(1, { decay: 0.6 });
    assert.equal(anatomy.edited, true);
    anatomy.clear();
    assert.deepEqual([renderer.atlas.id, anatomy.edited], ['procedural', false]);
});

await test('Reading a surface\'s axes another way keeps the regions in use', async () => {
    const { renderer, anatomy } = makeApp();
    await anatomy.open([cortex]);
    const { labels: before } = renderer.atlas;
    anatomy.editRegion(1, { decay: 0.7 });
    await anatomy.reorient('mirrored');
    assert.equal(anatomy.surface.frame, 'mirrored');
    assert.deepEqual([renderer.atlas.regions[1].decay, anatomy.edited], [0.7, true]);
    assert.notDeepEqual(renderer.atlas.labels, before, 'its own regions turn with it');
    // Someone's own parcellation has its own orientation.
    await anatomy.open([labels]);
    anatomy.editRegion(2, { decay: 0.6 });
    const own = renderer.atlas;
    const imported = anatomy.baseAtlas.regions[2].decay;
    await anatomy.reorient('gltf');
    assert.deepEqual([renderer.atlas.id, renderer.atlas.regions[2].decay, anatomy.regions.withSurface], ['halves', 0.6, false]);
    assert.deepEqual(renderer.atlas.labels, own.labels);
    anatomy.resetRegions();
    assert.equal(renderer.atlas.regions[2].decay, imported);
});

await test('A recording plays through the tensor player until something else does', async () => {
    const { renderer, tensorPlayer, anatomy, workers } = makeApp();
    await anatomy.open([bold]);
    assert.ok(anatomy.recording && tensorPlayer.isPlaying && renderer.tensorPlaybackMode);
    assert.equal(tensorPlayer.totalFrames, 4);
    tensorPlayer.loadFrames([new Float32Array(32 ** 3)]);
    assert.equal(anatomy.recording, null, 'the BCI panel took the player over');
    assert.ok(workers.at(-1).terminated);
    await anatomy.open([bold]);
    anatomy.clear('recording');
    assert.deepEqual([anatomy.recording, tensorPlayer.recording, renderer.tensorPlaybackMode], [null, null, false]);
    assert.ok(workers.at(-1).terminated);
});

await test('The orientation views put the subject\'s left where they say', async () => {
    const SIZE = 64;
    // A ball on the left, at the front, high up; in MNI mm.
    const [x, y, z] = mniToEngine(-45, 40, 45);
    const at = [x, y, z];
    /** The middle of what is drawn, −1 to 1 from left to right and from bottom to top. */
    const middle = (pixels) => {
        let count = 0, u = 0, v = 0;
        for (let i = 0; i < SIZE * SIZE; i++) {
            if (!pixels[i * 4 + 3]) continue;
            count++;
            u += (i % SIZE + 0.5) / SIZE * 2 - 1;
            v += 1 - (Math.floor(i / SIZE) + 0.5) / SIZE * 2;
        }
        assert.ok(count > 10, `${count} pixels`);
        return [u / count, v / count];
    };
    const { renderer, anatomy } = makeApp();
    const ball = (_, mm) => (Math.hypot(mm[0] + 45, mm[1] - 40, mm[2] - 45) < 20 ? 1 : 0);
    await anatomy.open([asFile(buildNifti({ ...mniGrid(4, 'LPS'), value: ball }), 'ball.nii')]);
    const activity = { dim: 32, values: Uint8Array.from(renderer.atlas.labels, (label) => label * 255) };
    const triangle = createCortexMesh({
        id: 'octahedron',
        positions: Float32Array.from([1, 0, 0, -1, 0, 0, 0, 1, 0, 0, -1, 0, 0, 0, 1, 0, 0, -1], (d, i) => at[i % 3] + d * 0.3),
        normals: Float32Array.from([1, 0, 0, -1, 0, 0, 0, 1, 0, 0, -1, 0, 0, 0, 1, 0, 0, -1]),
        indices: Uint32Array.from([0, 2, 4, 2, 1, 4, 1, 3, 4, 3, 0, 4, 2, 0, 5, 1, 2, 5, 3, 1, 5, 0, 3, 5]),
    });
    for (const loaded of [{ atlas: renderer.atlas }, { activity }, { cortex: triangle }, { cortex: triangle, atlas: renderer.atlas }]) {
        const [front, above, side] = PREVIEW_VIEWS.map((view) => middle(drawOrientation(view, SIZE, loaded)));
        const what = Object.keys(loaded).join('+');
        assert.ok(front[0] > 0.2 && front[1] > 0.2, `${what}, from the front: left is on the right`);
        assert.ok(above[0] < -0.2 && above[1] > 0.2, `${what}, from above: left is on the left, the front up`);
        assert.ok(side[0] < -0.2 && side[1] > 0.2, `${what}, from the left: the front is on the left`);
    }
    assert.deepEqual(PREVIEW_VIEWS.map((view) => view.sides[view.right[0] > 0 ? 1 : 0]).slice(0, 2), ['L', 'L']);
});

await test('The sample brain is fetched, and says so when it cannot be', async () => {
    const { renderer, anatomy } = makeApp();
    const realFetch = globalThis.fetch;
    const file = await openAsBlob(new URL('../public/anatomy/mni152-cortex.glb', import.meta.url));
    try {
        globalThis.fetch = async () => { throw new TypeError('Failed to fetch'); };
        await assert.rejects(anatomy.openSample(), /could not be downloaded/);
        assert.equal(anatomy.isSample, false);
        globalThis.fetch = async (url) => { assert.match(String(url), /anatomy\/mni152-cortex\.glb$/); return new Response(file); };
        await anatomy.openSample();
        assert.ok(anatomy.isSample && renderer.cortex && renderer.atlas.regions.length === 101);
        await anatomy.open([labels]);
        assert.equal(anatomy.isSample, false);
        anatomy.clear();
        assert.deepEqual([renderer.cortex, renderer.atlas.id], [null, 'procedural']);
    } finally {
        globalThis.fetch = realFetch;
    }
});
