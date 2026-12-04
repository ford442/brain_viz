// @ts-check
// [Neuro-Weaver] Transport and bookkeeping events: what used to be the
// fallback switch in RoutinePlayer.executeEvent(), plus a few no-op markers
// other modules emit.
import { restartRespiration } from '../routine-engine/respiration.js';

/**
 * @param {import('../routine-registry.js').HandlerRegistry} handlers
 * @param {any} player
 */
export function registerEngineHandlers(handlers, player) {
    handlers.set('clear_lerps', () => player.clearLerps());
    handlers.set('marker', (evt) => {
        console.log(`[Routine Engine] Marker Reached: ${evt.label || 'Unnamed Marker'} at time ${player.elapsedTime.toFixed(2)}s`);
    });
    handlers.set('pause', () => player.pause());
    handlers.set('resume', () => player.resume());
    handlers.set('stop', () => player.stop());
    handlers.set('debug', (evt) => {
        console.log(`%c[Routine Debug] ${evt.message}`, 'color: #ff00ff; font-weight: bold;');
    });
    // Recorded session notes are shown by the session panel, not the engine.
    handlers.set('session_note', () => {});
    // [Phase 3] Restart the continuous breath cycle at an inhale.
    handlers.set('respiration', (evt) => restartRespiration(player, evt));
}
