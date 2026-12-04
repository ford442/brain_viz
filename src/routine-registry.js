// @ts-check
// [Neuro-Weaver] Routine event registry: the strict handler map, event-type
// aliases, and the list of event types the engine knows.
//
// Every routine event type has exactly one definition. HandlerRegistry.set()
// throws on a second registration of a type, so two modules can no longer
// silently overwrite each other (the last-registered copy used to win, which
// left ~20 handlers dead). Aliases are data here, resolved *before* dispatch,
// so a known alias never warns and an unknown type warns once.

/**
 * @typedef {(evt: Record<string, any>) => any} RoutineHandler
 */

/**
 * A Map of event type → handler that refuses duplicates.
 * @augments {Map<string, RoutineHandler>}
 */
export class HandlerRegistry extends Map {
    /**
     * @param {string} type
     * @param {RoutineHandler} handler
     * @returns {this}
     */
    set(type, handler) {
        if (typeof handler !== 'function') {
            throw new TypeError(`[Routine] Handler for '${type}' must be a function.`);
        }
        if (this.has(type)) {
            throw new Error(`[Routine] Duplicate handler for event type '${type}'. Each type has one definition — edit the existing one (find it with: grep -rn "'${type}'" src/routine-handlers src/phenomena).`);
        }
        if (Object.prototype.hasOwnProperty.call(EVENT_ALIASES, type)) {
            throw new Error(`[Routine] '${type}' is an alias of '${aliasTarget(type)}' (EVENT_ALIASES); it cannot also have a handler.`);
        }
        return super.set(type, handler);
    }
}

/**
 * @typedef {string | { type: string, defaults?: Record<string, any> }} EventAlias
 */

/**
 * Alternate names for event types. A string maps to the canonical type; an
 * object also fills in fields the event did not set (`defaults`).
 * @type {Readonly<Record<string, EventAlias>>}
 */
export const EVENT_ALIASES = Object.freeze({
    endorphin_rush: 'endorphin',
    synaptic_pruning: 'microglia_pruning',
    external_data: 'external_data_sonification',
    dynamic_brainwave_resonance: 'brainwave_resonance',
    binaural_target: 'procedural_binaural',
    structural_complexity: 'neuro_genesis',
    apply_tms: 'tms_distortion',
    neuromod_noradrenaline: 'noradrenaline',
    neuromod_oxytocin: 'oxytocin',
    neuromod_adrenaline: 'adrenaline',
    // Inflammation is the histamine response at a slightly higher default dose.
    neuro_inflammation: { type: 'histamine', defaults: { intensity: 1.2 } },
});

/**
 * @param {string} type
 * @returns {string}
 */
function aliasTarget(type) {
    const alias = EVENT_ALIASES[type];
    return typeof alias === 'string' ? alias : alias.type;
}

/**
 * Rewrite an aliased event to its canonical type (returns a new object), or
 * return it unchanged. Aliases do not chain.
 * @template {{ type: string }} T
 * @param {T} evt
 * @returns {T}
 */
export function resolveEventAlias(evt) {
    if (!Object.prototype.hasOwnProperty.call(EVENT_ALIASES, evt.type)) return evt;
    const alias = EVENT_ALIASES[evt.type];
    if (typeof alias === 'string') return { ...evt, type: alias };
    const out = { ...evt, type: alias.type };
    for (const [key, value] of Object.entries(alias.defaults || {})) {
        if (out[key] === undefined) out[key] = value;
    }
    return out;
}

/**
 * Event types registered at runtime by app integration modules (they close
 * over DOM/UI state, so they cannot live in src/routine-handlers/). Listed so
 * validators know them; tests/test_routine_engine.js fails if a
 * registerHandler() call in src/ registers a type that is not listed here.
 * @type {ReadonlySet<string>}
 */
export const INTEGRATION_EVENT_TYPES = new Set([
    // src/main-synaptix-integration.js
    'synaptix', 'mirror_coupling', 'empathy_pulse', 'divergence_storm',
]);
