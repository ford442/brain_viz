// tests/test_anatomy_cortex.js
// Loading a cortex from GLB: axes and units, normals, simplification, labels on
// the surface, and the files that must be refused before a library sees them.

import assert from 'node:assert/strict';
import test from 'node:test';

import { importCortex, readGlbChunks } from '../src/anatomy/cortex-glb.js';
import { createCortexMesh } from '../src/anatomy/cortex-mesh.js';
import { atlasFromVolumes } from '../src/anatomy/loaded-atlas.js';
import { HEMISPHERE_X, engineToVoxel, mniToEngine } from '../src/anatomy/space.js';
import { SUPPORTED_VOXEL_DIMS } from '../src/voxel-dim.js';
import { userFacingMessage } from '../src/ui/toast.js';
import { asFile } from './nifti-builder.js';
import { drawnGeometry } from '../src/anatomy/surface.js';
import { BrainGeometry } from '../src/brain-geometry.js';
import { screenToBrainCoords } from '../src/raycast-utils.js';
import { cortexGlb, makeCortex, rawGlb } from './cortex-builder.js';

const cortex = makeCortex();
const NAMES = ['Left Frontal', 'Left Occipital', 'Right Frontal', 'Right Occipital'];
const load = async (options, extra = {}) => importCortex(asFile(await cortexGlb(cortex, options), 'cortex.glb'), { maxTriangles: 1e6, ...extra });

/** Vertices nearest to a point of the source, in engine space. */
const nearest = ({ positions }, target) => {
    let best = Infinity;
    for (let i = 0; i < positions.length; i += 3) best = Math.min(best, Math.hypot(positions[i] - target[0], positions[i + 1] - target[1], positions[i + 2] - target[2]));
    return best;
};
/** A point only the left hemisphere has: the marker of this file. */
const leftmost = cortex.positions.reduce((a, b) => (b[0] < a[0] ? b : a));

for (const frame of ['gltf', 'ras', 'lps', 'mirrored']) {
    await test(`The marker stays on the left: ${frame} axes`, async () => {
        const mesh = await load({ frame }, { frame });
        assert.equal(mesh.frame, frame);
        assert.ok(nearest(mesh, mniToEngine(...leftmost)) < 1e-5);
        // Labels: values 1 and 2 are the left hemisphere, 1 and 3 the front.
        const { volumes, regions } = mesh.parcellation;
        assert.equal(regions.length, 5);
        for (const dim of SUPPORTED_VOXEL_DIMS) {
            const at = (r, a, s) => volumes[dim][engineToVoxel(...mniToEngine(r, a, s), dim)];
            assert.deepEqual([at(-66, 0, 10), at(-66, -34, 10), at(66, 0, 10), at(66, -34, 10)], [1, 2, 3, 4], `${dim}³`);
        }
        // Normals point out.
        for (let i = 0; i < mesh.positions.length; i += 300) {
            const side = Math.sign(mesh.positions[i]) * 35 / 60;
            const out = [mesh.positions[i] - side, mesh.positions[i + 1], mesh.positions[i + 2]];
            assert.ok(out[0] * mesh.normals[i] + out[1] * mesh.normals[i + 1] + out[2] * mesh.normals[i + 2] > 0, `normal ${i / 3} points in`);
        }
        createCortexMesh(mesh);
    });
}

await test('glTF and RAS axes are told apart by the shape of a brain', async () => {
    assert.equal((await load({ frame: 'gltf' })).frame, 'gltf');
    assert.equal((await load({ frame: 'ras' })).frame, 'ras');
    assert.match((await load({ frame: 'ras' })).report.warnings.join(), /Check left and right in the preview/);
    const exact = await load({ exact: true, names: NAMES });
    assert.deepEqual(exact.report.warnings, [], 'a file from the build script says where it is');
    assert.deepEqual(exact.parcellation.regions.map((r) => [r.name, r.zone]), [['Unlabelled', 0], [NAMES[0], 1], [NAMES[1], 2], [NAMES[2], 1], [NAMES[3], 2]]);
});

