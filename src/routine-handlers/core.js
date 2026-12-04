// @ts-check
// [Neuro-Weaver] Core routine events: stimulus, params, lerps, style, TMS,
// lesions, pathways. Pure "lerp these params" effects are phenomenon presets
// (src/phenomena/presets/), not handlers.
import { withDefaults, emitText, resolveTarget } from './helpers.js';

/**
 * @param {import('../routine-registry.js').HandlerRegistry} handlers
 * @param {any} player
 */
export function registerCoreHandlers(handlers, player) {
    handlers.set('stimulus', (evt) => {
        const coords = resolveTarget(player, evt.target);
        const intensity = evt.intensity || 1.0;
        const duration = evt.duration || 0.0;
        player.renderer.injectStimulus(coords[0], coords[1], coords[2], intensity, duration);

        // [Phase 3] Temporary boost to respiration rate on strong stimuli
        if (intensity > 0.5 && player.state.respirationRate !== undefined) {
            // Cap the max respiration rate boost from visual stimuli to 2.5
            player.state.respirationRate = Math.min(2.5, player.state.respirationRate + (intensity * 0.2));
        }
    });

    // Style Change (instant snap)
    handlers.set('style', (evt) => {
        player.renderer.setParams({ style: evt.value });
    });

    // Mode Transition (animated cross-fade via style lerp)
    handlers.set('mode-transition', (evt) => {
        player.startLerp({
            key: 'style',
            value: evt.toMode,
            duration: evt.duration !== undefined ? evt.duration : 1.5,
            ease: evt.ease || 'sineInOut'
        });
    });

    // Parameter Update
    handlers.set('param', (evt) => {
        player.renderer.setParams({ [evt.key]: evt.value });
    });

    // Lerp Transition
    handlers.set('lerp', (evt) => {
        player.startLerp(evt);
    });

    // `lerp` with targetParam/targetValue field names (kept for existing routines).
    handlers.set('parameter_interpolation', (evt) => {
        if (evt.targetParam && evt.targetValue !== undefined) {
            player.startLerp({
                key: evt.targetParam,
                value: evt.targetValue,
                duration: evt.duration || 1.0,
                ease: evt.ease || 'sineInOut'
            });
        }
    });

    // [Phase 7] Depth-of-field focus distance (instant).
    handlers.set('focus', (evt) => {
        player.renderer.setParams({ focus: evt.value });
    });

    handlers.set('calm', () => {
        player.renderer.calmState();
    });

    handlers.set('reset', () => {
        player.renderer.resetActivity();
    });

    // [Phase 2] Cognitive Stress Distortion
    handlers.set('stress', (evt) => {
        const intensity = evt.intensity !== undefined ? evt.intensity : 1.0;
        if (evt.duration) {
            player.startLerp({ key: 'stress', value: intensity, duration: evt.duration, ease: evt.ease || 'linear' });
        } else {
            player.renderer.setParams({ stress: intensity });
        }
    });

    // [Phase 17] TMS Spatial Distortions (alias: apply_tms)
    handlers.set('tms_distortion', (evt) => {
        const coords = resolveTarget(player, evt.target);
        const intensity = evt.intensity !== undefined ? evt.intensity : 1.2;
        const radius = evt.radius !== undefined ? evt.radius : 0.28;
        const durationMs = evt.duration !== undefined ? evt.duration * 1000 : 650; // renderer takes ms
        player.renderer.triggerTMS(coords, intensity, radius, durationMs);
    });

    handlers.set('dynamic_weather', (evt) => {
        const { intensity, duration, ease } = withDefaults(evt, { duration: 5.0, ease: 'sineInOut' });
        player.startLerp({ key: 'fogDensity', value: 0.1 * intensity, duration, ease });
        player.startLerp({ key: 'dirIntensity', value: 0.2 + (0.5 * (1.0 / intensity)), duration, ease });
        player.startLerp({ key: 'ambientLight', value: 0.05 + (0.1 * (1.0 / intensity)), duration, ease });
        emitText(player, evt, duration);
    });

    handlers.set('stroke_lesion', (evt) => {
        let coords = resolveTarget(player, evt.target);
        if (evt.target?.pathway && evt.target?.edge) {
            const edge = player.renderer.getPathwayState?.().edges.find((candidate) => candidate.id === evt.target.edge);
            if (edge?.selections?.length) coords = edge.selections[0].samplePosition;
        }
        const intensity = evt.intensity !== undefined ? evt.intensity : 1.0;
        const radius = evt.radius !== undefined ? evt.radius : 0.5;
        const duration = evt.duration || 5.0;
        player.renderer.triggerLesion(coords, radius);
        player.startLerp({ key: 'lesionActive', value: intensity, duration, ease: 'quadOut' });
    });

    handlers.set('pathway_pulse', (evt) => {
        const duration = evt.duration !== undefined ? evt.duration : 3;
        const intensity = evt.intensity !== undefined ? evt.intensity : 1;
        player.renderer.setParams({ style: 2 });
        player.renderer.pulsePathway(evt.pathway, { duration, intensity });
    });

    handlers.set('pathway_block', (evt) => {
        const blocked = evt.blocked !== undefined ? Boolean(evt.blocked) : true;
        if (!player.renderer.setPathwayBlocked(evt.pathway, blocked)) return;
        if (blocked && Number.isFinite(evt.duration) && evt.duration > 0) {
            player.after(evt.duration, () => player.renderer.setPathwayBlocked(evt.pathway, false), { cleanup: true });
        }
    });

    // [Phase 6] Procedural Volumetric Fluid Dynamics
    handlers.set('fluid', (evt) => {
        const intensity = evt.intensity !== undefined ? evt.intensity : 1.0;
        if (evt.duration) {
            player.startLerp({ key: 'fluidActive', value: intensity, duration: evt.duration, ease: evt.ease || 'linear' });
        } else {
            player.renderer.setParams({ fluidActive: intensity });
        }
    });

    // Memory Fragmentation: cumulative distortion (aberration, grain, shake
    // build up across events; flow slows) plus a glitch. `value` is the step.
    handlers.set('memory_fragmentation', (evt) => {
        const p = player.renderer.params;
        if (!p) return;
        player.renderer.setParams({
            aberration: (p.aberration || 0) + (evt.value || 0.5),
            grain: (p.grain || 0) + (evt.value || 0.5),
            shake: (p.shake || 0) + (evt.value || 0.2),
            flowSpeed: Math.max(0.1, (p.flowSpeed || 4.0) - (evt.value || 2.0)),
        });
        player.executeEvent({ type: 'glitch', duration: evt.duration || 1.0, intensity: evt.value || 0.8 });
        emitText(player, evt, evt.duration || 2.0);
    });

    handlers.set('brainwave_resonance', (evt) => {
        const intensity = evt.intensity !== undefined ? evt.intensity : 1.0;
        const duration = evt.duration || 1.5;
        // band → [flowSpeed, amplitude, colorShift] at intensity 1
        const BANDS = {
            delta: [1.0, 2.0, 0.8],
            theta: [2.0, 1.5, 0.6],
            alpha: [4.0, 1.0, 0.4],
            beta: [8.0, 0.8, 0.2],
            gamma: [16.0, 0.5, 0.0],
        };
        const band = BANDS[evt.band || 'alpha'];
        // An unknown band keeps the unscaled baseline (4.0, 1.0, 0.0).
        const [flow, amp, color] = band ? band.map((v) => v * intensity) : [4.0, 1.0, 0.0];
        player.startLerp({ key: 'flowSpeed', value: flow, duration, ease: 'sineInOut' });
        player.startLerp({ key: 'amplitude', value: amp, duration, ease: 'sineInOut' });
        player.startLerp({ key: 'colorShift', value: color, duration, ease: 'sineInOut' });
    });
}
