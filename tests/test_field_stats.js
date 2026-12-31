// tests/test_field_stats.js
// [Telemetry] Region statistics of the field (docs/field-telemetry.md): the CPU
// twin the GPU pass is held to, when samples are taken, and every consumer that
// used to have a definition of "frontal" of its own. The GPU pass itself runs in
// verification/verify_field_stats.mjs.
import assert from 'node:assert/strict';
import test from 'node:test';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

import { makeProceduralAtlas } from '../src/anatomy/procedural-atlas.js';
import { createRegionAtlas } from '../src/anatomy/region-atlas.js';
import { TensorResampler } from '../src/bci/tensor-resampler.js';
import { MINI_ROUTINES } from '../src/mini-routines.js';
import { LiveInputBus } from '../src/live-input-bus.js';
import { decodeFieldStats, fieldStatsShader, STATS_LABEL_WORDS } from '../src/shaders/field-stats-compute.js';
import { SynaptiXCouplingModel } from '../src/synaptix-coupling.js';
import { computeFieldStats, FIELD_REGIONS, fieldStatsFromSums, regionMeans, STAT, STATS_PER_LABEL, ZONE_REGIONS } from '../src/telemetry/field-stats.js';
import { FieldStatsSampler } from '../src/telemetry/field-stats-sampler.js';
import { applyFieldTelemetryMethods, isHighlighted } from '../src/telemetry/field-telemetry.js';
import { registerFieldSignals } from '../src/telemetry/field-signals.js';
import { regionShapes } from '../src/telemetry/region-shapes.js';
import { correlationMatrix, ScopeHistory, scopeCsv, scopeRows, traceSpectrum } from '../src/telemetry/scope-data.js';
import { makeShellAtlas } from './golden-atlases.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const near = (actual, expected, tolerance = 1e-9, what = '') => assert.ok(Math.abs(actual - expected) <= tolerance, `${what} ${actual} is not ${expected}`);

/** A repeatable field in [0, 1). */
const noise = (count, seed) => Float32Array.from({ length: count }, (_, i) => ((Math.imul(i + seed, 1103515245) >>> 16) & 1023) / 1024);

// --- 1. The CPU twin -------------------------------------------------------

await test('Statistics match a direct computation, per label, lobe and whole field', () => {
    for (const atlas of [makeProceduralAtlas(32), makeShellAtlas(32)]) {
        const human = noise(atlas.labels.length, 1);
        const ai = noise(atlas.labels.length, 7);
        const stats = computeFieldStats(human, ai, atlas, 1.5);
        assert.equal(stats.time, 1.5);
        const direct = (keep) => {
            const at = [...human.keys()].filter((i) => keep(atlas.labels[i]));
            const mean = (f) => at.reduce((sum, i) => sum + f(i), 0) / at.length;
            const [h, a] = [mean((i) => human[i]), mean((i) => ai[i])];
            const [vh, va] = [mean((i) => (human[i] - h) ** 2), mean((i) => (ai[i] - a) ** 2)];
            const x = (i) => ((i % atlas.dim) / atlas.dim * 2 - 1) * 1.6;
            return {
                count: at.length, mean: h, variance: vh, peak: Math.max(...at.map((i) => human[i])),
                active: mean((i) => (human[i] > 0.1 ? 1 : 0)), x: mean((i) => human[i] * x(i)) / h,
                cross: mean((i) => human[i] * ai[i]), correlation: mean((i) => (human[i] - h) * (ai[i] - a)) / Math.sqrt(vh * va),
            };
        };
        const check = (region, expected, what) => {
            assert.equal(region.count, expected.count, what);
            for (const key of ['mean', 'variance', 'peak', 'active']) near(region.human[key], expected[key], 1e-9, `${what} ${key}`);
            near(region.human.centroid[0], expected.x, 1e-6, `${what} centroid`);
            near(region.cross, expected.cross, 1e-9, `${what} cross`);
            near(region.correlation, expected.correlation, 1e-6, `${what} correlation`);
        };
        stats.labels.forEach((region, label) => { if (region.count) check(region, direct((l) => l === label), `${atlas.id} ${region.name}`); });
        for (const name of FIELD_REGIONS) {
            const zone = ZONE_REGIONS.indexOf(name);
            check(stats.regions[name], direct((l) => atlas.regions[l].zone === zone), `${atlas.id} ${name}`);
        }
        check(stats.field, direct(() => true), `${atlas.id} field`);
    }
});