await test('A mesh in other units, or somewhere else, is fitted and says so', async () => {
    // Unit cube scale, off to the side.
    const mesh = await load({ frame: 'ras', matrix: [0.01, 0, 0, 0, 0, 0.01, 0, 0, 0, 0, 0.01, 0, 5, 5, 5, 1] }, { frame: 'ras' });
    assert.match(mesh.report.warnings.join(), /no recognisable units/);
    const x = mesh.positions.filter((_, i) => i % 3 === 0), z = mesh.positions.filter((_, i) => i % 3 === 2);
    const span = (v) => v.reduce((a, b) => Math.max(a, b)) - v.reduce((a, b) => Math.min(a, b));
    assert.ok(Math.abs(span(z) - 176 / 60) < 0.01, `length ${span(z)}`);
    assert.ok(Math.abs(x.reduce((a, b) => Math.max(a, b)) + x.reduce((a, b) => Math.min(a, b))) < 0.02, 'centred');
    const moved = await load({ frame: 'ras', matrix: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 80, 0, 1] }, { frame: 'ras' });
    assert.match(moved.report.warnings.join(), /not centred where MNI152 is/);
});

await test('Missing normals are computed, a mirroring node is undone, meshopt is decoded', async () => {
    const plain = await load({ exact: true });
    for (const [what, options] of Object.entries({
        'no normals': { normals: false },
        'flat-shaded': { split: true },
        meshopt: { meshopt: true },
        'mirroring node': { matrix: [-1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1] },
    })) {
        const mesh = await load({ exact: true, ...options });
        assert.equal(mesh.positions.length, plain.positions.length, `${what}: vertices`);
        let agree = 0;
        for (let i = 0; i < mesh.normals.length; i += 3) {
            const side = Math.sign(mesh.positions[i]) * 35 / 60;
            const dot = (mesh.positions[i] - side) * mesh.normals[i] + mesh.positions[i + 1] * mesh.normals[i + 1] + mesh.positions[i + 2] * mesh.normals[i + 2];
            if (dot > 0) agree++;
        }
        assert.ok(agree > (mesh.normals.length / 3) * 0.97, `${what}: only ${agree} of ${mesh.normals.length / 3} normals point out`);
        assert.ok(mesh.sulcalDepth.every((v) => v >= -1 && v <= 1) && mesh.sulcalDepth.some((v) => v > 0.8), what);
    }
});

await test('A dense mesh is simplified to what the renderer draws, keeping its shape and labels', async () => {
    const mesh = await load({ exact: true }, { maxTriangles: 2000 });
    const triangles = mesh.indices.length / 3;
    assert.ok(triangles <= 2400 && triangles > 1000, `${triangles} triangles`);
    assert.match(mesh.report.notes.join(), /Simplified from/);
    assert.ok(nearest(mesh, mniToEngine(...leftmost)) < 0.1);
    assert.equal(mesh.sulcalDepth.length * 3, mesh.positions.length);
    assert.equal(mesh.parcellation.regions.length, 5);
    const atlas = atlasFromVolumes({ id: mesh.id, ...mesh.parcellation }, 32);
    assert.ok(atlas.labels.filter(Boolean).length > 1000);
});

await test('The envelope is the outside of the surface, and a ray stops at it', async () => {
    const mesh = createCortexMesh(await load({ exact: true }));
    const left = [HEMISPHERE_X.left, 0, 0];
    const reach = Math.abs(mniToEngine(...leftmost)[0]);
    assert.ok(Math.abs(mesh.radiusAt(...left) - reach) < 0.08, `${mesh.radiusAt(...left)} vs ${reach}`);
    // Between the hemispheres there is no vertex in the direction itself, but never a hole.
    for (const d of [[0, 1, 0], [0, -1, 0], [0, 0, 1], [0.01, 0.2, 0.9]]) assert.ok(mesh.radiusAt(...d) > 0.5);
    const hit = mesh.hit([4, 0, 0], [-1, 0, 0]);
    assert.ok(Math.abs(hit[0] - reach) < 0.1);
    assert.equal(mesh.hit([4, 3, 0], [-1, 0, 0]), null);
});

await test('Sulcal depth travels in w of the normals, and is flat without one', async () => {
    const imported = await load({ exact: true });
    const { normals } = createCortexMesh(imported);
    assert.ok(Math.abs(normals[7 * 4 + 3] - 2 - imported.sulcalDepth[7]) < 1e-6);
    assert.equal(normals[7 * 4 + 1], imported.normals[7 * 3 + 1]);
    const bare = createCortexMesh(await load({ exact: true, attributes: false }));
    assert.ok(bare.normals.every((v, i) => i % 4 !== 3 || v === 2));
});

