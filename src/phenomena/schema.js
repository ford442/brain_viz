// @ts-check
// [Neuro-Weaver] Phenomenon preset schema. A phenomenon is a routine effect
// described as data — "lerp these params with these envelopes, optionally
// stimulate a region, show a caption" — instead of a handler function.
// Re-exported (and applied to inline `phenomenon` events in imported
// packages) by src/nwroutine-format.js. Reference: docs/phenomena.md.
//
// {
//   "id": "dopamine",                       // also usable as an event type
//   "description": "…",
//   "defaults": { "intensity": 1, "duration": 5 },
//   "ease": "sineInOut",                    // event `ease` overrides this
//   "releaseEase": "quadOut",               // event `ease` overrides this too
//   "envelopes": [{ "param": "flowSpeed", "to": { "base": 4, "scale": 10 },
//                   "attack": 0.3, "hold": 0, "release": 0.7, "rest": 4,
//                   "ease": "quadIn" }],    // envelope eases are fixed
//   "stimulus": { "target": "frontal", "intensity": { "scale": 2 } },
//   "caption": "shown when the event has no message"
// }
//
// Value (`to`, `rest`, `from`, stimulus `intensity`): a number, or
//   { base = 0, scale = 0, min?, max? } → clamp(base + scale × intensity).
// Time (`delay`, `attack`, `hold`, `release`): a number is a fraction of the
//   event's duration; { "seconds": n } is absolute. `attack` defaults to 1
//   (the whole duration); 0 sets the value instantly.

export const EASING_NAMES = Object.freeze([
    'linear', 'quadIn', 'quadOut', 'quadInOut', 'cubicIn', 'cubicOut',
    'cubicInOut', 'sineIn', 'sineOut', 'sineInOut', 'backOut', 'expoInOut',
]);

/** Params a phenomenon may drive that are not renderer params. */
export const NON_RENDERER_LERP_KEYS = Object.freeze(['playbackSpeed']);

const ID_PATTERN = /^[a-z][a-z0-9_]{0,63}$/;
const PRESET_KEYS = new Set(['id', 'description', 'defaults', 'ease', 'releaseEase', 'envelopes', 'stimulus', 'caption']);
const ENVELOPE_KEYS = new Set(['param', 'to', 'from', 'delay', 'attack', 'hold', 'release', 'rest', 'ease', 'releaseEase']);
const VALUE_KEYS = new Set(['base', 'scale', 'min', 'max']);
const STIMULUS_KEYS = new Set(['target', 'intensity', 'duration']);

