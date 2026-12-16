// tests/test_personality.js
// [Personality] Personality records (docs/personality.md): schema
// validation, the built-in library, deterministic field expansion through the
// region atlas, stored-volume round trips, neuromodulator blending, the
// weeks_on_fire / the_jokesters adapters, and the controller against a stub
// renderer.

import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
    PERSONALITY_FORMAT,
    PERSONALITY_LIMITS,
    PERSONALITY_VERSION,
    normalizePersonality,
} from '../src/personality/schema.js';
import {
    decodePersonalityVolume,
    encodePersonalityVolume,
    expandPersonalityField,
    personalityPartnerFrames,
    personalitySustainTargets,
    resolveNeuromodulatorProfile,
    resolveRegionWeights,
    zoneCentroids,
} from '../src/personality/expand.js';
import {
    dimensionsFromText,
    fromJokestersProfile,
    fromWeeksOnFireCharacter,
    parsePersonalityJson,
    recordsFromAnyJson,
} from '../src/personality/adapters.js';
import { BUILTIN_PERSONALITIES, BUILTIN_PERSONALITY_SOURCES } from '../src/personality/library.js';
import { PersonalityController } from '../src/personality/controller.js';
import { DEFAULT_PROFILES, neuromodulatorProfileToParams } from '../src/neuromodulators.js';
import { makeProceduralAtlas } from '../src/anatomy/procedural-atlas.js';
import { SUPPORTED_VOXEL_DIMS, voxelCountFor } from '../src/voxel-dim.js';
import { ZONE_FRONTAL, ZONE_OCCIPITAL } from '../src/physics/tensor-field.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
let passed = 0;
/** @param {string} name @param {() => void} fn */
function test(name, fn) {
    fn();
    passed++;
    console.log(`  ✓ ${name}`);
}

const minimal = (extra = {}) => ({
    format: PERSONALITY_FORMAT,
    version: PERSONALITY_VERSION,
    id: 'test.minimal',
    name: 'Minimal',
    source: { project: 'neuro_weaver', kind: 'hand_authored' },
    ...extra,
});

console.log('Personality records');

// --- Schema -----------------------------------------------------------------

test('a minimal record normalises with every default filled in', () => {
    const r = normalizePersonality(minimal());
    assert.equal(r.seed.baseline, 0.3);
    assert.equal(r.seed.rhythm.hz, 0.5);
    assert.deepEqual(r.traits, []);
    assert.equal(r.volume, null);
    assert.equal(r.display.color, '#88ccff');
    assert.ok(Number.isInteger(r.seed.rng), 'rng defaults to a hash of the id');
    assert.equal(normalizePersonality(minimal()).seed.rng, r.seed.rng, 'and is stable');
    assert.ok(Object.isFrozen(r));
});

test('validation rejects malformed records with a [Personality] message', () => {
    const bad = [
        [{ ...minimal(), surprise: 1 }, /unknown top-level key/],
        [minimal({ format: 'other' }), /format must be/],
        [minimal({ version: 2 }), /unsupported version/],
        [minimal({ id: 'Has Spaces' }), /id must be/],
        [minimal({ name: '   ' }), /name must not be empty/],
        [minimal({ source: { project: 'x', kind: 'robot' } }), /source.kind/],
        [minimal({ regions: { frontal: 1.5 } }), /regions.frontal must be in \[0, 1\]/],
        [minimal({ regions: { cerebellum: 0.5 } }), /not one of/],
        [minimal({ neuromodulators: { dopamine: Number.NaN } }), /finite number/],
        [minimal({ seed: { hotspots: [{ center: [0, 0, 9] }] } }), /center\[2\]/],
        [minimal({ seed: { hotspots: Array(PERSONALITY_LIMITS.hotspotCount + 1).fill({ center: [0, 0, 0] }) } }), /more than/],
        [minimal({ seed: { rhythm: { hz: 100 } } }), /rhythm.hz/],
        [minimal({ volume: { dim: 33, encoding: 'u8-base64', data: '' } }), /volume.dim/],
        [minimal({ volume: { dim: 32, encoding: 'u8-base64', data: 'AAAA' } }), /decodes to 3 bytes/],
        [minimal({ display: { color: 'red' } }), /display.color/],
        [minimal({ traits: ['x'.repeat(PERSONALITY_LIMITS.traitLength + 1)] }), /longer than/],
    ];
    for (const [input, pattern] of bad) {
        assert.throws(() => normalizePersonality(input), (err) => err.message.startsWith('[Personality]') && pattern.test(err.message), String(pattern));
    }
});

// --- Library ----------------------------------------------------------------

