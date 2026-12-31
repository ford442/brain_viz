// tests/test_region_atlas.js
// [Anatomy] The region atlas (docs/tensor-physics.md §3.1, docs/anatomy.md):
// validation, packing, resampling, the committed atlas fixtures, the
// no-atlas default, and the guard that keeps the procedural lobe rules in
// exactly one generator.

import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
    createRegionAtlas,
    packRegionTable,
    regionAtlasPayload,
    resampleLabels,
    resampleRegionAtlas,
    REGION_ROW_LIMITS,
} from '../src/anatomy/region-atlas.js';
import { REGION_TABLE_ROWS, REGION_ROW_FLOATS, REGION_TABLE_BYTE_SIZE, REGION_ZONE_COUNT } from '../src/anatomy/region-table.js';
import { PROCEDURAL_ATLAS_ID, PROCEDURAL_REGIONS, makeProceduralAtlas, proceduralRegionLabel } from '../src/anatomy/procedural-atlas.js';
import { defaultRegionAtlas, regionAtlasAt } from '../src/anatomy/atlas-state.js';
import {
    DEFAULT_REGION,
    hashVoxel,
    makeReferenceFiberAffinities,
    resolveFieldParams,
    stepTensorField,
    voxelToWorld,
} from '../src/physics/tensor-field.js';
import { SUPPORTED_VOXEL_DIMS } from '../src/voxel-dim.js';
import { GOLDEN_ATLASES, atlasFixtureStem, serializeRegionAtlas } from './golden-atlases.js';
import { GOLDEN_FIXTURES, scenarioAtlas } from './golden-scenario.js';
import { computeShader } from '../src/shaders.js';
import { brickComputeShader } from '../src/shaders/brick-compute.js';
import { vertexShader } from '../src/shaders/mesh.js';
import { fiberVertexShader } from '../src/shaders/fiber.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const fixtureDir = join(root, 'tests', 'fixtures');

const fixed = (dim, labelOf, regions = PROCEDURAL_REGIONS, id = 'fixed') => {
    const labels = new Uint8Array(dim ** 3);
    for (let i = 0; i < labels.length; i++) labels[i] = labelOf(i % dim, ((i / dim) | 0) % dim, (i / (dim * dim)) | 0);
    return createRegionAtlas({ id, dim, labels, regions });
};

// ---------------------------------------------------------------------------
// 1. The table layout constants are what the C ABI and WGSL were generated from.
// ---------------------------------------------------------------------------
assert.equal(REGION_TABLE_ROWS, 256, 'labels are u8: the table has exactly one row per label value');
assert.equal(REGION_TABLE_BYTE_SIZE, REGION_TABLE_ROWS * REGION_ROW_FLOATS * 4);
assert.equal(REGION_ZONE_COUNT, 5);
const header = readFileSync(join(root, 'wasm', 'brain_tensor_params.h'), 'utf8');
assert.match(header, new RegExp(`BTE_REGION_TABLE_ROWS ${REGION_TABLE_ROWS}u`));
assert.match(header, new RegExp(`BTE_REGION_ROW_FLOATS ${REGION_ROW_FLOATS}u`));
assert.match(header, new RegExp(`BTE_REGION_ZONE_COUNT ${REGION_ZONE_COUNT}u`));

// ---------------------------------------------------------------------------
// 2. The procedural atlas: the §3.1.1 rules, baked per resolution.
// ---------------------------------------------------------------------------
await test('The procedural atlas: the §3.1.1 rules, baked per resolution', async () => {
    const atlas = makeProceduralAtlas(32);
    assert.equal(atlas.id, PROCEDURAL_ATLAS_ID);
    assert.deepEqual(atlas.regions, PROCEDURAL_REGIONS);
    assert.deepEqual(atlas.regions[0], DEFAULT_REGION, 'label 0 is the Default row');
    // Labels equal zones in the procedural table.
    atlas.regions.forEach((row, label) => assert.equal(row.zone, label));
    // Every voxel's label is the rule at its float32 §4.1 position.
    for (let i = 0; i < atlas.labels.length; i += 97) {
        const x = i % 32, y = ((i / 32) | 0) % 32, z = (i / 1024) | 0;
        assert.equal(atlas.labels[i], proceduralRegionLabel(voxelToWorld(x, 32), voxelToWorld(y, 32), voxelToWorld(z, 32)));
    }
    const counts = new Array(5).fill(0);
    for (const l of atlas.labels) counts[l]++;
    assert.deepEqual(counts, [4301, 10240, 11264, 5280, 1683], 'the procedural lobes at 32³ moved');
    assert.equal(atlas.generator, makeProceduralAtlas, 'the procedural atlas regenerates itself');
    assert.ok(Object.isFrozen(atlas));
    // At every supported dim it is the rules evaluated there, never an upscale.
    for (const dim of SUPPORTED_VOXEL_DIMS) {
        const at = resampleRegionAtlas(atlas, dim);
        assert.equal(at.dim, dim);
        assert.deepEqual(at.labels, makeProceduralAtlas(dim).labels, `procedural atlas at ${dim}³ is not regenerated`);
    }
    assert.equal(resampleRegionAtlas(atlas, 32), atlas, 'same-dim resample returns the atlas itself');
});

