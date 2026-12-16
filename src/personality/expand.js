// @ts-check
// [Personality] Expands a normalised personality record (schema.js) into the
// things the engine already consumes: a `voxelDim`³ Float32Array for
// `setVoxelData()` / `setPartnerTensorData()`, a neuromodulator profile for
// `setParams()`, sustain targets for `injectStimulus()`, and a looping frame
// sequence for SynaptiX's partner playback. Pure — no DOM, no renderer.
//
// Nothing here adds a field effect (CLAUDE.md §3a): a record only chooses the
// *initial state* of the field and the existing §3.4 neuromodulator params.
// Which voxel belongs to which lobe comes from the region atlas in effect
// (CLAUDE.md §3f), never from thresholds written here.

import { DEFAULT_PROFILES } from '../neuromodulators.js';
import { regionAtlasAt } from '../anatomy/atlas-state.js';
import { hashVoxel, voxelToWorld } from '../physics/tensor-field.js';
import { resampleField, voxelCountFor } from '../voxel-dim.js';
import { PERSONALITY_MODULATORS, PERSONALITY_REGIONS } from './schema.js';

/** @typedef {import('./schema.js').PersonalityRecord} PersonalityRecord */
/** @typedef {import('./schema.js').NeuromodulatorProfile} NeuromodulatorProfile */
/** @typedef {Readonly<import('../anatomy/region-atlas.js').RegionAtlas>} RegionAtlas */

/** Smooth-noise lattice cells per axis, independent of dim so 32³ and 64³ look alike. */
const NOISE_CELLS = 8;

/** @param {number} v */
const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);

/**
 * @param {Partial<Record<string, number>>|null} dims
 * @param {string} key
 */
const dimOf = (dims, key) => dims?.[key] ?? 0.5;

/**
 * Region weights by §3.1 zone index (0 deep, 1 frontal, 2 occipital,
 * 3 temporal, 4 parietal). Explicit `regions` win per key; missing keys come
 * from `dimensions` when the record has them, else 0.5.
 *
 * The dimension → region mapping is an illustrative heuristic for
 * storytelling, not a neuroscientific claim (docs/personality.md).
 *
 * @param {Readonly<PersonalityRecord>} record
 * @returns {number[]}
 */
export function resolveRegionWeights(record) {
    const d = record.dimensions;
    /** @type {Record<string, number>} */
    const derived = d ? {
        deep: 0.25 + 0.45 * dimOf(d, 'neuroticism'),
        frontal: 0.2 + 0.65 * dimOf(d, 'conscientiousness'),
        occipital: 0.2 + 0.65 * dimOf(d, 'openness'),
        temporal: 0.15 + 0.45 * dimOf(d, 'extraversion') + 0.3 * dimOf(d, 'agreeableness'),
        parietal: 0.2 + 0.35 * dimOf(d, 'openness') + 0.35 * dimOf(d, 'neuroticism'),
    } : {};
    return PERSONALITY_REGIONS.map((key) => clamp01(record.regions?.[key] ?? derived[key] ?? 0.5));
}

/**
 * Neuromodulator blend weights (0..1 each). Explicit `neuromodulators` win
 * per key; otherwise derived from `dimensions`; otherwise all zero (baseline).
 *
 * @param {Readonly<PersonalityRecord>} record
 * @returns {Record<string, number>}
 */
export function resolveModulatorWeights(record) {
    const d = record.dimensions;
    /** @type {Record<string, number>} */
    const derived = d ? {
        dopamine: 0.8 * dimOf(d, 'extraversion') + 0.2 * dimOf(d, 'openness'),
        serotonin: 0.6 * dimOf(d, 'agreeableness') + 0.4 * (1 - dimOf(d, 'neuroticism')),
        acetylcholine: 0.7 * dimOf(d, 'conscientiousness') + 0.3 * dimOf(d, 'openness'),
        gaba: 0.7 * (1 - dimOf(d, 'neuroticism')) + 0.3 * (1 - dimOf(d, 'extraversion')),
    } : {};
    return Object.fromEntries(PERSONALITY_MODULATORS.map((key) => [key, clamp01(record.neuromodulators?.[key] ?? derived[key] ?? 0)]));
}