test('every presets/*.json is listed in library.js and validates', () => {
    const files = readdirSync(join(root, 'src', 'personality', 'presets')).filter((f) => f.endsWith('.json'));
    assert.equal(BUILTIN_PERSONALITY_SOURCES.length, files.length, 'a preset file is missing from library.js');
    assert.equal(BUILTIN_PERSONALITIES.length, files.length);
    const ids = new Set(BUILTIN_PERSONALITIES.map((r) => r.id));
    assert.equal(ids.size, files.length, 'preset ids are unique');
    assert.ok(BUILTIN_PERSONALITIES.some((r) => r.source.project === 'weeks_on_fire'));
    assert.ok(BUILTIN_PERSONALITIES.some((r) => r.source.kind === 'user_impersonation'));
});

// --- Expansion --------------------------------------------------------------

test('expansion is deterministic, in [0, 1], and sized for every supported dim', () => {
    const record = BUILTIN_PERSONALITIES[0];
    for (const dim of SUPPORTED_VOXEL_DIMS) {
        const a = expandPersonalityField(record, { dim });
        const b = expandPersonalityField(record, { dim, atlas: makeProceduralAtlas(dim) });
        assert.equal(a.length, voxelCountFor(dim));
        assert.deepEqual(a, b, 'the default atlas is the procedural one');
        for (const v of a) assert.ok(v >= 0 && v <= 1);
    }
});

test('region weights shape the field through the atlas zones', () => {
    const dim = 32;
    const atlas = makeProceduralAtlas(dim);
    const r = normalizePersonality(minimal({ regions: { frontal: 1, occipital: 0.1 }, seed: { noise: 0 } }));
    const field = expandPersonalityField(r, { dim, atlas });
    const mean = (zone) => {
        let s = 0, n = 0;
        for (let i = 0; i < field.length; i++) if (atlas.regions[atlas.labels[i]].zone === zone) { s += field[i]; n++; }
        return s / n;
    };
    assert.ok(Math.abs(mean(ZONE_FRONTAL) - 0.3) < 1e-6, 'frontal = weight 1 × baseline 0.3');
    assert.ok(Math.abs(mean(ZONE_OCCIPITAL) - 0.03) < 1e-6, 'occipital = weight 0.1 × baseline 0.3');
});

test('hotspots add a Gaussian at their world position', () => {
    const dim = 32;
    const r = normalizePersonality(minimal({ regions: { deep: 0, frontal: 0, occipital: 0, temporal: 0, parietal: 0 },
        seed: { noise: 0, hotspots: [{ center: [0, 0, 0], radius: 0.3, intensity: 1 }] } }));
    const field = expandPersonalityField(r, { dim });
    const mid = dim / 2;
    const centre = field[mid * dim * dim + mid * dim + mid];
    const corner = field[0];
    assert.ok(centre > 0.8, `centre ${centre}`);
    assert.ok(corner < 1e-6, `corner ${corner}`);
});

test('dimensions drive region weights when regions are absent', () => {
    const planner = normalizePersonality(minimal({ dimensions: { conscientiousness: 1, openness: 0 } }));
    const dreamer = normalizePersonality(minimal({ dimensions: { conscientiousness: 0, openness: 1 } }));
    assert.ok(resolveRegionWeights(planner)[ZONE_FRONTAL] > resolveRegionWeights(dreamer)[ZONE_FRONTAL]);
    assert.ok(resolveRegionWeights(dreamer)[ZONE_OCCIPITAL] > resolveRegionWeights(planner)[ZONE_OCCIPITAL]);
    const pinned = normalizePersonality(minimal({ dimensions: { conscientiousness: 1 }, regions: { frontal: 0.05 } }));
    assert.equal(resolveRegionWeights(pinned)[ZONE_FRONTAL], 0.05, 'explicit regions win');
});

test('stored volumes round-trip (u8 within 1/255, f32 exact) and resample', () => {
    const dim = 32;
    const field = expandPersonalityField(BUILTIN_PERSONALITIES[1], { dim });
    const u8 = encodePersonalityVolume(field, dim);
    const f32 = encodePersonalityVolume(field, dim, 'f32-base64');
    const du8 = decodePersonalityVolume(u8);
    const df32 = decodePersonalityVolume(f32);
    for (let i = 0; i < field.length; i++) {
        assert.ok(Math.abs(du8[i] - field[i]) <= 0.5 / 255 + 1e-7);
        assert.equal(df32[i], field[i]);
    }
    const rec = normalizePersonality(minimal({ volume: u8 }));
    const at48 = expandPersonalityField(rec, { dim: 48 });
    assert.equal(at48.length, voxelCountFor(48));
    assert.throws(() => encodePersonalityVolume(field, 48), /expected/);
});

