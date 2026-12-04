// @ts-check
// [Neuro-Weaver] The default routine event handlers. Every type is defined
// exactly once: HandlerRegistry (src/routine-registry.js) throws on a second
// definition, and phenomenon presets (src/phenomena/) register through the
// same registry, so a preset and a code handler cannot share a name.
import { HandlerRegistry, EVENT_ALIASES, INTEGRATION_EVENT_TYPES } from './routine-registry.js';
import { registerEngineHandlers } from './routine-handlers/engine.js';
import { registerCoreHandlers } from './routine-handlers/core.js';
import { registerNeuromodulatorsHandlers } from './routine-handlers/neuromodulators.js';
import { registerEffectsAudioHandlers } from './routine-handlers/effects-audio.js';
import { registerNarrativeFlowHandlers } from './routine-handlers/narrative-flow.js';
import { registerSynaptixHandlers } from './routine-handlers/synaptix.js';
import { registerBiosyncHandlers } from './routine-handlers/biosync.js';
import { registerTrainingHandlers } from './routine-handlers/training.js';
import { registerBciHandlers } from './routine-handlers/bci.js';
import { registerPaintHandlers } from './routine-handlers/paint.js';
import { registerSonificationHandlers } from './routine-handlers/sonification.js';
import { registerReactivityHandlers } from './routine-handlers/reactivity.js';
import { registerPhenomenonHandlers } from './phenomena/play.js';
import { PHENOMENON_PRESETS } from './phenomena/index.js';

/**
 * @param {any} player - the RoutinePlayer the handlers act on
 * @returns {HandlerRegistry}
 */
export function createDefaultHandlers(player) {
    const handlers = new HandlerRegistry();
    registerEngineHandlers(handlers, player);
    registerCoreHandlers(handlers, player);
    registerNeuromodulatorsHandlers(handlers, player);
    registerEffectsAudioHandlers(handlers, player);
    registerNarrativeFlowHandlers(handlers, player);
    registerSynaptixHandlers(handlers, player);
    registerBiosyncHandlers(handlers, player);
    registerTrainingHandlers(handlers, player);
    registerBciHandlers(handlers, player);
    registerPaintHandlers(handlers, player);
    registerSonificationHandlers(handlers, player);
    registerReactivityHandlers(handlers, player);
    registerPhenomenonHandlers(handlers, player, PHENOMENON_PRESETS);
    return handlers;
}

/**
 * Every event type the engine understands: default handlers, phenomenon
 * presets, aliases, and the types app integrations register at runtime.
 * Derived from the registry, so it cannot drift from it.
 * @returns {string[]}
 */
export function listKnownEventTypes() {
    const types = new Set(createDefaultHandlers({}).keys());
    for (const alias of Object.keys(EVENT_ALIASES)) types.add(alias);
    for (const type of INTEGRATION_EVENT_TYPES) types.add(type);
    return [...types].sort();
}
