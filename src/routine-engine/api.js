// @ts-check
// [Neuro-Weaver] The external routine API (window.visualizerAPI), extracted
// from routine-player.js unchanged.

/**
 * @param {import('../routine-player.js').RoutinePlayer} player
 */
export function createRoutineAPI(player) {
    return {
        play: () => player.play(),
        stop: () => player.stop(),
        pause: () => player.pause(),
        resume: () => player.resume(),
        loadRoutine: (data) => player.loadRoutine(data),
        generateProceduralRoutine: (duration, intensity) => player.generateProceduralRoutine(duration, intensity),
        clearLerps: () => player.clearLerps(),
        addCameraRegion: (regionName, coords, duration, easing) => player.addCameraRegion(regionName, coords, duration, easing),
        addCameraPreset: (name, params) => player.addCameraPreset(name, params),
        updateCameraMap: (map) => player.updateCameraMap(map),
        setNeuromodulatorParams: (profile) => {
            if (player.renderer) {
                player.renderer.setParams({
                    decayRate: profile.decayRate,
                    diffusionRate: profile.diffusionRate,
                    pulseSaturation: profile.pulseSaturation,
                    trailLength: profile.trailLength,
                    retentionBiasX: profile.retentionBias.frontal,
                    retentionBiasY: profile.retentionBias.occipital,
                    retentionBiasZ: profile.retentionBias.temporal,
                    retentionBiasW: profile.retentionBias.parietal
                });
            }
        },
        injectRegion: (target, intensity = 1.0, duration = 1.0) => {
            player.executeEvent({ type: 'stimulus', target: target, intensity: intensity, duration: duration });
            // Smooth visual feedback for explicit injections
            if (player.renderer && player.renderer.params) {
                const baseSparkle = player.renderer.params.sparkle || 0;
                const baseFlow = player.renderer.params.flowSpeed || 4.0;

                player.startLerp({ key: 'sparkle', value: Math.min(1.0, baseSparkle + (0.15 * intensity)), duration: 0.2, ease: 'quadOut' });
                player.startLerp({ key: 'flowSpeed', value: baseFlow + (1.0 * intensity), duration: 0.2, ease: 'quadOut' });

                player.startLerp({ key: 'sparkle', value: baseSparkle, duration: duration, ease: 'sineInOut', delay: 0.2 });
                player.startLerp({ key: 'flowSpeed', value: baseFlow, duration: duration, ease: 'sineInOut', delay: 0.2 });
            }
        },
        paintEnable: (opts = {}) => player.executeEvent({ type: 'paint_enable', ...opts }),
        paintDisable: () => player.executeEvent({ type: 'paint_disable' }),
        paintSnapshot: (label) => player.executeEvent({ type: 'paint_snapshot', label }),
        paintRestore: (indexOrLabel) => player.executeEvent({ type: 'paint_snapshot', restore: indexOrLabel }),
        get isPlaying() { return player.isPlaying; },
        get elapsedTime() { return player.elapsedTime; },
        _player: player
    };
}