test('partner frames loop the field at the record rhythm', () => {
    const r = BUILTIN_PERSONALITIES[0];
    const field = expandPersonalityField(r, { dim: 32 });
    const { frames, framesPerSecond } = personalityPartnerFrames(r, { dim: 32, field, frames: 12 });
    assert.equal(frames.length, 12);
    assert.equal(framesPerSecond, Math.min(30, r.seed.rhythm.hz * 12));
    assert.notDeepEqual(frames[0], frames[6], 'the frames breathe');
    for (const f of frames) for (let i = 0; i < f.length; i += 97) assert.ok(f[i] <= field[i] + 1e-6);
});

test('sustain targets: lobe centroids from the atlas plus hotspots', () => {
    const atlas = makeProceduralAtlas(32);
    const cents = zoneCentroids(atlas);
    assert.ok(cents[ZONE_FRONTAL].center[2] > 0.5, 'frontal centroid is forward (+z)');
    assert.ok(cents[ZONE_OCCIPITAL].center[2] < -0.5, 'occipital centroid is back (−z)');
    const r = BUILTIN_PERSONALITIES[0];
    const targets = personalitySustainTargets(r, { dim: 32, atlas });
    assert.ok(targets.length >= r.seed.hotspots.length);
    for (let i = 1; i < targets.length; i++) assert.ok(targets[i - 1].weight >= targets[i].weight);
});

// --- Neuromodulators ----------------------------------------------------------

test('neuromodulator blend: none → baseline, one at 1 → that profile, explicit profile wins', () => {
    const base = resolveNeuromodulatorProfile(normalizePersonality(minimal()));
    assert.equal(base.decayRate, DEFAULT_PROFILES.baseline.decayRate);
    assert.equal(base.diffusionRate, DEFAULT_PROFILES.baseline.diffusionRate);
    const dop = resolveNeuromodulatorProfile(normalizePersonality(minimal({ neuromodulators: { dopamine: 1 } })));
    assert.equal(dop.decayRate, DEFAULT_PROFILES.dopamine.decayRate);
    assert.deepEqual(dop.retentionBias, DEFAULT_PROFILES.dopamine.retentionBias);
    const half = resolveNeuromodulatorProfile(normalizePersonality(minimal({ neuromodulators: { gaba: 0.5 } })));
    assert.ok(Math.abs(half.decayRate - (DEFAULT_PROFILES.gaba.decayRate + DEFAULT_PROFILES.baseline.decayRate) / 2) < 1e-3);
    const explicit = { diffusionRate: 0.2, decayRate: 0.9, pulseSaturation: 1, trailLength: 1, retentionBias: { frontal: 0, occipital: 0, temporal: 0, parietal: 0 } };
    const ex = resolveNeuromodulatorProfile(normalizePersonality(minimal({ neuromodulators: { dopamine: 1 }, profile: explicit })));
    assert.equal(ex.decayRate, 0.9);
    const params = neuromodulatorProfileToParams(ex);
    assert.deepEqual(Object.keys(params).sort(), ['decayRate', 'diffusionRate', 'pulseSaturation', 'retentionBiasW', 'retentionBiasX', 'retentionBiasY', 'retentionBiasZ', 'trailLength']);
});

// --- Adapters -----------------------------------------------------------------

const character = {
    id: 'riley-smith',
    name: 'Riley Smith',
    role: 'The stranger on the center line — unemployed technician with good data',
    traits: ['Never wrong about a fact', 'Never smug', 'Answers the question asked, then the number'],
    tags: ['lawn'],
    bio: 'ignored',
    imagePath: 'characters/x.webp',
};

test('weeks_on_fire characters.json entries become records', () => {
    const r = fromWeeksOnFireCharacter(character);
    assert.equal(r.id, 'wof.riley-smith');
    assert.equal(r.source.project, 'weeks_on_fire');
    assert.equal(r.source.ref, 'content/characters.json#riley-smith');
    assert.ok(r.dimensions.conscientiousness > 0.5, 'fact/data/technician → conscientious');
    const pinned = fromWeeksOnFireCharacter({ ...character, personality: { regions: { frontal: 0.9 }, display: { color: '#123456' } } });
    assert.equal(pinned.regions.frontal, 0.9);
    assert.equal(pinned.display.color, '#123456');
    const { records, errors } = recordsFromAnyJson([character, { ...character, id: 'other' }, { nonsense: true }]);
    assert.equal(records.length, 2);
    assert.equal(errors.length, 1);
    assert.match(errors[0], /^entry 2:/);
});