// ---------------------------------------------------------------------------
// 3. The committed atlas fixtures are what the generators produce (the C++
//    golden test reads these files; tests/golden-atlases.js is the format).
// ---------------------------------------------------------------------------
await test('The committed atlas fixtures are what the generators produce (the C++ golden test reads these files; tests/golden-atlases.js is the format)', async () => {
    const used = new Set(GOLDEN_FIXTURES.map(({ scenario }) => `${scenarioAtlas(scenario).id}@${scenario.voxelDim}`));
    assert.ok(used.has('procedural@32') && used.has('shells-v1@32'), 'a golden scenario stopped using an atlas fixture');
    for (const key of used) {
        const [id, dimText] = key.split('@');
        const dim = Number(dimText);
        const atlas = GOLDEN_ATLASES[id](dim);
        const stem = atlasFixtureStem(id, dim);
        const bytes = new Uint8Array(readFileSync(join(fixtureDir, `${stem}.nwra`)));
        assert.deepEqual(bytes, serializeRegionAtlas(atlas),
            `${stem}.nwra no longer matches its generator — regenerate with node scripts/gen_tensor_fixture.mjs`);
        const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
        assert.equal(String.fromCharCode(...bytes.subarray(0, 4)), 'NWRA');
        assert.equal(view.getUint32(4, true), 1);
        assert.equal(view.getUint32(8, true), dim);
        assert.equal(view.getUint32(12, true), atlas.regions.length);
    }
    // The shells atlas exercises what the procedural one cannot.
    const shells = GOLDEN_ATLASES['shells-v1'](32);
    const zones = shells.regions.map((r) => r.zone);
    assert.ok(zones.filter((z) => z === 1).length >= 2, 'shells-v1 needs two labels in one zone');
    assert.ok(shells.regions.some((r) => r.zone !== 1 && r.flowBias < -0.1), 'shells-v1 needs a flow bias outside the frontal zone');
    assert.ok(shells.regions.some((r) => r.zone === 0 && r !== shells.regions[0] && r.decay !== DEFAULT_REGION.decay),
        'shells-v1 needs a zone-0 row that is not the Default physics');
    const present = new Set(shells.labels);
    shells.regions.forEach((_, label) => assert.ok(present.has(label), `shells-v1 label ${label} covers no voxel at 32³`));
});

