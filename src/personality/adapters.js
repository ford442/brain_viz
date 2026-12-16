// @ts-check
// [Personality] Adapters from the companion projects' own data into
// personality records (schema.js), so neither project has to author a tensor
// by hand to get a brain:
//
//   - weeks_on_fire: an entry of content/characters.json
//     ({ id, name, role, traits: string[], tags, bio, ... })
//   - the_jokesters: a user-impersonation profile — MemoryManager stores
//     profiles as an open `Record<string, unknown>`, so this reads only the
//     keys documented in docs/personality.md and ignores the rest.
//
// When the source has no explicit `dimensions`, they are guessed from its
// free-text traits with a small keyword lexicon. That guess is a storytelling
// default — illustrative, not a personality assessment — and any explicit
// `dimensions` / `regions` / `neuromodulators` on the source win.

import { PERSONALITY_FORMAT, PERSONALITY_VERSION, PERSONALITY_DIMENSIONS, normalizePersonality } from './schema.js';

/**
 * Keyword → dimension nudges. Each match moves its dimension by `delta` from
 * 0.5 per matching line; the result is clamped to [0.05, 0.95]. Matching is on lower-cased
 * text, so every pattern is lower-case.
 * @type {ReadonlyArray<{pattern: RegExp, dimension: string, delta: number}>}
 */
const TRAIT_LEXICON = Object.freeze([
    { pattern: /dream|imagin|creativ|\bart|music|song|vibe|curious|glam|ornate|strange|weird/, dimension: 'openness', delta: 0.15 },
    { pattern: /mundane|routine|literal|adequate|plain/, dimension: 'openness', delta: -0.15 },
    { pattern: /fact|data|precise|accurate|never wrong|keeps the|score|files it|rules|posture|technician|rationed|knows how long/, dimension: 'conscientiousness', delta: 0.15 },
    { pattern: /chaos|disaster|reckless|wrong part|manic|cannot tell/, dimension: 'conscientiousness', delta: -0.15 },
    { pattern: /bright|hype|cheerful|loud|chant|starts|instigat|glamour|grins|ambassador|never sits/, dimension: 'extraversion', delta: 0.15 },
    { pattern: /silent|rarely|deadpan|\bdry\b|withholds|no dialogue|quiet|dead eyes|observer/, dimension: 'extraversion', delta: -0.15 },
    { pattern: /warm|kind|gentle|never smug|cheerful|answers the question/, dimension: 'agreeableness', delta: 0.15 },
    { pattern: /invoice|conspirat|withholds|gavel|sharp|requires chaos/, dimension: 'agreeableness', delta: -0.15 },
    { pattern: /anxious|panic|nervous|manic|flinch(?!es)/, dimension: 'neuroticism', delta: 0.15 },
    { pattern: /unfazed|never flinches|calm|endures|persisten|immunity|perfect posture|safe/, dimension: 'neuroticism', delta: -0.15 },
]);

/**
 * Guess trait dimensions from free text. Pure and deterministic.
 * @param {ReadonlyArray<string>} texts
 * @returns {Record<string, number>}
 */
export function dimensionsFromText(texts) {
    /** @type {Record<string, number>} */
    const dims = Object.fromEntries(PERSONALITY_DIMENSIONS.map((d) => [d, 0.5]));
    // Each trait line that matches counts, so a character described as
    // deadpan three ways reads as more introverted than one described once.
    for (const line of texts) {
        const lower = line.toLowerCase();
        for (const { pattern, dimension, delta } of TRAIT_LEXICON) {
            if (pattern.test(lower)) dims[dimension] += delta;
        }
    }
    for (const d of PERSONALITY_DIMENSIONS) dims[d] = Math.round(Math.min(0.95, Math.max(0.05, dims[d])) * 100) / 100;
    return dims;
}