function isPlainObject(value) {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

const isNum = (v) => typeof v === 'number' && Number.isFinite(v);

function checkKeys(obj, allowed, where, errors) {
    for (const key of Object.keys(obj)) {
        if (!allowed.has(key)) errors.push(`${where}: unknown field "${key}"`);
    }
}

function checkValue(v, where, errors) {
    if (isNum(v)) return;
    if (!isPlainObject(v)) {
        errors.push(`${where} must be a number or { base, scale, min, max }`);
        return;
    }
    checkKeys(v, VALUE_KEYS, where, errors);
    for (const key of VALUE_KEYS) {
        if (v[key] !== undefined && !isNum(v[key])) errors.push(`${where}.${key} must be a number`);
    }
}

function checkTime(v, where, errors) {
    if (isNum(v)) {
        if (v < 0) errors.push(`${where} must be >= 0`);
        return;
    }
    if (!isPlainObject(v) || Object.keys(v).length !== 1 || !isNum(v.seconds) || v.seconds < 0) {
        errors.push(`${where} must be a duration fraction (number >= 0) or { "seconds": n >= 0 }`);
    }
}

function checkEase(v, where, errors) {
    if (v !== undefined && !EASING_NAMES.includes(v)) {
        errors.push(`${where} "${v}" is not an easing name (${EASING_NAMES.join(', ')})`);
    }
}

/**
 * Validate a phenomenon preset (a preset file, or an inline `phenomenon`
 * event's fields). Returns { valid, errors }.
 * @param {any} preset
 * @param {{ requireId?: boolean, knownParams?: Iterable<string> }} [options]
 *   knownParams: when given, every envelope `param` must be one of these or
 *   a NON_RENDERER_LERP_KEYS entry.
 * @returns {{ valid: boolean, errors: string[] }}
 */
export function validatePhenomenon(preset, { requireId = true, knownParams } = {}) {
    const errors = [];
    if (!isPlainObject(preset)) return { valid: false, errors: ['phenomenon must be an object'] };
    const name = typeof preset.id === 'string' ? `phenomenon "${preset.id}"` : 'phenomenon';
    const known = knownParams ? new Set([...knownParams, ...NON_RENDERER_LERP_KEYS]) : null;

    // An inline `phenomenon` event carries routine fields (time, type, …) too.
    if (requireId) checkKeys(preset, PRESET_KEYS, name, errors);
    if (requireId || preset.id !== undefined) {
        if (typeof preset.id !== 'string' || !ID_PATTERN.test(preset.id)) {
            errors.push(`${name}: id must match ${ID_PATTERN}`);
        }
    }
    if (preset.description !== undefined && typeof preset.description !== 'string') errors.push(`${name}: description must be a string`);
    if (preset.caption !== undefined && typeof preset.caption !== 'string') errors.push(`${name}: caption must be a string`);
    checkEase(preset.ease, `${name}: ease`, errors);
    checkEase(preset.releaseEase, `${name}: releaseEase`, errors);
    if (preset.defaults !== undefined) {
        if (!isPlainObject(preset.defaults)) {
            errors.push(`${name}: defaults must be an object`);
        } else {
            checkKeys(preset.defaults, new Set(['intensity', 'duration']), `${name}.defaults`, errors);
            if (preset.defaults.intensity !== undefined && !isNum(preset.defaults.intensity)) errors.push(`${name}.defaults.intensity must be a number`);
            if (preset.defaults.duration !== undefined && !(isNum(preset.defaults.duration) && preset.defaults.duration > 0)) errors.push(`${name}.defaults.duration must be a number > 0`);
        }
    }

    if (!Array.isArray(preset.envelopes)) {
        errors.push(`${name}: envelopes must be an array`);
    } else {
        preset.envelopes.forEach((env, i) => {
            const where = `${name}.envelopes[${i}]`;
            if (!isPlainObject(env)) {
                errors.push(`${where} must be an object`);
                return;
            }
            checkKeys(env, ENVELOPE_KEYS, where, errors);
            if (typeof env.param !== 'string' || env.param === '') {
                errors.push(`${where}.param must be a non-empty string`);
            } else if (known && !known.has(env.param)) {
                errors.push(`${where}.param "${env.param}" is not a renderer param (src/renderer-params.js)`);
            }
            if (env.to === undefined) errors.push(`${where}.to is required`);
            else checkValue(env.to, `${where}.to`, errors);
            if (env.from !== undefined) checkValue(env.from, `${where}.from`, errors);
            for (const key of ['delay', 'attack', 'hold', 'release']) {
                if (env[key] !== undefined) checkTime(env[key], `${where}.${key}`, errors);
            }
            if (env.release !== undefined && env.rest === undefined) errors.push(`${where}: release needs a rest value`);
            if (env.rest !== undefined) {
                if (env.release === undefined) errors.push(`${where}: rest needs a release time`);
                checkValue(env.rest, `${where}.rest`, errors);
            }
            if (env.hold !== undefined && env.release === undefined) errors.push(`${where}: hold needs a release`);
            checkEase(env.ease, `${where}.ease`, errors);
            checkEase(env.releaseEase, `${where}.releaseEase`, errors);
        });
    }

    if (preset.stimulus !== undefined) {
        const stimuli = Array.isArray(preset.stimulus) ? preset.stimulus : [preset.stimulus];
        stimuli.forEach((stim, i) => {
            const where = `${name}.stimulus[${i}]`;
            if (!isPlainObject(stim)) {
                errors.push(`${where} must be an object`);
                return;
            }
            checkKeys(stim, STIMULUS_KEYS, where, errors);
            const t = stim.target;
            if (!(typeof t === 'string' || (Array.isArray(t) && t.length === 3 && t.every(isNum)))) {
                errors.push(`${where}.target must be a region name or [x, y, z]`);
            }
            if (stim.intensity !== undefined) checkValue(stim.intensity, `${where}.intensity`, errors);
            if (stim.duration !== undefined && !(isNum(stim.duration) && stim.duration >= 0)) errors.push(`${where}.duration must be a number >= 0`);
        });
    }

    return { valid: errors.length === 0, errors };
}