// ---------------------------------------------------------------------------
// Refusals
// ---------------------------------------------------------------------------
async function rejects(bytes, pattern) {
    await assert.rejects(importCortex(asFile(bytes, 'bad.glb'), { maxTriangles: 1000 }), (error) => {
        assert.match(error.message, pattern);
        assert.equal(userFacingMessage(error, 'fallback'), error.message);
        return true;
    });
}
const asset = { version: '2.0' };
const triangle = {
    asset, scene: 0, scenes: [{ nodes: [0] }], nodes: [{ mesh: 0 }], meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }],
    accessors: [{ bufferView: 0, componentType: 5126, count: 3, type: 'VEC3' }], bufferViews: [{ buffer: 0, byteLength: 36 }], buffers: [{ byteLength: 36 }],
};

await test('Files that are not a whole GLB are refused', async () => {
    const good = await cortexGlb(cortex, { exact: true });
    await rejects(new Uint8Array(0), /not a binary glTF/);
    await rejects(new TextEncoder().encode('{"asset":{"version":"2.0"}}              '), /not a binary glTF/);
    await rejects(good.slice(0, good.length - 100), /truncated/);
    await rejects(rawGlb('{not json'), /damaged header/);
    await rejects(rawGlb('[]'), /damaged header/);
    const huge = rawGlb({ asset });
    new DataView(huge.buffer).setUint32(12, 0xffffffff, true);
    await rejects(huge, /damaged header/);
    const version1 = rawGlb({ asset });
    new DataView(version1.buffer).setUint32(4, 1, true);
    await rejects(version1, /glTF 1/);
    assert.equal(readGlbChunks(rawGlb({ asset }), 'a').json.asset.version, '2.0');
});

await test('A document that would loop, allocate or fetch is refused before it is decoded', async () => {
    const bin = new Uint8Array(36);
    await rejects(rawGlb({ ...triangle, buffers: [{ uri: 'https://example.com/a.bin', byteLength: 36 }] }), /keeps its data in other files/);
    await rejects(rawGlb({ ...triangle, extensionsRequired: ['KHR_draco_mesh_compression'] }), /Draco/);
    await rejects(rawGlb({ ...triangle, extensionsRequired: ['VENDOR_thing'] }), /not supported: VENDOR_thing/);
    await rejects(rawGlb({ ...triangle, nodes: [{ mesh: 0, children: [1] }, { children: [0] }] }, bin), /do not fit together/);
    await rejects(rawGlb({ ...triangle, nodes: [{ mesh: 0, children: [0] }] }, bin), /do not fit together/);
    await rejects(rawGlb({ ...triangle, accessors: [{ ...triangle.accessors[0], count: 2 ** 31, bufferView: undefined }] }, bin), /too large/);
    await rejects(rawGlb({ ...triangle, accessors: [{ ...triangle.accessors[0], count: 4 }] }, bin), /do not fit together|damaged/);
    await rejects(rawGlb({ ...triangle, bufferViews: [{ buffer: 0, byteLength: 99999 }] }, bin), /do not fit together/);
    await rejects(rawGlb({ ...triangle, bufferViews: [{ buffer: 0, byteLength: 36, extensions: { EXT_meshopt_compression: { buffer: 0, byteLength: 36, byteStride: 256, count: 2 ** 30, mode: 'ATTRIBUTES' } } }] }, bin), /too large/);
    await rejects(rawGlb({ ...triangle, nodes: Array.from({ length: 10001 }, () => ({})) }, bin), /too many parts/);
    await rejects(rawGlb({ asset, scenes: [{}] }), /no triangles/);
});

await test('A mesh with NaN positions or a single point is refused', async () => {
    const nan = new Uint8Array(new Float32Array([0, 0, 0, NaN, 0, 0, 0, 1, 0]).buffer);
    await rejects(rawGlb(triangle, nan), /not numbers/);
    await rejects(rawGlb(triangle, new Uint8Array(36)), /no size|no triangles/);
});

await test('createCortexMesh refuses arrays that do not fit together', () => {
    const good = { id: 'a', positions: new Float32Array(9), normals: new Float32Array(9), indices: Uint32Array.of(0, 1, 2) };
    assert.equal(createCortexMesh(good).vertexCount, 3);
    assert.throws(() => createCortexMesh({ ...good, indices: Uint32Array.of(0, 1, 3) }), /index 3 has no vertex/);
    assert.throws(() => createCortexMesh({ ...good, normals: new Float32Array(6) }), /normals must match/);
    assert.throws(() => createCortexMesh({ ...good, positions: new Float32Array(9).fill(NaN) }), /NaN/);
    assert.throws(() => createCortexMesh({ ...good, sulcalDepth: new Float32Array(1) }), /sulcalDepth/);
});