/** @param {string} s */
function slug(s) {
    return s.toLowerCase().normalize('NFKD').replace(/[^a-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 80) || 'unnamed';
}

/** @param {unknown} v @returns {string[]} */
function strings(v) {
    return Array.isArray(v) ? v.filter((s) => typeof s === 'string') : [];
}

/** @param {unknown} v @returns {v is Record<string, unknown>} */
function isObject(v) {
    return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/**
 * Copy the optional record fields a source object may carry verbatim.
 * @param {Record<string, unknown>} src
 * @param {Record<string, unknown>} rec
 */
function copyOptional(src, rec) {
    for (const key of ['regions', 'neuromodulators', 'profile', 'seed', 'volume', 'display']) {
        if (src[key] !== undefined) rec[key] = src[key];
    }
}

/**
 * A Weeks on Fire character (content/characters.json entry) as a record.
 * A `personality` object on the character, if present, is merged in, so the
 * bible can pin regions / seed / volume without this adapter changing.
 *
 * @param {Record<string, unknown>} character
 * @returns {Readonly<import('./schema.js').PersonalityRecord>}
 */
export function fromWeeksOnFireCharacter(character) {
    if (!isObject(character) || typeof character.id !== 'string' || typeof character.name !== 'string') {
        throw new Error('[Personality] a characters.json entry needs string `id` and `name`');
    }
    const traits = strings(character.traits);
    const role = typeof character.role === 'string' ? character.role : '';
    const extra = isObject(character.personality) ? character.personality : {};
    /** @type {Record<string, unknown>} */
    const rec = {
        format: PERSONALITY_FORMAT,
        version: PERSONALITY_VERSION,
        id: `wof.${slug(character.id)}`,
        name: character.name.slice(0, 80),
        description: role.slice(0, 2000),
        source: { project: 'weeks_on_fire', kind: 'character', ref: `content/characters.json#${character.id}` },
        traits: traits.slice(0, 32).map((t) => t.slice(0, 160)),
        tags: strings(character.tags).slice(0, 32).map((t) => t.slice(0, 48)),
        dimensions: isObject(extra.dimensions) ? extra.dimensions : dimensionsFromText([role, ...traits]),
    };
    copyOptional(extra, rec);
    return normalizePersonality(rec);
}

/**
 * A the_jokesters user-impersonation profile as a record. Reads `name` (or
 * `displayName`), `traits`, `style` / `bio` (text for the lexicon only — not
 * stored), and optionally `dimensions`, `regions`, `neuromodulators`,
 * `profile`, `seed`, `volume`, `display`.
 *
 * Impersonation records describe a real person's play style. They are kept
 * in the browser (never uploaded by Neuro-Weaver) and the description says
 * what they are.
 *
 * @param {Record<string, unknown>} profile
 * @param {{profileName?: string, capturedAt?: string}} [options]
 * @returns {Readonly<import('./schema.js').PersonalityRecord>}
 */
export function fromJokestersProfile(profile, { profileName, capturedAt } = {}) {
    if (!isObject(profile)) throw new Error('[Personality] a jokesters profile must be an object');
    const name = typeof profile.name === 'string' ? profile.name
        : typeof profile.displayName === 'string' ? profile.displayName
        : profileName ?? 'Jokesters user';
    const traits = strings(profile.traits);
    const flavour = [profile.style, profile.bio].filter((s) => typeof s === 'string');
    /** @type {Record<string, unknown>} */
    const rec = {
        format: PERSONALITY_FORMAT,
        version: PERSONALITY_VERSION,
        id: `jk.user.${slug(profileName ?? name)}`,
        name: name.slice(0, 80),
        description: `User impersonation captured from the_jokesters${profileName ? ` (profile "${profileName}")` : ''}. Illustrative, not an assessment.`,
        source: {
            project: 'the_jokesters',
            kind: 'user_impersonation',
            ref: profileName ? `memory-profile:${profileName}` : undefined,
            capturedAt: capturedAt ?? new Date().toISOString(),
        },
        traits: traits.slice(0, 32).map((t) => t.slice(0, 160)),
        tags: ['impersonation'],
        dimensions: isObject(profile.dimensions) ? profile.dimensions : dimensionsFromText([...traits, ...flavour]),
    };
    if (rec.source && isObject(rec.source) && rec.source.ref === undefined) delete rec.source.ref;
    copyOptional(profile, rec);
    return normalizePersonality(rec);
}

/**
 * Turn any supported JSON value into records: personality records (one,
 * an array, or `{ personalities: [...] }`), a weeks_on_fire characters.json
 * array, or a jokesters profile tagged `"kind": "jokesters-profile"`.
 *
 * @param {unknown} json
 * @returns {{records: Readonly<import('./schema.js').PersonalityRecord>[], errors: string[]}}
 */
export function recordsFromAnyJson(json) {
    /** @type {unknown[]} */
    const list = Array.isArray(json) ? json
        : isObject(json) && Array.isArray(json.personalities) ? json.personalities
        : [json];
    /** @type {Readonly<import('./schema.js').PersonalityRecord>[]} */
    const records = [];
    /** @type {string[]} */
    const errors = [];
    list.forEach((entry, i) => {
        try {
            if (isObject(entry) && entry.format === PERSONALITY_FORMAT) records.push(normalizePersonality(entry));
            else if (isObject(entry) && entry.kind === 'jokesters-profile') {
                const { kind: _kind, profileName, ...rest } = entry;
                records.push(fromJokestersProfile(rest, { profileName: typeof profileName === 'string' ? profileName : undefined }));
            } else if (isObject(entry) && typeof entry.id === 'string' && Array.isArray(entry.traits)) {
                records.push(fromWeeksOnFireCharacter(entry));
            } else {
                throw new Error('[Personality] not a personality record, characters.json entry or jokesters profile');
            }
        } catch (err) {
            const msg = /** @type {Error} */ (err).message;
            errors.push(list.length > 1 ? `entry ${i}: ${msg}` : msg);
        }
    });
    return { records, errors };
}

/**
 * `recordsFromAnyJson()` on JSON text; a parse error is reported, not thrown.
 * @param {string} jsonText
 * @returns {{records: Readonly<import('./schema.js').PersonalityRecord>[], errors: string[]}}
 */
export function parsePersonalityJson(jsonText) {
    /** @type {unknown} */
    let parsed;
    try {
        parsed = JSON.parse(jsonText);
    } catch (err) {
        return { records: [], errors: [`[Personality] not valid JSON: ${/** @type {Error} */ (err).message}`] };
    }
    return recordsFromAnyJson(parsed);
}