/**
 * The §3.4 neuromodulator profile a record puts the field under: its explicit
 * `profile` if it has one, else a weighted blend of DEFAULT_PROFILES. Weights
 * summing to ≤ 1 leave the remainder on the baseline profile; above 1 they
 * are normalised, so four modulators at 1.0 is an even four-way mix.
 *
 * @param {Readonly<PersonalityRecord>} record
 * @returns {NeuromodulatorProfile}
 */
export function resolveNeuromodulatorProfile(record) {
    if (record.profile) {
        return { ...record.profile, retentionBias: { ...record.profile.retentionBias }, name: record.name, color: record.display.color };
    }
    const weights = resolveModulatorWeights(record);
    const total = Object.values(weights).reduce((a, b) => a + b, 0);
    const scale = total > 1 ? 1 / total : 1;
    /** @type {Array<[NeuromodulatorProfile, number]>} */
    const parts = PERSONALITY_MODULATORS
        .map((key) => /** @type {[NeuromodulatorProfile, number]} */ ([DEFAULT_PROFILES[key], weights[key] * scale]))
        .filter(([, w]) => w > 0);
    parts.push([DEFAULT_PROFILES.baseline, Math.max(0, 1 - total * scale)]);

    /** @param {(p: NeuromodulatorProfile) => number} pick */
    const mix = (pick) => parts.reduce((acc, [p, w]) => acc + pick(p) * w, 0);
    const round = (/** @type {number} */ v) => Math.round(v * 1000) / 1000;
    return {
        name: record.name,
        color: record.display.color,
        diffusionRate: round(mix((p) => p.diffusionRate)),
        decayRate: round(mix((p) => p.decayRate)),
        pulseSaturation: round(mix((p) => p.pulseSaturation)),
        trailLength: round(mix((p) => p.trailLength)),
        retentionBias: {
            frontal: round(mix((p) => p.retentionBias.frontal)),
            occipital: round(mix((p) => p.retentionBias.occipital)),
            temporal: round(mix((p) => p.retentionBias.temporal)),
            parietal: round(mix((p) => p.retentionBias.parietal)),
        },
    };
}

/**
 * Trilinear value noise in [-1, 1] on a NOISE_CELLS lattice.
 * @param {number} u - lattice coordinate
 * @param {number} v
 * @param {number} w
 * @param {number} salt
 */
function smoothNoise(u, v, w, salt) {
    const x0 = Math.floor(u), y0 = Math.floor(v), z0 = Math.floor(w);
    const s = (/** @type {number} */ t) => t * t * (3 - 2 * t);
    const tx = s(u - x0), ty = s(v - y0), tz = s(w - z0);
    const h = (/** @type {number} */ x, /** @type {number} */ y, /** @type {number} */ z) => hashVoxel(x, y, z, salt);
    const lerp = (/** @type {number} */ a, /** @type {number} */ b, /** @type {number} */ t) => a + (b - a) * t;
    const c00 = lerp(h(x0, y0, z0), h(x0 + 1, y0, z0), tx);
    const c10 = lerp(h(x0, y0 + 1, z0), h(x0 + 1, y0 + 1, z0), tx);
    const c01 = lerp(h(x0, y0, z0 + 1), h(x0 + 1, y0, z0 + 1), tx);
    const c11 = lerp(h(x0, y0 + 1, z0 + 1), h(x0 + 1, y0 + 1, z0 + 1), tx);
    return lerp(lerp(c00, c10, ty), lerp(c01, c11, ty), tz) * 2 - 1;
}

/**
 * The atlas at `dim`, or the procedural default when none is given.
 * @param {RegionAtlas|null|undefined} atlas
 * @param {number} dim
 * @returns {RegionAtlas}
 */
function atlasAt(atlas, dim) {
    return atlas && atlas.dim === dim ? atlas : regionAtlasAt(atlas ?? null, dim);
}