await test('Silence, NaN and a missing partner have defined statistics', () => {
    const atlas = makeProceduralAtlas(32);
    const quiet = computeFieldStats(new Float32Array(32 ** 3), null, atlas);
    for (const region of Object.values(quiet.regions)) {
        assert.deepEqual(region.human, { mean: 0, variance: 0, peak: 0, active: 0, centroid: null });
        assert.equal(region.correlation, 0);
    }
    const broken = new Float32Array(32 ** 3).fill(0.5);
    broken[0] = NaN;
    broken[1] = 7;
    const stats = computeFieldStats(broken, null, atlas);
    assert.ok(Number.isFinite(stats.field.human.mean));
    assert.equal(stats.field.human.peak, 1, 'a value above the range counts as 1, as on the GPU');
    assert.throws(() => computeFieldStats(new Float32Array(10), null, atlas), /needs fields of 32768/);
});

await test('A 256-row parcellation keeps every label apart', () => {
    const dim = 32;
    const labels = Uint8Array.from({ length: dim ** 3 }, (_, i) => i % 256);
    const regions = Array.from({ length: 256 }, (_, i) => ({ name: `parcel-${i}`, zone: i % 5, decay: 0.96, diffusion: 0.1, flowBias: 0 }));
    const atlas = createRegionAtlas({ id: 'parcels', dim, labels, regions });
    const field = Float32Array.from(labels, (label) => label / 256);
    const stats = computeFieldStats(field, null, atlas);
    stats.labels.forEach((region, label) => near(region.human.mean, label / 256, 1e-7, region.name));
    assert.equal(stats.labels[255].name, 'parcel-255');
});

await test('The GPU words decode to the sums, across a 32-bit carry', () => {
    const words = new Uint32Array(STATS_LABEL_WORDS);
    words[STAT.SUM * 2] = 2 ** 19;
    words[STAT.SUM * 2 + 1] = 3; // 3 · 2³² + 2¹⁹, in units of 2⁻¹⁹
    words[STAT.ACTIVE * 2] = 42;
    words[STAT.PEAK * 2] = 2 ** 18;
    const sums = decodeFieldStats(words);
    assert.equal(sums.length, STATS_PER_LABEL);
    assert.equal(sums[STAT.SUM], 3 * 2 ** 13 + 1);
    assert.equal(sums[STAT.ACTIVE], 42, 'counts are whole numbers, not fixed point');
    assert.equal(sums[STAT.PEAK], 0.5);
    const atlas = createRegionAtlas({ id: 'one', dim: 32, labels: new Uint8Array(32 ** 3), regions: [{ name: 'all', zone: 0, decay: 0.96, diffusion: 0.1, flowBias: 0 }] });
    near(fieldStatsFromSums(sums, atlas, 0).labels[0].human.active, 42 / 32 ** 3);
});

await test('The pass stays within compatibility mode: at most four storage buffers', () => {
    assert.ok((fieldStatsShader.match(/var<storage/g) ?? []).length <= 4);
});

// --- 2. When samples are taken ---------------------------------------------

/** Drives a sampler as a renderer does; returns the times it sampled. */
function drive(sampler, times) {
    const taken = [];
    for (const time of times) {
        if (!sampler.due(time)) continue;
        sampler.taken(time);
        sampler.publish({ time });
        taken.push(time);
    }
    return taken;
}
const steps = (seconds, perFrame = 1) => Array.from({ length: Math.floor(seconds / 0.016 / perFrame) }, (_, i) => i * perFrame * 0.016);