// ---------------------------------------------------------------------------
// 4. Validation: an atlas that could make a stepper misbehave never exists.
// ---------------------------------------------------------------------------
await test('Validation: an atlas that could make a stepper misbehave never exists', async () => {
    const labels = new Uint8Array(32 ** 3);
    const ok = { id: 'v', dim: 32, labels, regions: [DEFAULT_REGION] };
    assert.doesNotThrow(() => createRegionAtlas(ok));
    const bad = (patch, re, why) => assert.throws(() => createRegionAtlas({ ...ok, ...patch }), re, why);
    bad({ id: '' }, /id/, 'an atlas needs an id');
    bad({ dim: 16 }, /supported voxel dimension/, 'dim must be a SUPPORTED_VOXEL_DIMS member');
    bad({ labels: new Uint8Array(10) }, /labels/, 'label count must be dim³');
    bad({ labels: Array.from(labels) }, /Uint8Array/, 'labels must be a Uint8Array');
    bad({ regions: [] }, /1 to 256 rows/, 'the table cannot be empty');
    bad({ regions: new Array(257).fill(DEFAULT_REGION) }, /1 to 256 rows/, 'the table has at most 256 rows');
    const withLabel = new Uint8Array(labels); withLabel[123] = 1;
    bad({ labels: withLabel }, /label 1 has no row/, 'every label needs a row');
    const row = (patch) => [{ ...DEFAULT_REGION, ...patch }];
    bad({ regions: row({ decay: 1.0001 }) }, /decay/, 'decay above 1 would be gain');
    bad({ regions: row({ decay: 0.4 }) }, /decay/, 'decay below 0.5 leaves the Sterbenz range');
    bad({ regions: row({ diffusion: 0.3 }) }, /diffusion/, 'diffusion above 0.25 can overshoot §6.7');
    bad({ regions: row({ diffusion: -0.01 }) }, /diffusion/);
    bad({ regions: row({ flowBias: 1.5 }) }, /flowBias/);
    bad({ regions: row({ decay: Number.NaN }) }, /decay/);
    bad({ regions: row({ zone: 5 }) }, /zone/, 'zone indexes retentionBias');
    bad({ regions: row({ zone: 1.5 }) }, /zone/, 'zone is an integer');
    bad({ regions: [null] }, /not an object/);
    // The bounds the C++ engine enforces are these (wasm/src/atlas.cpp).
    assert.deepEqual(REGION_ROW_LIMITS, { decay: [0.5, 1.0], diffusion: [0.0, 0.25], flowBias: [-1.0, 1.0] });
    // createRegionAtlas copies: the caller's array cannot change the atlas later.
    const source = new Uint8Array(labels);
    const atlas = createRegionAtlas({ ...ok, labels: source });
    source[0] = 200;
    assert.equal(atlas.labels[0], 0);
});

// ---------------------------------------------------------------------------
// 5. Packing: the GPU uniform and the C ABI table.
// ---------------------------------------------------------------------------
await test('Packing: the GPU uniform and the C ABI table', async () => {
    const table = packRegionTable(PROCEDURAL_REGIONS);
    assert.ok(table instanceof Float32Array);
    assert.equal(table.byteLength, REGION_TABLE_BYTE_SIZE);
    PROCEDURAL_REGIONS.forEach((r, i) => {
        assert.deepEqual(Array.from(table.subarray(i * 4, i * 4 + 4)),
            [Math.fround(r.decay), Math.fround(r.diffusion), Math.fround(r.flowBias), r.zone]);
    });
    for (let i = PROCEDURAL_REGIONS.length; i < REGION_TABLE_ROWS; i++) {
        assert.deepEqual(Array.from(table.subarray(i * 4, i * 4 + 4)), Array.from(table.subarray(0, 4)),
            'a row past the table must repeat row 0, not read zeros');
    }
    const payload = regionAtlasPayload(makeProceduralAtlas(48));
    assert.equal(payload.dim, 48);
    assert.equal(payload.labels.length, 48 ** 3);
    assert.equal(payload.table.length, PROCEDURAL_REGIONS.length * REGION_ROW_FLOATS, 'the ABI gets only the real rows');
});

// ---------------------------------------------------------------------------
// 6. Resampling a fixed label volume: an exact mode filter.
// ---------------------------------------------------------------------------
await test('Resampling a fixed label volume: an exact mode filter', async () => {
    // Up by 2 replicates; down by 2 restores it (8 equal votes per cell).
    const blocky = fixed(32, (x, y, z) => ((x >> 2) + (y >> 3) + (z >> 1)) % 5);
    const up = resampleRegionAtlas(blocky, 64);
    assert.equal(up.dim, 64);
    assert.equal(up.generator, null);
    for (let i = 0; i < up.labels.length; i += 131) {
        const x = i % 64, y = ((i / 64) | 0) % 64, z = (i / 4096) | 0;
        assert.equal(up.labels[i], blocky.labels[(z >> 1) * 1024 + (y >> 1) * 32 + (x >> 1)]);
    }
    assert.deepEqual(resampleRegionAtlas(up, 32).labels, blocky.labels, '32 → 64 → 32 must round-trip');
    // A non-integer ratio: every output label is one of the source labels near it.
    const halves = fixed(32, (x) => (x < 16 ? 1 : 2));
    const at48 = resampleRegionAtlas(halves, 48);
    for (let i = 0; i < at48.labels.length; i++) {
        const x = i % 48;
        assert.equal(at48.labels[i], x < 24 ? 1 : 2, `mode filter moved the x = 16 boundary at 48³ (x = ${x})`);
    }
    // Ties: the centre voxel's label if it is tied, else the lowest tied label.
    assert.deepEqual(Array.from(resampleLabels(Uint8Array.from([3, 7, 7, 3, 3, 7, 7, 3]), 2, 1)), [3],
        'a 4–4 tie at 2 → 1 goes to the lower label (no source voxel is the centre)');
    // Labels are data, not numbers: a resample never invents a label.
    const sparse = fixed(32, (x, y, z) => (hashVoxel(x, y, z, 9) > 0.7 ? 4 : 0));
    for (const dim of [48, 64]) {
        const r = resampleRegionAtlas(sparse, dim);
        assert.ok(r.labels.every((l) => l === 0 || l === 4), `resample to ${dim}³ invented a label`);
    }
});