/**
 * Per-voxel §3.1 zone (0..4) from the atlas: label → region row → zone.
 * @param {RegionAtlas} atlas
 * @returns {Uint8Array}
 */
function zoneVolume(atlas) {
    const zones = new Uint8Array(atlas.labels.length);
    for (let i = 0; i < zones.length; i++) zones[i] = atlas.regions[atlas.labels[i]]?.zone ?? 0;
    return zones;
}

/**
 * Decode a record's stored volume to a Float32Array at its own dim.
 * @param {import('./schema.js').PersonalityVolume} volume
 * @returns {Float32Array}
 */
export function decodePersonalityVolume(volume) {
    const binary = globalThis.atob(volume.data.replace(/\s+/g, ''));
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    if (volume.encoding === 'u8-base64') {
        const out = new Float32Array(bytes.length);
        for (let i = 0; i < bytes.length; i++) out[i] = bytes[i] / 255;
        return out;
    }
    // f32-base64 is little-endian; copy so the view is aligned.
    const view = new DataView(bytes.buffer);
    const out = new Float32Array(bytes.length / 4);
    for (let i = 0; i < out.length; i++) out[i] = clamp01(view.getFloat32(i * 4, true));
    return out;
}

/**
 * Encode a field as a record `volume` (for "capture current field").
 * `u8-base64` quantises to 1/255 — 32 KiB of data at 32³ before base64.
 *
 * @param {Float32Array} field
 * @param {number} dim
 * @param {'u8-base64'|'f32-base64'} [encoding]
 * @returns {import('./schema.js').PersonalityVolume}
 */
export function encodePersonalityVolume(field, dim, encoding = 'u8-base64') {
    if (field.length !== voxelCountFor(dim)) {
        throw new Error(`[Personality] encodePersonalityVolume: expected ${voxelCountFor(dim)} values, got ${field.length}`);
    }
    let bytes;
    if (encoding === 'u8-base64') {
        bytes = new Uint8Array(field.length);
        for (let i = 0; i < field.length; i++) bytes[i] = Math.round(clamp01(field[i]) * 255);
    } else {
        const view = new DataView(new ArrayBuffer(field.length * 4));
        for (let i = 0; i < field.length; i++) view.setFloat32(i * 4, field[i], true);
        bytes = new Uint8Array(view.buffer);
    }
    let binary = '';
    const CHUNK = 0x8000;
    for (let i = 0; i < bytes.length; i += CHUNK) {
        binary += String.fromCharCode.apply(null, Array.from(bytes.subarray(i, i + CHUNK)));
    }
    return { dim, encoding, data: globalThis.btoa(binary) };
}

/**
 * The record's resting field at `dim`, values in [0, 1].
 *
 * With a stored `volume`, that volume (resampled to `dim`). Otherwise:
 * `weight[zone] · (baseline + noise · n(x))` plus each hotspot's Gaussian,
 * where `zone` is the atlas's lobe for the voxel and `n` is smooth value
 * noise seeded by `seed.rng` — so the same record looks the same everywhere.
 *
 * @param {Readonly<PersonalityRecord>} record
 * @param {{dim: number, atlas?: RegionAtlas|null}} options
 * @returns {Float32Array}
 */
export function expandPersonalityField(record, { dim, atlas = null }) {
    if (record.volume) {
        const decoded = decodePersonalityVolume(record.volume);
        return new Float32Array(resampleField(decoded, record.volume.dim, dim));
    }

    const zones = zoneVolume(atlasAt(atlas, dim));
    const weights = resolveRegionWeights(record);
    const { baseline, noise, hotspots, rng } = record.seed;
    const world = Array.from({ length: dim }, (_, i) => voxelToWorld(i, dim));
    const lattice = NOISE_CELLS / dim;
    const hs = hotspots.map((h) => ({ c: h.center, k: 1 / (2 * h.radius * h.radius), a: h.intensity }));

    const out = new Float32Array(voxelCountFor(dim));
    let i = 0;
    for (let z = 0; z < dim; z++) {
        for (let y = 0; y < dim; y++) {
            for (let x = 0; x < dim; x++, i++) {
                const n = noise > 0 ? smoothNoise(x * lattice, y * lattice, z * lattice, rng) : 0;
                let v = weights[zones[i]] * (baseline + noise * n);
                for (const h of hs) {
                    const dx = world[x] - h.c[0], dy = world[y] - h.c[1], dz = world[z] - h.c[2];
                    v += h.a * Math.exp(-(dx * dx + dy * dy + dz * dz) * h.k);
                }
                out[i] = clamp01(v);
            }
        }
    }
    return out;
}

