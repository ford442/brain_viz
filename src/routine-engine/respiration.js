// @ts-check
// [Phase 3] Continuous audio-driven respiration for RoutinePlayer.
// While a routine plays, the
// breath cycle writes flowSpeed / amplitude / ambientLight every tick; an
// active lerp on the same key still wins because lerps run after it.

import { frameEase } from '../sim-clock.js';

const BASE_CYCLE_SECONDS = 4.0;
const INHALE_FRACTION = 0.4;

/**
 * Advance the breath cycle by `deltaTime` seconds and apply it to the renderer.
 * @param {import('../routine-player.js').RoutinePlayer} player
 * @param {number} deltaTime
 */
export function updateRespiration(player, deltaTime) {
    if (player.respirationActive) {
        // Read target energy from the AudioReactor if available.
        let targetRate = 1.0;
        const audioReactor = /** @type {*} */ (globalThis).audioReactor;
        if (audioReactor && audioReactor.isActive) {
            const features = audioReactor.getFeatures();
            targetRate = 1.0 + (features.energy * 2.5); // Higher energy -> faster breathing
        }
        // Stimulus-driven boost from state (temporary bursts).
        if (player.state.respirationRate > 1.0) {
            targetRate = Math.max(targetRate, player.state.respirationRate);
        }
        // Smooth the rate so breathing doesn't change abruptly.
        player.currentRespirationRate += (targetRate - player.currentRespirationRate) * frameEase(0.05, deltaTime);

        const cycleDuration = BASE_CYCLE_SECONDS / player.currentRespirationRate;
        player.respirationPhaseTime += deltaTime;
        if (player.respirationPhaseTime >= cycleDuration) {
            player.respirationPhaseTime = player.respirationPhaseTime % cycleDuration;
        }

        const phase = player.respirationPhaseTime / cycleDuration; // 0 to 1
        let breathPulse;
        if (phase < INHALE_FRACTION) {
            breathPulse = Math.sin((phase / INHALE_FRACTION) * Math.PI / 2); // sine-out inhale
        } else {
            const t = (phase - INHALE_FRACTION) / (1 - INHALE_FRACTION);
            breathPulse = 1.0 - (0.5 * (1 - Math.cos(Math.PI * t))); // sine-in-out exhale
        }

        if (player.renderer && player.renderer.params) {
            player.renderer.params.flowSpeed = 2.0 + (breathPulse * 4.0);
            player.renderer.params.amplitude = 0.2 + (breathPulse * 1.0);
            player.renderer.params.ambientLight = 0.2 + (breathPulse * 0.3);
        }
    }

    // Decay the stimulus boost back to baseline.
    if (player.state.respirationRate > 1.0) {
        player.state.respirationRate = Math.max(1.0, player.state.respirationRate - deltaTime * 0.5);
    }
}

/**
 * `{ type: 'respiration', rate? }` — (re)start the breath cycle at the top of
 * an inhale, so a caption can be timed against it; `rate` (> 1) is a
 * temporary breathing-rate boost that decays like a stimulus boost.
 * @param {import('../routine-player.js').RoutinePlayer} player
 * @param {Record<string, any>} evt
 */
export function restartRespiration(player, evt) {
    player.respirationActive = true;
    player.respirationPhaseTime = 0.0;
    if (Number.isFinite(evt.rate) && evt.rate > player.state.respirationRate) {
        player.state.respirationRate = Math.min(2.5, evt.rate);
    }
}