test('the_jokesters profiles become user-impersonation records', () => {
    const r = fromJokestersProfile({ name: 'Pat', traits: ['Calm under pressure', 'Loud laugh'], unrelated: { x: 1 } },
        { profileName: 'pat', capturedAt: '2026-12-01T00:00:00Z' });
    assert.equal(r.id, 'jk.user.pat');
    assert.equal(r.source.kind, 'user_impersonation');
    assert.equal(r.source.capturedAt, '2026-12-01T00:00:00Z');
    assert.ok(r.dimensions.neuroticism < 0.5);
    const viaAny = recordsFromAnyJson({ kind: 'jokesters-profile', profileName: 'pat', name: 'Pat' });
    assert.equal(viaAny.records[0].id, 'jk.user.pat');
});

test('parsePersonalityJson reports bad JSON and accepts bundles', () => {
    assert.match(parsePersonalityJson('{').errors[0], /not valid JSON/);
    const bundle = JSON.stringify({ personalities: [minimal(), minimal({ id: 'test.two' })] });
    assert.equal(parsePersonalityJson(bundle).records.length, 2);
    const same = parsePersonalityJson(JSON.stringify(BUILTIN_PERSONALITIES[0]));
    assert.deepEqual(same.records[0], BUILTIN_PERSONALITIES[0], 'a normalised record re-reads as itself');
});

test('the trait lexicon is deterministic and clamped', () => {
    const a = dimensionsFromText(['Pure hype', 'chaos chaos chaos']);
    assert.deepEqual(a, dimensionsFromText(['Pure hype', 'chaos chaos chaos']));
    for (const v of Object.values(a)) assert.ok(v >= 0.05 && v <= 0.95);
    assert.ok(a.extraversion > 0.5);
});

// --- Controller ---------------------------------------------------------------

function stubRenderer(dim = 32) {
    const calls = { setVoxelData: [], setParams: [], injectStimulus: [], setPartnerTensorData: [] };
    const r = {
        voxelDim: dim,
        get voxelCount() { return voxelCountFor(this.voxelDim); },
        params: { style: 0 },
        tensorPlaybackMode: true,
        wasmMode: false,
        getRegionAtlas() { return makeProceduralAtlas(this.voxelDim); },
        setVoxelData(d) { calls.setVoxelData.push(d); },
        setParams(p) { calls.setParams.push(p); },
        injectStimulus(...a) { calls.injectStimulus.push(a); },
        setPartnerTensorData(d) { calls.setPartnerTensorData.push(d); return true; },
    };
    return { r, calls };
}

function stubSynaptiX() {
    return {
        frameSequence: [], avatarFrameSequence: [new Float32Array(1)], lastSourceInfo: '', rate: 0,
        loadFrameSequence(f) { this.frameSequence = f; },
        scrubToFrame() {},
        playFrames(rate) { this.rate = rate; },
        pauseFrames() { this.rate = 0; },
    };
}

test('controller: human load seeds the field, applies the profile, and sustains', () => {
    const { r, calls } = stubRenderer();
    const sx = stubSynaptiX();
    const c = new PersonalityController(r, sx);
    const record = BUILTIN_PERSONALITIES[0];
    c.loadHuman(record);
    assert.equal(calls.setVoxelData[0].length, voxelCountFor(32));
    assert.equal(r.tensorPlaybackMode, false, 'hands the field back to the stepper');
    assert.equal(sx.avatarFrameSequence.length, 0, 'drops a paired phantom that would overwrite it');
    assert.equal(calls.setParams[0].decayRate, resolveNeuromodulatorProfile(record).decayRate);

    c.update(10_000);
    assert.equal(calls.injectStimulus.length, 1);
    c.update(10_001);
    assert.equal(calls.injectStimulus.length, 1, 'rate-limited');
    c.update(20_000);
    assert.equal(calls.injectStimulus.length, 2);
    c.sustainEnabled = false;
    c.update(30_000);
    assert.equal(calls.injectStimulus.length, 2);
});

test('controller: partner load plays frames and follows a resolution change', () => {
    const { r, calls } = stubRenderer();
    const sx = stubSynaptiX();
    const c = new PersonalityController(r, sx);
    assert.equal(c.loadPartner(BUILTIN_PERSONALITIES[1]), true);
    assert.equal(sx.frameSequence[0].length, voxelCountFor(32));
    assert.ok(sx.rate > 0);
    r.voxelDim = 48;
    c.update(0);
    assert.equal(sx.frameSequence[0].length, voxelCountFor(48));
    c.clearPartner();
    assert.equal(sx.frameSequence.length, 0);
    assert.equal(calls.setPartnerTensorData.at(-1).length, voxelCountFor(48));
    assert.equal(new PersonalityController(r, null).loadPartner(BUILTIN_PERSONALITIES[1]), false);
});

console.log(`\n${passed} personality tests passed`);
