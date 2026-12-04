// @ts-check
// [Neuro-Weaver] Shared routine-handler boilerplate.

/**
 * Resolve the common event fields against a handler's defaults.
 * `intensity` and `ease` keep an explicit event value (0 included);
 * `duration` treats 0 as "use the default", as every handler always has.
 * @param {Record<string, any>} evt
 * @param {{ intensity?: number, duration?: number, ease?: string }} defaults
 * @returns {{ intensity: number, duration: number, ease: string }}
 */
export function withDefaults(evt, defaults) {
    return {
        intensity: evt.intensity ?? defaults.intensity ?? 1.0,
        duration: evt.duration || defaults.duration || 1.0,
        ease: evt.ease || defaults.ease || 'linear',
    };
}

/**
 * Show the event's `message` as a caption (a 'text' event, rendered by the
 * UI listener) for `duration` seconds. No-op without a message.
 * @param {{ executeEvent: (evt: Record<string, any>) => void }} player
 * @param {Record<string, any>} evt
 * @param {number} [duration] - defaults to evt.duration
 */
export function emitText(player, evt, duration = evt.duration) {
    if (evt.message) {
        player.executeEvent({ type: 'text', message: evt.message, duration });
    }
}

/**
 * Resolve a stimulus target: a region name from player.regions, an explicit
 * [x, y, z], or the origin.
 * @param {{ regions: Record<string, number[]> }} player
 * @param {unknown} target
 * @returns {number[]}
 */
export function resolveTarget(player, target) {
    if (typeof target === 'string' && player.regions[target]) return player.regions[target];
    if (Array.isArray(target)) return target;
    return [0, 0, 0];
}

/**
 * A random region name, or null when no regions are defined.
 * @param {{ regions: Record<string, number[]> }} player
 * @returns {string|null}
 */
export function randomRegion(player) {
    const regions = Object.keys(player.regions);
    return regions.length > 0 ? regions[Math.floor(Math.random() * regions.length)] : null;
}