await test('Nothing is sampled until someone asks, and polling keeps it going', () => {
    const sampler = new FieldStatsSampler();
    assert.deepEqual(drive(sampler, steps(1)), []);
    assert.equal(sampler.poll(), null);
    assert.equal(drive(sampler, steps(1)).length, 1, 'one question, one sample');
    assert.equal(sampler.poll()?.sequence, 1);
});

await test('A subscriber gets its rate in simulated time, whatever the frame rate', () => {
    for (const perFrame of [1, 2, 4]) {
        const sampler = new FieldStatsSampler();
        let count = 0;
        const stop = sampler.subscribe(() => { count++; }, { hz: 10 });
        drive(sampler, steps(5, perFrame));
        assert.ok(count >= 47 && count <= 51, `${perFrame} steps per frame gave ${count} samples in 5 s`);
        stop();
        drive(sampler, steps(6).filter((t) => t > 5));
        assert.ok(count <= 51, 'nothing after unsubscribing');
    }
    assert.throws(() => new FieldStatsSampler().subscribe(() => {}, { hz: 0 }), /hz must be above 0/);
});

await test('Each subscriber keeps its own rate, and one that throws does not stop the rest', () => {
    const sampler = new FieldStatsSampler();
    const counts = { slow: 0, fast: 0 };
    const error = console.error;
    console.error = () => {};
    try {
        sampler.subscribe(() => { throw new Error('broken'); }, { hz: 30 });
        sampler.subscribe(() => { counts.slow++; }, { hz: 2 });
        sampler.subscribe(() => { counts.fast++; }, { hz: 20 });
        drive(sampler, steps(4));
    } finally { console.error = error; }
    assert.ok(counts.slow >= 7 && counts.slow <= 9, `slow ${counts.slow}`);
    assert.ok(counts.fast >= 70 && counts.fast <= 82, `fast ${counts.fast}`);
});

await test('A paused field is sampled again only when it was changed', () => {
    const sampler = new FieldStatsSampler();
    sampler.subscribe(() => {}, { hz: 10 });
    drive(sampler, [1]);
    assert.deepEqual(drive(sampler, Array(50).fill(1)), []);
    sampler.invalidate();
    assert.equal(drive(sampler, Array(50).fill(1)).length, 1);
});

// --- 3. One definition of a region -----------------------------------------

await test('BCI projection and coupling follow the atlas, not a lobe of their own', () => {
    for (const atlas of [makeProceduralAtlas(32), makeShellAtlas(32)]) {
        const shapes = regionShapes(atlas);
        const resampler = new TensorResampler({ CH: 'occipitalLeft' }, atlas);
        const quiet = { alpha: 0, beta: 0, gamma: 0 };
        const field = resampler.project({ bands: quiet, quality: 1, channels: { CH: { quality: 1, bands: { ...quiet, alpha: 1 } } } });
        const at = field.indexOf(field.reduce((m, v) => Math.max(m, v), 0));
        const peak = [at % 32, Math.floor(at / 32) % 32, Math.floor(at / 1024)].map((c) => (c / 32) * 2 - 1);
        peak.forEach((c, axis) => near(c, shapes.occipital.left.center[axis], 1 / 32 + 1e-9, `${atlas.id} axis ${axis}`));
    }
    const atlas = makeShellAtlas(32);
    const resampler = new TensorResampler(undefined, makeProceduralAtlas(32));
    const before = resampler.masks.get('frontalLeft');
    resampler.setAtlas(atlas);
    assert.notDeepEqual(resampler.masks.get('frontalLeft'), before);
    const same = resampler.masks;
    resampler.setAtlas(atlas);
    assert.equal(resampler.masks, same);
});

