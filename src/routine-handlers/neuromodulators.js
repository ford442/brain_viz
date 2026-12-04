// @ts-check
// [Neuro-Weaver] Neuromodulator / hazard routine events that need code:
// timed sequences, random scheduling, renderer calls. Plain envelope effects
// (melatonin, serotonin, dopamine, endorphin, gaba, adrenaline, …) are
// phenomenon presets in src/phenomena/presets/.
import { withDefaults, emitText, randomRegion } from './helpers.js';

/**
 * Glitch events spread over `duration`, one per `spacing` seconds (±0.5 s
 * jitter), growing in intensity.
 * @param {number} intensity
 * @param {number} duration
 * @param {number} spacing
 */
function rampingGlitches(intensity, duration, spacing) {
    const count = Math.floor(duration / spacing);
    const events = [];
    for (let i = 1; i <= count; i++) {
        events.push({
            time: (i * spacing) + (Math.random() - 0.5),
            type: 'glitch',
            intensity: intensity * 1.5 * (i / count),
            autoRestore: true,
        });
    }
    return events;
}

/**
 * @param {import('../routine-registry.js').HandlerRegistry} handlers
 * @param {any} player
 */
export function registerNeuromodulatorsHandlers(handlers, player) {
    // [Phase 5] Cortisol Structural Decay: cortisol level, an aggressive flow
    // burst, and rapid flashing.
    handlers.set('cortisol', (evt) => {
        const { intensity, duration, ease } = withDefaults(evt, { duration: 5.0, ease: 'quadOut' });
        player.startLerp({ key: 'cortisol', value: intensity, duration, ease });
        player.startLerp({ key: 'flowSpeed', value: 4.0 + (10.0 * intensity), duration: duration * 0.3, ease: 'quadIn' });
        player.startLerp({ key: 'flowSpeed', value: 4.0, duration: duration * 0.7, ease: 'quadOut', delay: duration * 0.3 });

        const flashCount = Math.floor(intensity * 5);
        for (let i = 0; i < flashCount; i++) {
            player.after((i * 0.5) * (duration / flashCount), () => {
                player.renderer.setParams({ ambientLight: 0.8 });
                player.startLerp({ key: 'ambientLight', value: 0.2, duration: 0.3, ease: 'quadOut' });
            });
        }
        emitText(player, evt, duration);
    });

    // [Phase 2] Camera Shake
    handlers.set('shake', (evt) => {
        const intensity = evt.intensity !== undefined ? evt.intensity : 0.05;
        player.renderer.setParams({ shake: intensity });
        if (evt.duration) {
            player.startLerp({ key: 'shake', value: 0.0, duration: evt.duration, ease: evt.ease || 'quadOut' });
        }
    });

    // [Phase 2] Dynamic Lighting Control
    handlers.set('light', (evt) => {
        const fields = { ambient: 'ambientLight', dirIntensity: 'dirIntensity', dirX: 'lightDirX', dirY: 'lightDirY', dirZ: 'lightDirZ' };
        for (const [field, key] of Object.entries(fields)) {
            if (evt[field] === undefined) continue;
            if (evt.duration) player.startLerp({ key, value: evt[field], duration: evt.duration, ease: evt.ease });
            else player.renderer.setParams({ [key]: evt[field] });
        }
    });

    // [Phase 5] Glial Cell Cleanup
    handlers.set('glial_cleanup', (evt) => {
        const { intensity, duration, ease } = withDefaults(evt, { duration: 4.0, ease: 'quadOut' });
        // Cool/blue shift and slight sparkle while cleanup is active
        player.renderer.setParams({ colorShift: -0.6 * intensity, sparkle: 0.5 * intensity });
        player.executeEvent({ type: 'immune_migration', intensity: intensity * 1.2, duration });

        // Gradually reduce swelling (growth) and agitation
        player.startLerp({ key: 'growth', value: 1.0, duration, ease });
        player.startLerp({ key: 'flowSpeed', value: 4.0, duration, ease });
        player.startLerp({ key: 'colorShift', value: 0.0, duration, ease });
        player.startLerp({ key: 'sparkle', value: 0.0, duration, ease });

        // [Phase 6] Cleanup completes: debris and immune particles are released.
        player.after(duration, () => player.renderer.clearImmuneParticles?.(), { cleanup: true });
    });

    // [Phase 2] Sleep Deprivation: progressive desaturation and blur, sluggish
    // flow, and glitches that grow worse, then a fade back.
    handlers.set('sleep_deprivation', (evt) => {
        const { intensity, duration } = withDefaults(evt, { duration: 10.0 });
        player.startLerp({ key: 'colorShift', value: -0.8 * intensity, duration, ease: 'sineInOut' });
        player.startLerp({ key: 'aperture', value: 0.5 * intensity, duration, ease: 'sineInOut' });
        player.startLerp({ key: 'flowSpeed', value: 1.5, duration, ease: 'sineInOut' });

        player.scheduleEvents([
            ...rampingGlitches(intensity, duration, 2.0),
            { time: duration, type: 'lerp', key: 'colorShift', value: 0.0, duration: 3.0 },
            { time: duration, type: 'lerp', key: 'aperture', value: 0.0, duration: 3.0 },
            { time: duration, type: 'lerp', key: 'flowSpeed', value: 4.0, duration: 3.0 },
        ]);
    });

    // [Phase 6] Immune cell migration. Resolves the inflammation site (named
    // region or explicit coords; null = the renderer's last stimulus) and
    // streams leukocyte particles toward it.
    const resolveImmuneSite = (evt) => {
        if (typeof evt.target === 'string' && player.regions[evt.target]) return player.regions[evt.target];
        if (Array.isArray(evt.target) && evt.target.length >= 3) return evt.target;
        return null;
    };

    handlers.set('immune_migration', (evt) => {
        const { intensity, duration, ease } = withDefaults(evt, { duration: 4.0, ease: 'quadOut' });
        player.renderer.setParams({ immuneActivity: intensity });
        player.renderer.spawnImmuneParticles?.(resolveImmuneSite(evt), intensity);
        player.startLerp({ key: 'immuneActivity', value: 0.0, duration, ease });
    });

    // Sustained inflammatory recruitment — particles keep streaming until an
    // `immune_resolve` (or `glial_cleanup`) clears them.
    handlers.set('immune_surge', (evt) => {
        const intensity = evt.intensity !== undefined ? evt.intensity : 1.0;
        player.renderer.setParams({ immuneActivity: Math.min(1.0, intensity), colorShift: 0.4 * intensity });
        player.renderer.spawnImmuneParticles?.(resolveImmuneSite(evt), intensity);
        // A surge does not self-terminate; only ramp down if a duration is given.
        if (evt.duration > 0) {
            player.startLerp({ key: 'immuneActivity', value: 0.0, duration: evt.duration, ease: evt.ease || 'quadOut' });
        }
    });

    handlers.set('immune_resolve', (evt) => {
        const duration = evt.duration !== undefined ? evt.duration : 2.0;
        if (duration > 0) {
            player.startLerp({ key: 'immuneActivity', value: 0.0, duration, ease: evt.ease || 'quadOut' });
            player.startLerp({ key: 'colorShift', value: 0.0, duration, ease: evt.ease || 'quadOut' });
            player.after(duration, () => player.renderer.clearImmuneParticles?.(), { cleanup: true });
        } else {
            player.renderer.clearImmuneParticles?.();
        }
    });

    // [Phase 2] Histamine inflammatory response (alias: neuro_inflammation).
    handlers.set('histamine', (evt) => {
        const { intensity, duration, ease } = withDefaults(evt, { duration: 3.0, ease: 'quadOut' });
        if (evt.target) {
            player.executeEvent({ type: 'stimulus', target: evt.target, intensity: intensity * 2.0 });
        }
        player.executeEvent({ type: 'immune_migration', target: evt.target, intensity: intensity * 0.6, duration });

        // Warm/red shift, slight swelling (growth), agitation (flowSpeed), fading back.
        player.renderer.setParams({ colorShift: 0.8 * intensity, growth: 1.2 * intensity, flowSpeed: 8.0 * intensity });
        player.startLerp({ key: 'colorShift', value: 0.0, duration, ease });
        player.startLerp({ key: 'growth', value: 1.0, duration, ease });
        player.startLerp({ key: 'flowSpeed', value: 4.0, duration, ease });
    });

    // [Phase 2] Environmental Hazards
    handlers.set('electrical', (evt) => {
        const { intensity, duration } = withDefaults(evt, { duration: 1.0 });
        player.renderer.injectElectrical(intensity, duration);
    });

    handlers.set('mercury', (evt) => {
        const { intensity, duration } = withDefaults(evt, { duration: 1.0 });
        player.renderer.injectMercury(intensity, duration);
    });

    // Heavy-metal accumulation: render erosion + the §6 field clamp.
    handlers.set('heavy_metal', (evt) => {
        const value = evt.value !== undefined ? evt.value : 1.0;
        player.startLerp({ key: 'heavyMetal', value, duration: evt.duration || 2.0, ease: evt.ease || 'linear' });
    });

    // [Phase 2] Myelin Sheath Degradation: slower, weaker signals, aberration
    // and occasional severe glitches.
    handlers.set('myelin_degradation', (evt) => {
        const { intensity, duration } = withDefaults(evt, { duration: 10.0 });
        player.startLerp({ key: 'flowSpeed', value: Math.max(0.5, 4.0 - (3.0 * intensity)), duration, ease: 'sineOut' });
        player.startLerp({ key: 'amplitude', value: Math.max(0.1, 0.5 - (0.4 * intensity)), duration, ease: 'sineOut' });
        player.startLerp({ key: 'aberration', value: 1.5 * intensity, duration, ease: 'sineIn' });
        player.startLerp({ key: 'colorShift', value: -0.6 * intensity, duration, ease: 'sineInOut' });
        player.scheduleEvents(rampingGlitches(intensity, duration, 2.5));
    });

    // [Phase 2] Heartbeat: a lub-dub double pulse.
    handlers.set('heartbeat', (evt) => {
        const { intensity, duration, ease } = withDefaults(evt, { duration: 1.0, ease: 'quadOut' });
        // Lub, fading toward the dub
        player.renderer.setParams({ amplitude: 1.5 * intensity, flowSpeed: 8.0 * intensity });
        player.startLerp({ key: 'amplitude', value: 0.8, duration: duration * 0.25, ease });
        player.startLerp({ key: 'flowSpeed', value: 5.0, duration: duration * 0.25, ease });
        // Dub at 25% of the beat, then fade back over the remaining time
        player.after(duration * 0.25, () => {
            player.renderer.setParams({ amplitude: 1.8 * intensity, flowSpeed: 10.0 * intensity });
            player.startLerp({ key: 'amplitude', value: 0.5, duration: duration * 0.7, ease });
            player.startLerp({ key: 'flowSpeed', value: 4.0, duration: duration * 0.7, ease });
        });
    });

    // [Phase 2] Sensory Overload: harsh distortion plus random stimuli every
    // 0.2 s, then a 2 s recovery.
    handlers.set('sensory_overload', (evt) => {
        const { intensity, duration, ease } = withDefaults(evt, { duration: 5.0, ease: 'quadOut' });
        player.renderer.setParams({
            stress: 2.0 * intensity,
            shake: 0.15 * intensity,
            aberration: 2.0 * intensity,
            flowSpeed: 20.0 * intensity,
            colorShift: 0.8 * intensity,
        });

        const events = [];
        if (randomRegion(player)) {
            const count = Math.floor(duration / 0.2);
            for (let i = 1; i <= count; i++) {
                events.push({ time: i * 0.2, type: 'stimulus', target: randomRegion(player), intensity: intensity * 3.0 });
            }
        }
        for (const [key, value] of [['stress', 0.0], ['shake', 0.0], ['aberration', 0.0], ['flowSpeed', 4.0], ['colorShift', 0.0]]) {
            events.push({ time: duration, type: 'lerp', key, value, duration: 2.0, ease });
        }
        player.scheduleEvents(events);
    });

    // [Phase 2.5] Targeted Drug Delivery (micro-capsules bursting at a target).
    handlers.set('drug_delivery', (evt) => {
        const { intensity, duration, ease } = withDefaults(evt, { duration: 4.0, ease: 'quadOut' });
        player.executeEvent({ type: 'stimulus', target: evt.target || 'frontal', intensity: intensity * 2.0 });
        player.renderer.setParams({ sparkle: 1.5 * intensity, colorShift: 0.7 * intensity, flowSpeed: 6.0 * intensity });
        player.startLerp({ key: 'sparkle', value: 0.0, duration, ease });
        player.startLerp({ key: 'colorShift', value: 0.0, duration, ease });
        player.startLerp({ key: 'flowSpeed', value: 4.0, duration, ease });
        emitText(player, evt, duration);
    });

    // Reward interaction: a dopamine pathway pulse with trails and sparkle.
    handlers.set('reward_interaction', (evt) => {
        const { intensity, duration, ease } = withDefaults(evt, { duration: 5.0, ease: 'sineInOut' });
        player.executeEvent({ type: 'pathway_pulse', pathway: 'mesocorticolimbic-dopamine', duration, intensity: intensity * 2.0 });
        player.startLerp({ key: 'dopamineTrails', value: 1.5 * intensity, duration, ease });
        player.startLerp({ key: 'sparkle', value: 2.0 * intensity, duration, ease });
        emitText(player, evt, duration);
    });
}
