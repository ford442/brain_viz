// @ts-check
// [Neuro-Weaver] Biosync routine events that need code. The biosignal-style
// envelope effects (gsr_sync, hrv_sync, hypothermia, csd, sleep_spindles,
// microglia_pruning, cellular_apoptosis, cognitive_load, …) are phenomenon
// presets in src/phenomena/presets/.
import { withDefaults, emitText } from './helpers.js';

/**
 * @param {import('../routine-registry.js').HandlerRegistry} handlers
 * @param {any} player
 */
export function registerBiosyncHandlers(handlers, player) {
    // Switch the Neuromodulator panel (and its physics profile) by name.
    handlers.set('neuromodulator', (evt) => {
        const updateUI = /** @type {any} */ (globalThis).updateNeuromodulatorUI;
        if (evt.profile && typeof updateUI === 'function') updateUI(evt.profile);
        emitText(player, evt, evt.duration || 3.0);
    });

    // Pupillary dilation: camera FOV widens with light intensity.
    handlers.set('pupillary_dilation', (evt) => {
        const { intensity, duration, ease } = withDefaults(evt, { duration: 3.0, ease: 'sineInOut' });
        const defaultFov = Math.PI / 4;
        player.executeEvent({ type: 'camera', fov: defaultFov + (intensity * 0.5), duration, ease });
        player.startLerp({ key: 'dirIntensity', value: 0.8 + (intensity * 1.5), duration, ease });
        emitText(player, evt, duration);
    });
}
