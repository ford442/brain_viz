// [Neuro-Sonification] Ambient soundscape routine events. Requires
// player.sonificationEngine (wired in src/main-sonification-integration.js) —
// handlers no-op gracefully if it isn't present (e.g. a MockRenderer-based
// test harness).
import { HEMISPHERE_X } from '../anatomy/space.js';
import { withDefaults, emitText } from './helpers.js';

export function registerSonificationHandlers(handlers, player) {
    handlers.set('sonify_enable', async (evt) => {
        if (!player.sonificationEngine) return;
        await player.sonificationEngine.start();
        if (evt.preset) player.sonificationEngine.setPreset(evt.preset);
    });

    handlers.set('sonify_disable', () => {
        player.sonificationEngine?.stop();
    });

    handlers.set('sonify_preset', (evt) => {
        if (!player.sonificationEngine || !evt.name) return;
        player.sonificationEngine.setPreset(evt.name);
    });

    handlers.set('sonify_param', (evt) => {
        if (!player.sonificationEngine || evt.key === undefined) return;
        player.sonificationEngine.setParam(evt.key, evt.value, evt.duration);
    });

    handlers.set('biofeedback_audio', (evt) => {
        if (!player.sonificationEngine) return;
        const heartRate = evt.heartRate !== undefined ? evt.heartRate : 75;
        const duration = evt.duration !== undefined ? evt.duration : 0.3;

        // Modulate generative audio based on heart rate
        const filterCutoff = heartRate * 8; // e.g., 75 -> 600Hz, 120 -> 960Hz
        const beatFreq = heartRate / 2;     // e.g., 75 -> 37.5Hz, 120 -> 60Hz

        player.sonificationEngine.setParam('filterCutoff', filterCutoff, duration);
        player.sonificationEngine.setParam('beatFreq', beatFreq, duration);
        emitText(player, evt, duration);
    });

    handlers.set('external_data_sonification', (evt) => {
        const { duration } = withDefaults(evt, { duration: 10.0 });
        const feedType = evt.feedType || 'stock_market';

        let currentValue = feedType === 'stock_market' ? 100 : 0;

        emitText(player, evt, duration);

        if (player.sonificationEngine) {
            player.sonificationEngine.setPreset('meditation');
        }

        const tickIntervalSeconds = 0.5; // seconds
        const totalTicks = Math.floor(duration / tickIntervalSeconds);

        for (let i = 0; i < totalTicks; i++) {
            player.after(i * tickIntervalSeconds, () => {
                // Generate next mock value
                if (feedType === 'stock_market') {
                    currentValue += (Math.random() - 0.45) * 5; // Slight upward trend
                } else {
                    currentValue += (Math.random() - 0.5) * 2;
                }

                // Trigger visual pulse on connectome
                player.executeEvent({
                    type: 'pathway_pulse',
                    pathway: 'mesocorticolimbic-dopamine',
                    duration: 0.5,
                    intensity: Math.min(3.0, Math.abs(currentValue) / 50)
                });

                // Sonify the value
                if (player.sonificationEngine) {
                    const cutoff = Math.max(100, Math.min(2000, 200 + currentValue * 10));
                    player.sonificationEngine.setParam('filterCutoff', cutoff, 0.2);

                    const beat = Math.max(1, Math.min(100, 10 + currentValue * 0.5));
                    player.sonificationEngine.setParam('beatFreq', beat, 0.2);
                }
            });
        }
    });

    // Procedural binaural generation (alias: binaural_target): eases the
    // soundscape's beat frequency and filter toward a brainwave band.
    handlers.set('procedural_binaural', (evt) => {
        if (!player.sonificationEngine) return;
        const target = evt.target || evt.targetWave || 'alpha';
        const { duration } = withDefaults(evt, { duration: 5.0 });
        const BANDS = {
            delta: [2.0, 400], theta: [6.0, 600], alpha: [10.0, 800], beta: [20.0, 1200], gamma: [40.0, 2000],
        };
        const [beatFreq, filterCutoff] = BANDS[target] || [10, 800];
        player.startLerp({ key: 'beatFreq', target: 'sonification', value: beatFreq, duration, ease: 'sineInOut' });
        player.startLerp({ key: 'filterCutoff', target: 'sonification', value: filterCutoff, duration, ease: 'sineInOut' });
        emitText(player, evt, duration);
    });

    handlers.set('spatial_audio_mapping', (evt) => {
        const pan = evt.pan !== undefined ? evt.pan : 0.0;
        const { intensity, duration } = withDefaults(evt, { intensity: 1.0, duration: 1.0 });

        // Which side of the head hears it, as the hemisphere that lights up.
        const side = { left: [0.8 * HEMISPHERE_X.left, 0, 0], right: [0.8 * HEMISPHERE_X.right, 0, 0] };
        if (Math.abs(pan) > 0.2) {
            player.executeEvent({ type: 'stimulus', target: pan < 0 ? side.left : side.right, intensity: intensity * Math.abs(pan), duration: duration });
        } else {
            // Center (both)
            player.executeEvent({ type: 'stimulus', target: side.left, intensity: intensity * 0.5, duration: duration });
            player.executeEvent({ type: 'stimulus', target: side.right, intensity: intensity * 0.5, duration: duration });
        }
        emitText(player, evt, duration);
    });
}