/**
 * World-space centroid and voxel count of each §3.1 zone in the atlas.
 * @param {RegionAtlas} atlas
 * @returns {Array<{zone: number, center: [number, number, number], count: number}>}
 */
export function zoneCentroids(atlas) {
    const dim = atlas.dim;
    const zones = zoneVolume(atlas);
    const world = Array.from({ length: dim }, (_, i) => voxelToWorld(i, dim));
    const sums = PERSONALITY_REGIONS.map(() => [0, 0, 0, 0]);
    let i = 0;
    for (let z = 0; z < dim; z++) {
        for (let y = 0; y < dim; y++) {
            for (let x = 0; x < dim; x++, i++) {
                const s = sums[zones[i]];
                s[0] += world[x]; s[1] += world[y]; s[2] += world[z]; s[3]++;
            }
        }
    }
    return sums.map(([sx, sy, sz, count], zone) => ({
        zone,
        center: /** @type {[number, number, number]} */ (count ? [sx / count, sy / count, sz / count] : [0, 0, 0]),
        count,
    }));
}

/**
 * Where the sustain driver keeps re-exciting the field so a loaded
 * personality does not simply decay back to the default: each weighted
 * lobe's centroid, plus every hotspot. Sorted strongest first.
 *
 * @param {Readonly<PersonalityRecord>} record
 * @param {{dim: number, atlas?: RegionAtlas|null}} options
 * @returns {Array<{center: [number, number, number], weight: number, radius: number}>}
 */
export function personalitySustainTargets(record, { dim, atlas = null }) {
    const weights = resolveRegionWeights(record);
    const lobes = zoneCentroids(atlasAt(atlas, dim))
        .filter((c) => c.count > 0 && weights[c.zone] >= 0.15)
        .map((c) => ({ center: c.center, weight: weights[c.zone], radius: 0.4 }));
    const spots = record.seed.hotspots.map((h) => ({ center: h.center, weight: h.intensity, radius: h.radius }));
    return [...lobes, ...spots].sort((a, b) => b.weight - a.weight);
}

/**
 * A looping resting-state sequence for SynaptiX partner playback: the field
 * breathing at `seed.rhythm`, each lobe at its own seeded phase so the lobes
 * drift in and out of step. Play it at `framesPerSecond`.
 *
 * @param {Readonly<PersonalityRecord>} record
 * @param {{dim: number, atlas?: RegionAtlas|null, frames?: number, field?: Float32Array}} options
 * @returns {{frames: Float32Array[], framesPerSecond: number}}
 */
export function personalityPartnerFrames(record, { dim, atlas = null, frames = 24, field }) {
    const base = field ?? expandPersonalityField(record, { dim, atlas });
    const zones = zoneVolume(atlasAt(atlas, dim));
    const { hz, depth } = record.seed.rhythm;
    const phases = PERSONALITY_REGIONS.map((_, zone) => hashVoxel(zone, 0, 0, record.seed.rng) * Math.PI * 2);
    /** @type {Float32Array[]} */
    const out = [];
    for (let f = 0; f < frames; f++) {
        const t = (f / frames) * Math.PI * 2;
        const gain = phases.map((p) => 1 - depth * 0.5 + depth * 0.5 * Math.sin(t + p));
        const frame = new Float32Array(base.length);
        for (let i = 0; i < base.length; i++) frame[i] = clamp01(base[i] * gain[zones[i]]);
        out.push(frame);
    }
    // One full cycle per 1/hz seconds; SynaptiX frame playback tops out well below 60.
    return { frames: out, framesPerSecond: Math.min(30, Math.max(1, hz * frames)) };
}