// ---------------------------------------------------------------------------
// 7. Renderer state (src/anatomy/atlas-state.js): what both backends do with
//    setRegionAtlas() and setVoxelDim().
// ---------------------------------------------------------------------------
await test('Renderer state (src/anatomy/atlas-state.js): what both backends do with setRegionAtlas() and setVoxelDim()', async () => {
    assert.deepEqual(defaultRegionAtlas(48).labels, makeProceduralAtlas(48).labels);
    assert.deepEqual(regionAtlasAt(null, 64).labels, makeProceduralAtlas(64).labels, 'null restores the procedural atlas');
    const blocky = fixed(32, (x) => (x >> 3) % 2);
    const at64 = regionAtlasAt(blocky, 64);
    assert.equal(at64.dim, 64);
    assert.equal(at64.id, 'fixed');
    assert.throws(() => regionAtlasAt({ id: 'bad', dim: 32, labels: new Uint8Array(5), regions: [DEFAULT_REGION] }, 32), /labels/);
});

// ---------------------------------------------------------------------------
// 8. With no atlas every voxel steps with the Default row — the same as an
//    atlas of all label 0 over [DEFAULT_REGION], and what the C++ engine does
//    before one is uploaded.
// ---------------------------------------------------------------------------
await test('With no atlas every voxel steps with the Default row — the same as an atlas of all label 0 over [DEFAULT_REGION], and what the C++ engine does before one is uploaded', async () => {
    const dim = 32;
    const seed = new Float32Array(dim ** 3);
    for (let i = 0; i < seed.length; i++) seed[i] = hashVoxel(i, 1, 2, 3) * 0.7;
    const params = resolveFieldParams({ voxelDim: dim, retentionBiasX: 1.5 });
    const fiberAffinity = makeReferenceFiberAffinities(dim);
    const step = (regionAtlas) => {
        const next = new Float32Array(seed.length);
        stepTensorField(seed, next, { params, fiberAffinity, frame: 3, regionAtlas });
        return next;
    };
    const none = step(null);
    const zeros = createRegionAtlas({ id: 'zeros', dim, labels: new Uint8Array(dim ** 3), regions: [DEFAULT_REGION] });
    assert.deepEqual(step(zeros), none);
    assert.notDeepEqual(step(makeProceduralAtlas(dim)), none, 'the procedural atlas must differ from the Default field');
    assert.throws(() => step(makeProceduralAtlas(48)), /48/, 'an atlas at another dim must be refused, not misindexed');
});

