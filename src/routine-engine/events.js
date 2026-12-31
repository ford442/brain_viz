// @ts-check
// [Neuro-Weaver] RoutinePlayer event preparation: sub-routine expansion and
// `$state.` variable resolution. Split out of routine-player.js.

import { ownEntry } from '../safe-keys.js';

/**
 * Inline `call` events from the player's sub-routines (max depth 5).
 * @param {any} player - a RoutinePlayer
 * @param {any[]} routine
 * @param {number} [depth]
 * @returns {any[]}
 */
export function expandRoutine(player, routine, depth = 0) {
    if (depth > 5) {
        console.warn("[Routine] Max recursion depth reached for sub-routines.");
        return routine;
    }

    let expanded = [];
    const source = [...routine];

    for (const event of source) {
        if (event.type === 'call') {
            const sub = ownEntry(player.subRoutines, event.routine);
            if (sub) {
                const childEvents = expandRoutine(player, sub, depth + 1);
                const offsetEvents = childEvents.map(e => ({
                    ...e,
                    time: event.time + e.time
                }));
                expanded.push(...offsetEvents);
            } else {
                console.warn(`[Routine] Sub-routine '${event.routine}' not found.`);
            }
        } else {
            expanded.push(event);
        }
    }
    return expanded;
}

/**
 * Replace `$state.x` values (whole or interpolated) with player.state values.
 * @param {any} player - a RoutinePlayer
 * @param {Record<string, any>} event
 * @returns {any} a shallow copy of the event
 */
export function resolveEventVariables(player, event) {
    const resolved = { ...event };
    for (const key in resolved) {
        const value = resolved[key];
        if (typeof value === 'string' && value.startsWith('$state.')) {
            const stateKey = value.substring(7);
            if (player.state[stateKey] !== undefined) {
                resolved[key] = player.state[stateKey];
            } else {
                console.warn(`[Routine] Variable '${value}' not found in state.`);
            }
        } else if (typeof value === 'string' && value.includes('$state.')) {
             // String interpolation support
             resolved[key] = value.replace(/\$state\.([a-zA-Z0-9_]+)/g, (match, stateKey) => {
                 return player.state[stateKey] !== undefined ? player.state[stateKey] : match;
             });
        }
    }
    return resolved;
}