await test('Coupling sees regions that rise and fall together', () => {
    const run = (/** @type {number} */ sign) => {
        const model = new SynaptiXCouplingModel();
        const means = (/** @type {number} */ v) => Object.fromEntries(FIELD_REGIONS.map((name) => [name, v]));
        for (let i = 0; i < 20; i++) model.update(i * 0.1, means(0.3 + 0.2 * Math.sin(i)), means(0.3 + sign * 0.2 * Math.sin(i)));
        return model.stats;
    };
    near(run(1).globalCoupling, 1, 1e-6);
    assert.equal(run(-1).globalCoupling, 0);
    assert.ok(run(1).avatarAEnergy > 0);
    const model = new SynaptiXCouplingModel();
    const atlas = makeProceduralAtlas(32);
    const means = regionMeans(noise(32 ** 3, 3), atlas);
    model.update(5, means, means);
    model.update(5, means, means);
    assert.equal(model.samples.length, 1, 'the same instant counts once');
    model.update(0, means, means);
    assert.equal(model.samples.length, 1, 'a restarted clock starts a new window');
});

await test('Only the renderers touch their copy of the field', () => {
    const offenders = [];
    const walk = (/** @type {string} */ dir) => {
        for (const entry of readdirSync(dir)) {
            const path = join(dir, entry);
            const rel = relative(root, path).split('\\').join('/');
            if (statSync(path).isDirectory()) { if (!/^src\/brain-renderer(-webgl)?$/.test(rel)) walk(path); continue; }
            if (/\.(js|mjs|py)$/.test(entry) && !/^src\/brain-renderer(-webgl)?\.js$/.test(rel) && readFileSync(path, 'utf8').includes('_lastHumanTensor')) offenders.push(rel);
        }
    };
    for (const dir of ['src', 'verification', 'scripts']) walk(join(root, dir));
    assert.deepEqual(offenders, [], 'on WebGPU that copy is stale: use getFieldStats(), or getVoxelDataSnapshot() for the voxels');
});

// --- 4. The facade ----------------------------------------------------------

await test('A highlight names a lobe or a label, and refuses anything else', () => {
    class Renderer { constructor() { this.fieldStats = new FieldStatsSampler(); this.regionHighlight = 0; } }
    applyFieldTelemetryMethods(Renderer);
    const renderer = /** @type {any} */ (new Renderer());
    renderer.setRegionHighlight({ region: 'temporal' });
    assert.ok(isHighlighted(renderer.regionHighlight, 9, ZONE_REGIONS.indexOf('temporal')));
    assert.ok(!isHighlighted(renderer.regionHighlight, 9, ZONE_REGIONS.indexOf('frontal')));
    renderer.setRegionHighlight({ label: 0 });
    assert.ok(isHighlighted(renderer.regionHighlight, 0, 2) && !isHighlighted(renderer.regionHighlight, 1, 2));
    renderer.setRegionHighlight(null);
    assert.ok(!isHighlighted(renderer.regionHighlight, 0, 0));
    assert.throws(() => renderer.setRegionHighlight({ region: 'left' }), /unknown region/);
    assert.throws(() => renderer.setRegionHighlight({ label: 256 }), /unknown region label/);
});

await test('field.* signals: lobes and labels, and no sampling while nothing reads them', () => {
    globalThis.window ??= /** @type {any} */ (new EventTarget());
    let asked = 0;
    let atlas = makeShellAtlas(32);
    const field = noise(32 ** 3, 5);
    const renderer = {
        params: {},
        setParams() {},
        getRegionAtlas: () => atlas,
        getFieldStats: () => { asked++; return computeFieldStats(field, null, atlas); },
    };
    const player = { isPlaying: false };
    const bus = new LiveInputBus(/** @type {any} */ (renderer));
    registerFieldSignals(bus, renderer, player);
    bus.tick(0.05, 0);
    assert.equal(asked, 0);
    assert.equal(bus.getFeatureValue('field.frontal', 'mean'), 0);

    player.isPlaying = true;
    bus.tick(0.05, 1000);
    const expected = computeFieldStats(field, null, atlas);
    near(bus.getFeatureValue('field.frontal', 'mean'), expected.regions.frontal.human.mean);
    near(bus.getFeatureValue('field.prefrontal_left', 'peak'), expected.labels[2].human.peak);
    near(bus.getFeatureValue('field', 'active'), expected.field.human.active);

    atlas = makeProceduralAtlas(32);
    bus.tick(0.05, 2000);
    assert.ok(!bus.sources.has('field.prefrontal_left'), 'the labels follow the atlas');
    assert.ok(bus.sources.has('field.frontal'));
});

