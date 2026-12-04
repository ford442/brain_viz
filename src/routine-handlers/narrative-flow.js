// @ts-check
// [Neuro-Weaver] Narrative, flow-control and multi-step routine events.
// Single-envelope effects (oxytocin, neuroplasticity, memory formation, …)
// are phenomenon presets in src/phenomena/presets/.
import { withDefaults, emitText, randomRegion } from './helpers.js';

/**
 * @param {import('../routine-registry.js').HandlerRegistry} handlers
 * @param {any} player
 */
export function registerNarrativeFlowHandlers(handlers, player) {

    // [Phase 2.5] Circadian Rhythm Simulation
    handlers.set('circadian_rhythm', (evt) => {
        const duration = evt.duration || 10.0;

        const segment = duration / 4;

        player.startLerp({ key: 'ambientLight', path: [0.1, 0.4], duration: segment, ease: 'sineInOut' });
        player.startLerp({ key: 'dirIntensity', path: [0.2, 1.0], duration: segment, ease: 'sineInOut' });
        player.startLerp({ key: 'colorShift', path: [-0.5, 0.2], duration: segment, ease: 'sineInOut' });
        player.startLerp({ key: 'flowSpeed', path: [1.0, 4.0], duration: segment, ease: 'sineInOut' });

        const PHASES = [
            // [ambientLight, dirIntensity, colorShift, flowSpeed] for midday, evening, night
            [0.2, 0.5, 0.8, 2.0],
            [0.05, 0.1, -0.8, 0.5],
            [0.2, 0.5, 0.0, 2.0],
        ];
        const keys = ['ambientLight', 'dirIntensity', 'colorShift', 'flowSpeed'];
        player.scheduleEvents(PHASES.flatMap((values, i) => keys.map((key, k) => (
            { time: segment * (i + 1), type: 'lerp', key, value: values[k], duration: segment, ease: 'sineInOut' }
        ))));
    });



    handlers.set('flashback', (evt) => {
        const intensity = evt.intensity || 1.0;
        const message = evt.message || 'MEMORY FLASHBACK';

        player.executeEvent({ type: 'text', message: message, duration: 0.5 });
        player.executeEvent({ type: 'style', value: 1 }); // Cyber / Wireframe
        player.executeEvent({ type: 'cinematic', aberration: intensity * 2.0, grain: intensity * 1.5 });
        player.executeEvent({ type: 'shake', intensity: intensity * 0.2 });

        // Rapid stimuli
        const regions = Object.keys(player.regions);
        if (regions.length > 0) {
            const target = regions[Math.floor(Math.random() * regions.length)];
            player.executeEvent({ type: 'stimulus', target: target, intensity: intensity * 3.0 });
        }

        // Restore after short duration
        player.after(0.5, () => {
            player.executeEvent({ type: 'style', value: 0 }); // Restore default style
            player.executeEvent({ type: 'cinematic', aberration: 0.0, grain: 0.0 });
            player.executeEvent({ type: 'shake', intensity: 0.0 });
        }, { cleanup: true });
    });

    // [Phase 2] Default Mode Network (DMN)
    handlers.set('dmn', (evt) => {
        const intensity = evt.intensity || 1.0;
        const duration = evt.duration || 5.0;

        // Instantly apply color shift and start low frequency hum, smooth flow
        player.renderer.setParams({
            colorShift: -0.2 * intensity
        });

        player.startLerp({ key: 'frequency', value: 0.5 * intensity, duration: duration * 0.5, ease: 'sineInOut' });
        player.startLerp({ key: 'amplitude', value: 0.2 * intensity, duration: duration * 0.5, ease: 'sineInOut' });
        player.startLerp({ key: 'flowSpeed', value: 0.3 * intensity, duration: duration * 0.5, ease: 'sineInOut' });

        player.scheduleEvents([
            { time: duration, type: 'lerp', key: 'frequency', value: 1.0, duration: duration * 0.5, ease: 'sineInOut' },
            { time: duration, type: 'lerp', key: 'amplitude', value: 1.0, duration: duration * 0.5, ease: 'sineInOut' },
            { time: duration, type: 'lerp', key: 'flowSpeed', value: 1.0, duration: duration * 0.5, ease: 'sineInOut' },
            { time: duration, type: 'lerp', key: 'colorShift', value: 0.0, duration: duration * 0.5, ease: 'sineInOut' },
        ]);
    });
    // [Phase 28] DMN to TPN Transition Handoff
    handlers.set('dmn_to_tpn', (evt) => {
        const intensity = evt.intensity || 1.0;
        const duration = evt.duration || 3.0;
        const phase = evt.phase || 'engage'; // 'engage' or 'release'
        const ease = evt.ease || 'sineInOut';

        if (phase === 'engage') {
            // Fade out DMN hum, increase focus parameters
            player.startLerp({ key: 'frequency', value: 8.0 * intensity, duration: duration, ease: ease });
            player.startLerp({ key: 'amplitude', value: 1.5 * intensity, duration: duration, ease: ease });
            player.startLerp({ key: 'flowSpeed', value: 6.0 * intensity, duration: duration, ease: ease });
            player.startLerp({ key: 'colorShift', value: 0.5 * intensity, duration: duration, ease: ease });
            player.startLerp({ key: 'sparkle', value: 0.8 * intensity, duration: duration, ease: ease });

            // Light up Task-Positive regions (Dorsal Attention Network proxy)
            player.executeEvent({ type: 'stimulus', target: 'frontal', intensity: 2.0 * intensity, duration: duration });
            player.executeEvent({ type: 'stimulus', target: 'parietal', intensity: 2.0 * intensity, duration: duration });
        } else if (phase === 'release') {
            // Revert back to DMN idle state
            player.startLerp({ key: 'frequency', value: 0.5 * intensity, duration: duration, ease: ease });
            player.startLerp({ key: 'amplitude', value: 0.2 * intensity, duration: duration, ease: ease });
            player.startLerp({ key: 'flowSpeed', value: 0.3 * intensity, duration: duration, ease: ease });
            player.startLerp({ key: 'colorShift', value: -0.2 * intensity, duration: duration, ease: ease });
            player.startLerp({ key: 'sparkle', value: 0.0, duration: duration, ease: ease });
        }
    });



    // [Phase 2] Dynamic Time Dilation
    handlers.set('speed', (evt) => {
        if (evt.duration) {
            player.startLerp({
                key: 'playbackSpeed',
                value: evt.value,
                duration: evt.duration,
                ease: evt.ease || 'linear'
            });
        } else {
            player.setPlaybackSpeed(evt.value);
            player.emitEvent({ type: 'speed', value: evt.value });
        }
    });

    // Text (No-op in engine, handled by UI listener)
    handlers.set('text', () => {});

    // [Phase 2] CSS Filters (Handled by UI)
    handlers.set('cssFilter', () => {}); // Emits event, handled by UI

    // [Phase 2] Interactive Visual Overlays
    handlers.set('overlay', () => {}); // Emits event, handled by UI

    // [Phase 2] Interactive Neuro-Storytelling (Choices)
    handlers.set('choice', (evt) => {
        // Emits event, handled by UI. UI will render buttons and handle logic.
        // We just pause here to wait for user input.
        if (evt.choices && evt.choices.length > 0) {
            player.pause();
            console.log("[Routine] Execution paused, waiting for user choice.");
        } else {
            console.warn("[Routine] Choice event lacks 'choices' array.");
        }
    });

    // Call (Sub-routine expansion happens at load time, runtime calls are warnings)
    handlers.set('call', (evt) => {
        console.warn("[Routine] Unexpanded 'call' event encountered at runtime:", evt);
    });

    // [Phase 2] Branching/Conditional Routines
    handlers.set('branch', (evt) => {
        let result = false;
        if (typeof evt.condition === 'function') {
            result = evt.condition();
        } else if (typeof evt.condition === 'string' && evt.condition === 'Math.random() > 0.5') {
            // Hardcode logic for JSON safe functions if needed
            result = Math.random() > 0.5;
        } else if (typeof evt.condition === 'string' && evt.condition.startsWith('state.')) {
            const key = evt.condition.substring(6);
            result = !!player.state[key];
        } else if (typeof evt.condition === 'string' && evt.condition.trim().startsWith('live.') && player.liveInputBus) {
            result = player.liveInputBus.evaluateCondition(evt.condition);
        } else {
            result = !!evt.condition;
        }

        const target = result ? evt.trueBranch : evt.falseBranch;
        if (target) {
            if (player.subRoutines[target]) {
                console.log(`[Routine] Branch evaluated to ${result}. Jumping to: ${target}`);
                player.playNow(player.subRoutines[target]);
            } else {
                console.warn(`[Routine] Branch target '${target}' not found in subRoutines.`);
            }
        }
    });

    handlers.set('state', (evt) => {
        if (evt.key !== undefined && evt.value !== undefined) {
            player.state[evt.key] = evt.value;
            console.log(`[Routine] State updated: ${evt.key} = ${evt.value}`);
        }
    });

    // [Phase 2] Event Synchronization (Wait/Signal)
    handlers.set('wait', (evt) => {
        if (evt.signal) {
            player.waitingForSignal = evt.signal;
            console.log(`[Routine] Paused execution, waiting for signal: '${evt.signal}'`);
        } else {
            console.warn("[Routine] Wait event requires a 'signal' property.");
        }
    });

    handlers.set('signal', (evt) => {
        if (evt.signal) {
            player.triggerSignal(evt.signal);
        }
    });

    // [Phase 2] Routine Variables/Math
    handlers.set('math', (evt) => {
        if (evt.target === undefined || evt.var1 === undefined) {
            console.warn("[Routine] Math event requires target and var1");
            return;
        }

        let val1 = evt.var1;
        if (typeof evt.var1 === 'string' && evt.var1.startsWith('state.')) {
            val1 = player.state[evt.var1.substring(6)] || 0;
        }

        let val2 = evt.var2 !== undefined ? evt.var2 : 0;
        if (typeof evt.var2 === 'string' && evt.var2.startsWith('state.')) {
            val2 = player.state[evt.var2.substring(6)] || 0;
        }

        let result = 0;
        switch (evt.operator) {
            case 'add': result = val1 + val2; break;
            case 'sub': result = val1 - val2; break;
            case 'mul': result = val1 * val2; break;
            case 'div': result = val2 !== 0 ? val1 / val2 : 0; break;
            case 'mod': result = val2 !== 0 ? val1 % val2 : 0; break;
            default:
                console.warn(`[Routine] Unknown math operator: ${evt.operator}`);
                result = val1;
        }

        if (typeof evt.target === 'string' && evt.target.startsWith('state.')) {
            const stateKey = evt.target.substring(6);
            player.state[stateKey] = result;
            console.log(`[Routine] Math executed: ${evt.var1} ${evt.operator} ${evt.var2} = ${result}. Stored in state.${stateKey}`);
        } else {
             console.warn("[Routine] Math target must be a state variable (e.g., 'state.myVar')");
        }
    });



    // [Phase 10] Auditory Hallucinations
    handlers.set('auditory_hallucination', (evt) => {
        const flashes = evt.flashes || 10;
        const duration = evt.duration || 2.0;
        const intensity = evt.intensity || 2.0;

        const events = [];
        for (let i = 0; i < flashes; i++) {
            // A random point roughly around a temporal lobe
            const x = (Math.random() > 0.5 ? 1 : -1) * (0.5 + Math.random() * 0.3);
            const y = -0.2 + Math.random() * 0.4;
            const z = -0.3 + Math.random() * 0.6;
            events.push({
                time: Math.random() * duration,
                type: 'stimulus',
                target: [x, y, z],
                intensity: intensity * (0.5 + Math.random() * 0.5),
            });
        }
        player.scheduleEvents(events);
    });

    handlers.set('collaborative_brain_storming', (evt) => {
        const { intensity, duration } = withDefaults(evt, { duration: 5.0 });
        if (randomRegion(player)) {
            const events = [];
            for (let i = 0; i < Math.floor(duration * 2); i++) {
                events.push({ time: Math.random() * duration, type: 'stimulus', target: randomRegion(player), intensity: intensity * 1.5 });
            }
            player.scheduleEvents(events);
        }
        player.startLerp({ key: 'flowSpeed', value: 8.0 * intensity, duration: 2.0, ease: 'quadOut' });
        player.startLerp({ key: 'flowSpeed', value: 4.0, duration, ease: 'quadIn', delay: 2.0 });
        emitText(player, evt, duration);
    });

    // [Phase 14] Synchronized Firing Patterns
    handlers.set('sync_burst', (evt) => {
        const duration = evt.duration || 5.0;
        const intensity = evt.intensity || 1.5;
        const rate = evt.rate || 0.5; // seconds per pulse
        const numPulses = Math.floor(duration / rate);

        // Track continuous synchronized firing occurrences for plasticity
        player.state.syncBurstCount = (player.state.syncBurstCount || 0) + 1;
        if (player.state.syncBurstCount > 3) {
            console.log("[Routine] Continuous synchronized firing detected. Triggering dynamic network topology shift.");
            const plasticityIntensity = Math.min(2.0, (player.state.syncBurstCount - 3) * 0.5);
            player.executeEvent({ type: 'dynamic_topology', intensity: plasticityIntensity, duration: 4.0, message: "Long-term structural plasticity triggered..." });
        }

        const regions = Object.keys(player.regions);
        if (regions.length > 0) {
            const events = [];
            for (let i = 0; i < numPulses; i++) {
                const t = i * rate;
                // Stimulate all regions simultaneously
                for (const region of regions) {
                    events.push({ time: t, type: 'stimulus', target: region, intensity });
                }
                events.push({ time: t, type: 'lerp', key: 'amplitude', value: 1.5 * intensity, duration: rate * 0.4, ease: 'quadOut' });
                events.push({ time: t + (rate * 0.4), type: 'lerp', key: 'amplitude', value: 0.5, duration: rate * 0.6, ease: 'quadIn' });
            }
            player.scheduleEvents(events);
        }
    });

    // Spatial memory retrieval: breadcrumbs (spatialMemory) rise over the
    // first 20% of the duration (seconds), then fade.
    handlers.set('spatial_memory_retrieval', (evt) => {
        const intensity = evt.intensity || 1.0;
        const duration = evt.duration || 3.0;
        player.renderer.setParams({ spatialMemory: 0.0 });
        player.startLerp({ key: 'spatialMemory', value: intensity, duration: duration * 0.2, ease: 'sineOut' });
        player.startLerp({ key: 'spatialMemory', value: 0.0, duration: duration * 0.8, ease: 'sineIn', delay: duration * 0.2 });
    });

    handlers.set('spatial_memory', (evt) => {
        const duration = evt.duration || 4.0;
        const intensity = evt.intensity !== undefined ? evt.intensity : 1.0;

        // Reverse flow speed and trigger spatial memory breadcrumbs
        player.startLerp({ key: 'spatialMemory', value: intensity, duration: duration, ease: 'sineInOut' });
        if (intensity > 0) { player.startLerp({ key: 'flowSpeed', value: -1.5 * intensity, duration: duration, ease: 'sineInOut' }); } else { player.startLerp({ key: 'flowSpeed', value: 1.0, duration: duration, ease: 'sineInOut' }); }

        if (evt.message) {
            player.executeEvent({ type: 'text', message: evt.message, duration: duration });
        }
    });

    // Eureka moment: gamma resonance and a burst of sparkle.
    handlers.set('eureka_moment', (evt) => {
        const { intensity, duration, ease } = withDefaults(evt, { duration: 5.0, ease: 'sineInOut' });
        player.executeEvent({ type: 'brainwave_resonance', band: 'gamma', intensity: intensity * 1.5, duration });
        player.startLerp({ key: 'sparkle', value: 2.5 * intensity, duration, ease });
        emitText(player, evt, duration);
    });
}