// ---------------------------------------------------------------------------
// 9. The WGSL reads the atlas and nothing else: every shader that steps or
//    draws regional physics binds the labels and the table.
// ---------------------------------------------------------------------------
for (const [name, source, labelBinding, tableBinding] of [
    ['volumetric-compute', computeShader, 5, 6],
    ['brick-compute', brickComputeShader, 7, 8],
    ['mesh vertex', vertexShader, 7, 8],
    ['fiber vertex', fiberVertexShader, 7, 8],
]) {
    assert.match(source, new RegExp(`@binding\\(${labelBinding}\\) var regionLabels: texture_3d<u32>`), `${name}: label texture binding`);
    assert.match(source, new RegExp(`@binding\\(${tableBinding}\\) var<uniform> regionTable: array<vec4<f32>, ${REGION_TABLE_ROWS}>`), `${name}: region table binding`);
    assert.doesNotMatch(source, /getRegionPhysics\(\s*(worldPosition|midpoint)\b/, `${name}: region physics read from a position, not a label`);
}

// ---------------------------------------------------------------------------
// 10. The procedural lobe rules exist in exactly one place. They used to be
//     written in the JS reference, the C++ engine and WGSL; a copy that comes
//     back would silently disagree with the atlas the moment a real one loads.
//     The same goes for any other cut-off that says where a lobe is: statistics,
//     coupling, phantoms and BCI projection read the atlas too (docs/anatomy.md).
// ---------------------------------------------------------------------------
await test('The procedural lobe rules exist in exactly one place. They used to be written in the JS reference, the C++ engine and WGSL; a copy that comes back would silently disagree with the atlas the moment a real one loads', async () => {
    const RULES = [
        ['frontal z > 0.5', /(?:\.|\bw)z\s*>\s*(?:fr\()?0\.5(?:f|\b)/],
        ['occipital z < -0.5', /(?:\.|\bw)z\s*<\s*(?:fr\()?-0\.5(?:f|\b)/],
        ['temporal |x| > 0.8', /abs\(\s*(?:[\w.]*\.|w)x\s*\)\s*>\s*(?:fr\()?0\.8(?:f|\b)/],
        ['parietal y > 0.6', /(?:\.|\bw)y\s*>\s*(?:fr\()?0\.6(?:f|\b)/],
    ];
    const HOME = 'src/anatomy/procedural-atlas.js';
    // A field position (wx, wy, wz) held against a fraction is a lobe by another
    // name: `wz > 0.3`, `Math.abs(wx) > 0.4`, `0.3 - wz`, `Math.max(0, wy - 0.25)`.
    const LITERAL = String.raw`-?(?:fr\()?0?\.\d+f?`;
    const POSITION = String.raw`(?:(?:Math\.|std::)?f?abs\(\s*w[xyz]\s*\)|\bw[xyz]\b)`;
    const CUTOFFS = [
        new RegExp(String.raw`${POSITION}\s*[<>]=?\s*${LITERAL}`),
        new RegExp(String.raw`(?<![\w.])${LITERAL}\s*[<>]=?\s*${POSITION}`),
        new RegExp(String.raw`max\(\s*0(?:\.0)?f?,\s*(?:${POSITION}\s*[-+]\s*${LITERAL}|${LITERAL}\s*-\s*${POSITION})`),
    ];
    for (const sample of ['if (wz > 0.3) {', 'Math.abs(wx) > 0.4', 'Math.max(0, wz + 0.3) ** 2', 'Math.max(0, 0.3 - wy)', 'Math.max(0, wz - 0.3) / 0.7', 'wz < -0.5f']) {
        assert.ok(CUTOFFS.some((re) => re.test(sample)), `test premise: the guard recognises "${sample}"`);
    }
    const files = [];
    const walk = (dir) => {
        for (const entry of readdirSync(dir)) {
            const path = join(dir, entry);
            if (statSync(path).isDirectory()) { if (entry !== 'node_modules' && entry !== 'build') walk(path); continue; }
            if (/\.(js|mjs|cjs|cpp|h|hpp|wgsl)$/.test(entry)) files.push(path);
        }
    };
    for (const dir of ['src', 'wasm', 'scripts']) walk(join(root, dir));
    assert.ok(files.length > 50, 'test premise: the source walk found the tree');
    const homeHits = [];
    for (const path of files) {
        const rel = relative(root, path).split('\\').join('/');
        const text = readFileSync(path, 'utf8');
        const code = text.split('\n').filter((line) => !/^\s*(\/\/|\*|\/\*)/.test(line)).join('\n');
        if (rel !== HOME) {
            for (const re of CUTOFFS) {
                assert.doesNotMatch(code, re, `${rel} decides where a lobe is with a cut-off of its own. Read the region atlas, or regionShapes() for its extent.`);
            }
        }
        for (const [rule, re] of RULES) {
            if (!re.test(code)) continue;
            if (rel === HOME) homeHits.push(rule);
            else assert.fail(`${rel} contains the §3.1.1 ${rule} rule. The procedural lobes are data now: ` +
                `read the region atlas (labels + table) instead of re-deriving them — docs/tensor-physics.md §3.1.`);
        }
    }
    assert.deepEqual(homeHits, RULES.map(([rule]) => rule), `every rule must be found in ${HOME} (is this guard still looking?)`);
});
