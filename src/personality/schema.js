// @ts-check
// [Personality] Neuro-Weaver personality records: schema, validation and
// normalisation. docs/personality.md is the human-readable spec; this file is
// the executable one. Pure — no DOM, no renderer — so the_jokesters,
// weeks_on_fire and tests/test_personality.js can all import it.
//
// A record arrives from outside the engine (a file, another app, a URL), so
// validation is strict: unknown top-level keys are rejected, every number is
// range-checked, and text is length-limited. Nothing here ever reaches
// innerHTML — the panel writes names and traits with textContent.

import { SUPPORTED_VOXEL_DIMS } from '../voxel-dim.js';

export const PERSONALITY_FORMAT = 'neuroweaver.personality';
export const PERSONALITY_VERSION = 1;

/** Field regions a record can weight, in §3.1 zone order (zone 0 = deep / no lobe). */
export const PERSONALITY_REGIONS = Object.freeze(['deep', 'frontal', 'occipital', 'temporal', 'parietal']);

/** Neuromodulators a record can blend; each key is a DEFAULT_PROFILES entry (src/neuromodulators.js). */
export const PERSONALITY_MODULATORS = Object.freeze(['dopamine', 'serotonin', 'acetylcholine', 'gaba']);

/** Optional trait dimensions (0..1). Illustrative inputs to the default region/modulator mix only. */
export const PERSONALITY_DIMENSIONS = Object.freeze(['openness', 'conscientiousness', 'extraversion', 'agreeableness', 'neuroticism']);

export const PERSONALITY_SOURCE_KINDS = Object.freeze(['character', 'user_impersonation', 'hand_authored', 'captured']);

export const VOLUME_ENCODINGS = Object.freeze(['u8-base64', 'f32-base64']);

const TOP_LEVEL_KEYS = new Set([
    'format', 'version', 'id', 'name', 'description', 'source', 'traits', 'tags',
    'dimensions', 'regions', 'neuromodulators', 'profile', 'seed', 'volume', 'display',
]);

const ID_PATTERN = /^[a-z0-9][a-z0-9._:-]{0,95}$/;
const COLOR_PATTERN = /^#[0-9a-fA-F]{6}$/;

/** Limits every validator below enforces. Exported so docs and tests quote the same numbers. */
export const PERSONALITY_LIMITS = Object.freeze({
    nameLength: 80,
    descriptionLength: 2000,
    traitCount: 32,
    traitLength: 160,
    tagCount: 32,
    tagLength: 48,
    hotspotCount: 16,
    rhythmHz: [0.05, 8],
    hotspotRadius: [0.05, 1.2],
    worldExtent: 1.6, // injectStimulus clamps to ±1.6 (src/brain-renderer/stimulus.js)
    profile: {
        diffusionRate: [0, 0.5],
        decayRate: [0.8, 1.0],
        pulseSaturation: [0, 3],
        trailLength: [0, 5],
        retentionBias: [-1, 2],
    },
});

/**
 * @typedef {Object} PersonalitySource
 * @property {string} project - e.g. 'weeks_on_fire', 'the_jokesters', 'neuro_weaver'.
 * @property {'character'|'user_impersonation'|'hand_authored'|'captured'} kind
 * @property {string} [ref] - Pointer back into the source project, e.g. 'content/characters.json#lillith'.
 * @property {string} [capturedAt] - ISO-8601 timestamp for captured / impersonation records.
 *
 * @typedef {Object} PersonalityHotspot
 * @property {[number, number, number]} center - World-space position (the injectStimulus frame), each axis in ±1.6.
 * @property {number} radius - Gaussian radius in world units.
 * @property {number} intensity - Peak added activation, 0..1.
 *
 * @typedef {Object} PersonalitySeed
 * @property {number} rng - uint32 noise seed.
 * @property {number} baseline - Resting activation scaled by each region weight, 0..1.
 * @property {number} noise - Smooth-noise amplitude, 0..1.
 * @property {PersonalityHotspot[]} hotspots
 * @property {{hz: number, depth: number}} rhythm - Resting oscillation used by the partner frames and the sustain driver.
 * @property {number} sustain - How hard the sustain driver keeps re-exciting the record's regions, 0..1 (0 = seed once, let it decay).
 *
 * @typedef {Object} PersonalityVolume
 * @property {number} dim - A SUPPORTED_VOXEL_DIMS member.
 * @property {'u8-base64'|'f32-base64'} encoding
 * @property {string} data - Base64 of dim³ values, `z·dim² + y·dim + x` order.
 *
 * @typedef {Object} NeuromodulatorProfile
 * @property {string} [name]
 * @property {string} [color]
 * @property {number} diffusionRate
 * @property {number} decayRate
 * @property {number} pulseSaturation
 * @property {number} trailLength
 * @property {{frontal: number, occipital: number, temporal: number, parietal: number}} retentionBias
 *
 * @typedef {Object} PersonalityRecord
 * @property {string} format
 * @property {number} version
 * @property {string} id
 * @property {string} name
 * @property {string} description
 * @property {PersonalitySource} source
 * @property {string[]} traits
 * @property {string[]} tags
 * @property {Partial<Record<string, number>>|null} dimensions
 * @property {Partial<Record<string, number>>|null} regions
 * @property {Partial<Record<string, number>>|null} neuromodulators
 * @property {NeuromodulatorProfile|null} profile
 * @property {PersonalitySeed} seed
 * @property {PersonalityVolume|null} volume
 * @property {{color: string}} display
 */