await test('Pointing at the brain hits the loaded surface, whichever way it is turned', () => {
    // An octahedron that reaches twice as far on the subject's left.
    const mesh = createCortexMesh({
        id: 'octahedron',
        positions: Float32Array.from([1, 0, 0, -1, 0, 0, 0, 1, 0, 0, -1, 0, 0, 0, 1, 0, 0, -1], (d, i) => (i === 0 ? 1 : d * 0.5)),
        normals: Float32Array.from([1, 0, 0, -1, 0, 0, 0, 1, 0, 0, -1, 0, 0, 0, 1, 0, 0, -1]),
        indices: Uint32Array.from([0, 2, 4, 2, 1, 4, 1, 3, 4, 3, 0, 4, 2, 0, 5, 1, 2, 5, 3, 1, 5, 0, 3, 5]),
    });
    const canvas = /** @type {any} */ ({ width: 800, height: 600, getBoundingClientRect: () => ({ left: 0, top: 0, width: 800, height: 600 }) });
    const renderer = { zoom: 3.5, fov: Math.PI / 4, rotation: { x: 0, y: 0 }, getCortexMesh: () => mesh };
    const seen = (/** @type {number} */ x) => screenToBrainCoords(renderer, canvas, x, 300);
    // 0.8 units to the right of the middle, at the distance of the brain, and the same to the left.
    const [left, right] = [-0.8, 0.8].map((x) => 400 + x / (renderer.zoom * Math.tan(renderer.fov / 2) * 4 / 3) * 400);
    const hit = seen(right);
    assert.ok(hit && hit[0] > 0.6, `the subject's left is on the right of the screen (${hit})`);
    assert.equal(seen(left), null, 'nothing there: the sphere of the procedural brain is not used');
    renderer.rotation.y = Math.PI;
    const turned = seen(left);
    assert.ok(turned && turned[0] > 0.6, `turned round, it is on the other side of the screen (${turned})`);
    assert.equal(seen(right), null);
    renderer.getCortexMesh = () => null;
    assert.ok(seen(left) && seen(right));
});

await test('Only what is inside a loaded surface is drawn with it, and the field keeps its tracts', () => {
    const geometry = new BrainGeometry();
    geometry.generate(12, 12);
    assert.equal(drawnGeometry(null, geometry), geometry);
    const mesh = createCortexMesh({ id: 'small', positions: Float32Array.of(0, 0, 0, 1, 0, 0, 0, 1, 0), normals: Float32Array.of(0, 0, 1, 0, 0, 1, 0, 0, 1), indices: Uint32Array.of(0, 1, 2) });
    const radius = 0.9;
    const seen = drawnGeometry(/** @type {any} */ ({ ...mesh, radiusAt: () => radius }), geometry);
    assert.equal(seen.getVertexData(), mesh.positions);
    assert.equal(seen.getIndexCount(), 3);
    const fibers = seen.getFiberVertexCount();
    assert.ok(fibers > 0 && fibers < geometry.getFiberVertexCount(), `${fibers} of ${geometry.getFiberVertexCount()}`);
    for (const [getter, stride] of [['getFiberData', 3], ['getFiberNormalData', 4], ['getFiberDataWithMetadata', 4], ['getFiberPathData', 6], ['getPathwayMetadata', 4]]) {
        assert.equal(seen[getter]().length, fibers * stride, getter);
    }
    // A tract by both ends of its centre line, so that its tube stays whole.
    const ends = seen.getFiberPathData();
    for (let i = 0; i < ends.length; i += 3) assert.ok(Math.hypot(ends[i], ends[i + 1], ends[i + 2]) <= radius + 1e-6);
    for (const [getter, stride] of [['getSomaInstanceData', 9], ['getPointCloudData', 8], ['getSparkSourceData', 12]]) {
        const data = seen[getter]();
        for (let i = 0; i < data.length; i += stride) assert.ok(Math.hypot(data[i], data[i + 1], data[i + 2]) <= radius + 1e-6, getter);
    }
    assert.deepEqual(seen.getFiberAffinityData(32), geometry.getFiberAffinityData(32));
});
