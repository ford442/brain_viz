// @ts-check
// [Neuro-Weaver] Plays phenomenon presets (schema: ./schema.js) on a
// RoutinePlayer. Every timed step goes through player.startLerp(),
// player.after() or player.executeEvent(), so a phenomenon pauses, seeks and
// scales with the routine clock like any other routine effect.

import { emitText } from '../routine-handlers/helpers.js';

/**
 * @typedef {number | { base?: number, scale?: number, min?: number, max?: number }} ValueSpec
 * @typedef {number | { seconds: number }} TimeSpec
 * @typedef {{ param: string, to: ValueSpec, from?: ValueSpec, delay?: TimeSpec, attack?: TimeSpec,
 *   hold?: TimeSpec, release?: TimeSpec, rest?: ValueSpec, ease?: string, releaseEase?: string }} Envelope
 * @typedef {{ target: string | number[], intensity?: ValueSpec, duration?: number }} PhenomenonStimulus
 * @typedef {{ id?: string, description?: string, defaults?: { intensity?: number, duration?: number },
 *   ease?: string, releaseEase?: string, envelopes: Envelope[],
 *   stimulus?: PhenomenonStimulus | PhenomenonStimulus[], caption?: string }} PhenomenonPreset
 */

/**
 * @param {ValueSpec} spec
 * @param {number} intensity
 * @returns {number}
 */
export function resolveValue(spec, intensity) {
    if (typeof spec === 'number') return spec;
    let v = (spec.base ?? 0) + (spec.scale ?? 0) * intensity;
    if (spec.min !== undefined) v = Math.max(spec.min, v);
    if (spec.max !== undefined) v = Math.min(spec.max, v);
    return v;
}

/**
 * @param {TimeSpec | undefined} spec
 * @param {number} duration - the event's duration in seconds
 * @param {number} fallback - fraction of duration when spec is undefined
 * @returns {number} seconds
 */
export function resolveTime(spec, duration, fallback) {
    if (spec === undefined) return fallback * duration;
    return typeof spec === 'number' ? spec * duration : spec.seconds;
}

/**
 * @param {any} player
 * @param {string} key
 * @param {number} value
 */
function setInstant(player, key, value) {
    if (key === 'playbackSpeed') {
        player.setPlaybackSpeed(value);
        player.emitEvent({ type: 'speed', value });
    } else {
        player.renderer.setParams({ [key]: value });
    }
}

/**
 * Play `preset` for one routine event (`evt` supplies intensity, duration,
 * ease and message overrides).
 * @param {any} player - a RoutinePlayer
 * @param {PhenomenonPreset} preset
 * @param {Record<string, any>} evt
 */
export function playPhenomenon(player, preset, evt) {
    const intensity = evt.intensity ?? preset.defaults?.intensity ?? 1.0;
    const duration = evt.duration || preset.defaults?.duration || 1.0;

    const stimuli = preset.stimulus === undefined ? [] : (Array.isArray(preset.stimulus) ? preset.stimulus : [preset.stimulus]);
    for (const stim of stimuli) {
        player.executeEvent({
            type: 'stimulus',
            target: stim.target,
            intensity: resolveValue(stim.intensity ?? 1.0, intensity),
            duration: stim.duration,
        });
    }

    for (const env of preset.envelopes) {
        const key = env.param;
        const delay = resolveTime(env.delay, duration, 0);
        const attack = resolveTime(env.attack, duration, 1);
        const hold = resolveTime(env.hold, duration, 0);
        const ease = env.ease ?? evt.ease ?? preset.ease ?? 'linear';
        const to = resolveValue(env.to, intensity);

        const begin = () => {
            if (env.from !== undefined) setInstant(player, key, resolveValue(env.from, intensity));
            if (attack <= 0) setInstant(player, key, to);
            else player.startLerp({ key, value: to, duration: attack, ease });
        };
        if (delay > 0) player.after(delay, begin);
        else begin();

        if (env.release !== undefined && env.rest !== undefined) {
            const release = resolveTime(env.release, duration, 0);
            const rest = resolveValue(env.rest, intensity);
            const releaseStart = delay + attack + hold;
            if (release <= 0) {
                player.after(releaseStart, () => setInstant(player, key, rest));
            } else {
                const releaseEase = env.releaseEase ?? evt.ease ?? preset.releaseEase ?? preset.ease ?? 'linear';
                player.startLerp({ key, value: rest, duration: release, ease: releaseEase, delay: releaseStart });
            }
        }
    }

    emitText(player, { message: evt.message ?? preset.caption }, duration);
}

/**
 * Register every preset as its own event type (`{ type: 'dopamine' }`) and
 * the generic `{ type: 'phenomenon', id }` / inline `{ type: 'phenomenon',
 * envelopes: [...] }` event.
 * @param {Map<string, Function>} handlers - a HandlerRegistry (throws on duplicates)
 * @param {any} player
 * @param {readonly PhenomenonPreset[]} presets
 */
export function registerPhenomenonHandlers(handlers, player, presets) {
    /** @type {Map<string, PhenomenonPreset>} */
    const byId = new Map();
    for (const preset of presets) {
        if (!preset.id) throw new Error('[Phenomena] A registered preset needs an id.');
        byId.set(preset.id, preset);
        handlers.set(preset.id, (evt) => playPhenomenon(player, preset, evt));
    }
    handlers.set('phenomenon', (evt) => {
        if (Array.isArray(evt.envelopes)) {
            playPhenomenon(player, /** @type {PhenomenonPreset} */ (evt), evt);
            return;
        }
        const preset = byId.get(evt.id);
        if (!preset) {
            console.warn(`[Phenomena] Unknown phenomenon id '${evt.id}'.`);
            return;
        }
        playPhenomenon(player, preset, evt);
    });
}