/** @param {string} msg */
function fail(msg) {
    throw new Error(`[Personality] ${msg}`);
}

/** @param {unknown} v @returns {v is Record<string, unknown>} */
function isPlainObject(v) {
    return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/**
 * @param {unknown} v
 * @param {string} path
 * @param {number} lo
 * @param {number} hi
 * @returns {number}
 */
function num(v, path, lo, hi) {
    if (typeof v !== 'number' || !Number.isFinite(v)) fail(`${path} must be a finite number`);
    const n = /** @type {number} */ (v);
    if (n < lo || n > hi) fail(`${path} must be in [${lo}, ${hi}], got ${n}`);
    return n;
}

/**
 * @param {unknown} v
 * @param {string} path
 * @param {ReadonlyArray<number>} range - [lo, hi]
 */
function inRange(v, path, range) {
    return num(v, path, range[0], range[1]);
}

/**
 * @param {unknown} v
 * @param {string} path
 * @param {number} max
 * @returns {string}
 */
function text(v, path, max) {
    if (typeof v !== 'string') fail(`${path} must be a string`);
    const s = /** @type {string} */ (v);
    if (s.length > max) fail(`${path} is longer than ${max} characters`);
    return s;
}

/**
 * @param {unknown} v
 * @param {string} path
 * @param {number} maxCount
 * @param {number} maxLength
 * @returns {string[]}
 */
function textList(v, path, maxCount, maxLength) {
    if (v === undefined) return [];
    if (!Array.isArray(v)) fail(`${path} must be an array of strings`);
    const list = /** @type {unknown[]} */ (v);
    if (list.length > maxCount) fail(`${path} has more than ${maxCount} entries`);
    return list.map((s, i) => text(s, `${path}[${i}]`, maxLength));
}

/**
 * A `{ key: 0..1 }` map restricted to `allowed` keys; null when absent.
 * @param {unknown} v
 * @param {string} path
 * @param {ReadonlyArray<string>} allowed
 * @returns {Record<string, number>|null}
 */
function unitMap(v, path, allowed) {
    if (v === undefined || v === null) return null;
    if (!isPlainObject(v)) fail(`${path} must be an object`);
    /** @type {Record<string, number>} */
    const out = {};
    for (const [key, value] of Object.entries(/** @type {Record<string, unknown>} */ (v))) {
        if (!allowed.includes(key)) fail(`${path}.${key} is not one of ${allowed.join(', ')}`);
        out[key] = num(value, `${path}.${key}`, 0, 1);
    }
    return out;
}

/**
 * @param {unknown} v
 * @returns {NeuromodulatorProfile|null}
 */
function parseProfile(v) {
    if (v === undefined || v === null) return null;
    if (!isPlainObject(v)) fail('profile must be an object');
    const p = /** @type {Record<string, unknown>} */ (v);
    const L = PERSONALITY_LIMITS.profile;
    const rb = p.retentionBias;
    if (!isPlainObject(rb)) fail('profile.retentionBias must be an object');
    const r = /** @type {Record<string, unknown>} */ (rb);
    return {
        diffusionRate: inRange(p.diffusionRate, 'profile.diffusionRate', L.diffusionRate),
        decayRate: inRange(p.decayRate, 'profile.decayRate', L.decayRate),
        pulseSaturation: inRange(p.pulseSaturation ?? 1, 'profile.pulseSaturation', L.pulseSaturation),
        trailLength: inRange(p.trailLength ?? 1, 'profile.trailLength', L.trailLength),
        retentionBias: {
            frontal: inRange(r.frontal, 'profile.retentionBias.frontal', L.retentionBias),
            occipital: inRange(r.occipital, 'profile.retentionBias.occipital', L.retentionBias),
            temporal: inRange(r.temporal, 'profile.retentionBias.temporal', L.retentionBias),
            parietal: inRange(r.parietal, 'profile.retentionBias.parietal', L.retentionBias),
        },
    };
}

/**
 * Stable uint32 from a string (FNV-1a). The default noise seed is the record
 * id, so the same character looks the same on every machine.
 * @param {string} s
 * @returns {number}
 */
export function hashString(s) {
    let h = 0x811c9dc5;
    for (let i = 0; i < s.length; i++) {
        h ^= s.charCodeAt(i);
        h = Math.imul(h, 0x01000193);
    }
    return h >>> 0;
}

/**
 * @param {unknown} v
 * @param {string} id
 * @returns {PersonalitySeed}
 */
function parseSeed(v, id) {
    const s = v === undefined ? {} : v;
    if (!isPlainObject(s)) fail('seed must be an object');
    const seed = /** @type {Record<string, unknown>} */ (s);
    const extent = PERSONALITY_LIMITS.worldExtent;

    const hotspotsRaw = seed.hotspots ?? [];
    if (!Array.isArray(hotspotsRaw)) fail('seed.hotspots must be an array');
    const hotspotList = /** @type {unknown[]} */ (hotspotsRaw);
    if (hotspotList.length > PERSONALITY_LIMITS.hotspotCount) fail(`seed.hotspots has more than ${PERSONALITY_LIMITS.hotspotCount} entries`);
    const hotspots = hotspotList.map((h, i) => {
        if (!isPlainObject(h)) fail(`seed.hotspots[${i}] must be an object`);
        const hs = /** @type {Record<string, unknown>} */ (h);
        const c = hs.center;
        if (!Array.isArray(c) || c.length !== 3) fail(`seed.hotspots[${i}].center must be [x, y, z]`);
        const cv = /** @type {unknown[]} */ (c);
        /** @type {[number, number, number]} */
        const center = [
            num(cv[0], `seed.hotspots[${i}].center[0]`, -extent, extent),
            num(cv[1], `seed.hotspots[${i}].center[1]`, -extent, extent),
            num(cv[2], `seed.hotspots[${i}].center[2]`, -extent, extent),
        ];
        return {
            center,
            radius: inRange(hs.radius ?? 0.35, `seed.hotspots[${i}].radius`, PERSONALITY_LIMITS.hotspotRadius),
            intensity: num(hs.intensity ?? 0.8, `seed.hotspots[${i}].intensity`, 0, 1),
        };
    });

    const rhythmRaw = seed.rhythm ?? {};
    if (!isPlainObject(rhythmRaw)) fail('seed.rhythm must be an object');
    const rhythm = /** @type {Record<string, unknown>} */ (rhythmRaw);

    const rng = seed.rng === undefined ? hashString(id) : seed.rng;
    if (!Number.isInteger(rng) || /** @type {number} */ (rng) < 0 || /** @type {number} */ (rng) > 0xffffffff) {
        fail('seed.rng must be an integer in [0, 4294967295]');
    }

    return {
        rng: /** @type {number} */ (rng),
        baseline: num(seed.baseline ?? 0.3, 'seed.baseline', 0, 1),
        noise: num(seed.noise ?? 0.15, 'seed.noise', 0, 1),
        hotspots,
        rhythm: {
            hz: inRange(rhythm.hz ?? 0.5, 'seed.rhythm.hz', PERSONALITY_LIMITS.rhythmHz),
            depth: num(rhythm.depth ?? 0.4, 'seed.rhythm.depth', 0, 1),
        },
        sustain: num(seed.sustain ?? 0.5, 'seed.sustain', 0, 1),
    };
}

/**
 * Decoded length of a base64 string, without decoding it.
 * @param {string} b64
 */
function base64ByteLength(b64) {
    const clean = b64.replace(/\s+/g, '');
    const pad = clean.endsWith('==') ? 2 : clean.endsWith('=') ? 1 : 0;
    return (clean.length / 4) * 3 - pad;
}

/**
 * @param {unknown} v
 * @returns {PersonalityVolume|null}
 */
function parseVolume(v) {
    if (v === undefined || v === null) return null;
    if (!isPlainObject(v)) fail('volume must be an object');
    const vol = /** @type {Record<string, unknown>} */ (v);
    const dim = vol.dim;
    if (typeof dim !== 'number' || !SUPPORTED_VOXEL_DIMS.includes(dim)) {
        fail(`volume.dim must be one of ${SUPPORTED_VOXEL_DIMS.join(', ')}`);
    }
    const encoding = vol.encoding;
    if (typeof encoding !== 'string' || !VOLUME_ENCODINGS.includes(encoding)) {
        fail(`volume.encoding must be one of ${VOLUME_ENCODINGS.join(', ')}`);
    }
    if (typeof vol.data !== 'string' || !/^[A-Za-z0-9+/=\s]*$/.test(vol.data)) fail('volume.data must be a base64 string');
    const data = /** @type {string} */ (vol.data);
    const d = /** @type {number} */ (dim);
    const bytesPerValue = encoding === 'u8-base64' ? 1 : 4;
    const expected = d * d * d * bytesPerValue;
    const actual = base64ByteLength(data);
    if (actual !== expected) fail(`volume.data decodes to ${actual} bytes; a ${d}³ ${encoding} volume needs ${expected}`);
    return { dim: d, encoding: /** @type {'u8-base64'|'f32-base64'} */ (encoding), data };
}

/**
 * Validate a parsed JSON value and return a normalised, frozen record with
 * every default filled in. Throws `[Personality] …` on the first problem.
 *
 * @param {unknown} input
 * @returns {Readonly<PersonalityRecord>}
 */
export function normalizePersonality(input) {
    if (!isPlainObject(input)) fail('a personality record must be a JSON object');
    const rec = /** @type {Record<string, unknown>} */ (input);

    for (const key of Object.keys(rec)) {
        if (!TOP_LEVEL_KEYS.has(key)) fail(`unknown top-level key "${key}"`);
    }
    if (rec.format !== PERSONALITY_FORMAT) fail(`format must be "${PERSONALITY_FORMAT}"`);
    if (rec.version !== PERSONALITY_VERSION) fail(`unsupported version ${String(rec.version)} (this build reads ${PERSONALITY_VERSION})`);
    if (typeof rec.id !== 'string' || !ID_PATTERN.test(rec.id)) {
        fail('id must be lowercase letters, digits and . _ : - (1–96 chars, starting with a letter or digit)');
    }
    const id = /** @type {string} */ (rec.id);
    const name = text(rec.name, 'name', PERSONALITY_LIMITS.nameLength);
    if (name.trim().length === 0) fail('name must not be empty');

    const srcRaw = rec.source;
    if (!isPlainObject(srcRaw)) fail('source must be an object');
    const src = /** @type {Record<string, unknown>} */ (srcRaw);
    const kind = src.kind;
    if (typeof kind !== 'string' || !PERSONALITY_SOURCE_KINDS.includes(kind)) {
        fail(`source.kind must be one of ${PERSONALITY_SOURCE_KINDS.join(', ')}`);
    }
    /** @type {PersonalitySource} */
    const source = {
        project: text(src.project, 'source.project', 64),
        kind: /** @type {PersonalitySource['kind']} */ (kind),
    };
    if (src.ref !== undefined) source.ref = text(src.ref, 'source.ref', 256);
    if (src.capturedAt !== undefined) {
        const at = text(src.capturedAt, 'source.capturedAt', 40);
        if (Number.isNaN(Date.parse(at))) fail('source.capturedAt must be an ISO-8601 date');
        source.capturedAt = at;
    }

    const displayRaw = rec.display ?? {};
    if (!isPlainObject(displayRaw)) fail('display must be an object');
    const color = /** @type {Record<string, unknown>} */ (displayRaw).color ?? '#88ccff';
    if (typeof color !== 'string' || !COLOR_PATTERN.test(color)) fail('display.color must be #rrggbb');

    const record = {
        format: PERSONALITY_FORMAT,
        version: PERSONALITY_VERSION,
        id,
        name,
        description: rec.description === undefined ? '' : text(rec.description, 'description', PERSONALITY_LIMITS.descriptionLength),
        source: Object.freeze(source),
        traits: Object.freeze(textList(rec.traits, 'traits', PERSONALITY_LIMITS.traitCount, PERSONALITY_LIMITS.traitLength)),
        tags: Object.freeze(textList(rec.tags, 'tags', PERSONALITY_LIMITS.tagCount, PERSONALITY_LIMITS.tagLength)),
        dimensions: unitMap(rec.dimensions, 'dimensions', PERSONALITY_DIMENSIONS),
        regions: unitMap(rec.regions, 'regions', PERSONALITY_REGIONS),
        neuromodulators: unitMap(rec.neuromodulators, 'neuromodulators', PERSONALITY_MODULATORS),
        profile: parseProfile(rec.profile),
        seed: parseSeed(rec.seed, id),
        volume: parseVolume(rec.volume),
        display: Object.freeze({ color: /** @type {string} */ (color) }),
    };
    return Object.freeze(/** @type {PersonalityRecord} */ (/** @type {unknown} */ (record)));
}