await test('The bundled Field Feedback routine takes the branch the field calls for', () => {
    const run = (/** @type {number} */ level) => {
        const atlas = makeProceduralAtlas(32);
        const stats = computeFieldStats(new Float32Array(32 ** 3).fill(level), null, atlas);
        const renderer = { params: {}, setParams() {}, getRegionAtlas: () => atlas, getFieldStats: () => stats };
        const bus = new LiveInputBus(/** @type {any} */ (renderer));
        registerFieldSignals(bus, renderer, { isPlaying: true });
        bus.tick(0.05, 1000);
        return MINI_ROUTINES[';'].filter((event) => event.if === undefined || bus.evaluateCondition(event.if)).map((event) => event.type);
    };
    assert.ok(run(0.3).includes('gaba') && !run(0.3).includes('stimulus'));
    assert.ok(run(0).includes('stimulus') && !run(0).includes('gaba'));
    assert.equal(run(0.3).filter((type) => type === 'text').length, run(0).filter((type) => type === 'text').length, 'one message per branch');
});

// --- 5. What the Scope tab computes -----------------------------------------

const sampleAt = (time, atlas = makeProceduralAtlas(32), level = 0.5) => computeFieldStats(new Float32Array(32 ** 3).fill(level), null, atlas, time);

await test('The scope keeps one recording: ten seconds, one atlas, no gap', () => {
    const history = new ScopeHistory(1);
    for (let i = 0; i <= 20; i++) history.push(sampleAt(i * 0.1));
    near(history.samples[0].time, 1, 0.1 + 1e-9);
    history.push(sampleAt(2.05, makeShellAtlas(32)));
    assert.equal(history.samples.length, 1, 'another atlas');
    history.push(sampleAt(2.05, makeShellAtlas(32), 0.2));
    assert.equal(history.samples.length, 1, 'the same instant again');
    near(history.samples[0].field.human.mean, 0.2, 1e-6);
    history.push(sampleAt(0.1, makeShellAtlas(32)));
    assert.equal(history.samples.length, 1, 'a restarted clock');
});

await test('Rows, spectrum, correlation and CSV', () => {
    const samples = [sampleAt(0, makeShellAtlas(32), 0.1), sampleAt(0.1, makeShellAtlas(32), 0.4)];
    assert.deepEqual(scopeRows(samples, 'lobes').map((row) => row.name), FIELD_REGIONS);
    assert.equal(scopeRows(samples, 'labels').length, 8);
    assert.equal(scopeRows(samples, 'labels', 3).length, 3);

    const times = Array.from({ length: 128 }, (_, i) => i / 20);
    const spectrum = traceSpectrum(times, times.map((t) => 0.5 + 0.2 * Math.sin(2 * Math.PI * 2.5 * t)));
    assert.ok(spectrum);
    const top = spectrum.amplitude.reduce((best, v, i, all) => (i > 0 && v > all[best] ? i : best), 1);
    near(top * spectrum.hz, 2.5, spectrum.hz);
    assert.equal(traceSpectrum([0, 1], [0, 1]), null);

    const r = correlationMatrix([[1, 2, 3], [2, 4, 6], [3, 2, 1], [5, 5, 5]]);
    near(r[0][1], 1);
    near(r[0][2], -1);
    assert.equal(r[0][3], 0, 'a flat trace correlates with nothing');

    const lines = scopeCsv(samples, 'lobes').split('\r\n');
    assert.equal(lines.length, 1 + 2 * (FIELD_REGIONS.length + 1));
    assert.match(lines[0], /^simulated_time_s,region,human_mean,/);
    assert.ok(lines.every((line) => line.split(',').length === lines[0].split(',').length));
});
