// @ts-check
// [Neuro-Weaver] Mini-routine registry: hotkeys (single characters) and
// named sub-routines (`call`/branch targets). Every key is defined exactly
// once across the parts — a collision throws here instead of silently
// replacing a routine.
import { MINI_ROUTINES_PART1 } from './mini-routines/part1.js';
import { MINI_ROUTINES_PART2 } from './mini-routines/part2.js';
import { MINI_ROUTINES_PART3 } from './mini-routines/part3.js';

/**
 * @param {Record<string, any[]>[]} parts
 * @returns {Record<string, any[]>}
 */
export function mergeMiniRoutines(...parts) {
    /** @type {Record<string, any[]>} */
    const out = {};
    for (const part of parts) {
        for (const [key, routine] of Object.entries(part)) {
            if (Object.prototype.hasOwnProperty.call(out, key)) {
                throw new Error(`[MiniRoutines] Duplicate mini-routine key ${JSON.stringify(key)}`);
            }
            out[key] = routine;
        }
    }
    return out;
}

export const MINI_ROUTINES = Object.freeze(mergeMiniRoutines(MINI_ROUTINES_PART1, MINI_ROUTINES_PART2, MINI_ROUTINES_PART3));
