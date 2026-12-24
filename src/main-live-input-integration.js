// @ts-nocheck — checkJs backlog; see the comment in jsconfig.json before removing.
// main-live-input-integration.js — [Neuro-Weaver] Wires the Live Input Bus
// (src/live-input-bus.js) to the fragments it routes: AudioReactor features,
// BCI band power, and Training Mode metrics. None of those modules are
// rewritten — each is registered as a bus *source* via a small sample()
// closure that reads its already-updated public state, so the bus adds one
// shared mapping table on top instead of a fifth one.
import { LiveInputBus } from './live-input-bus.js';
import { resampleField } from './voxel-dim.js';
import { METRICS as TRAINING_METRICS } from './training-engine.js';
import { LiveMidiSource } from './live-midi-source.js';
import { LiveHrSource } from './live-hr-source.js';
import { setupLiveInputPanel } from './ui-live-input-panel.js';

/** The bus and its Live tab, as src/main-features.js loads them. */
export function setupLiveInput(...args) {
    const bus = setupLiveInputIntegration(...args);
    setupLiveInputPanel(bus);
    return bus;
}

/**
 * @param {import('./brain-renderer.js').BrainRenderer} renderer
 * @param {import('./routine-player.js').RoutinePlayer} player
 * @param {import('./audio-reactor.js').AudioReactor} audioReactor
 * @param {import('./bci/bci-session.js').BCISession|null} bciSession
 * @param {import('./training-engine.js').TrainingEngine|null} trainingEngine
 * @param {import('./synaptix-engine.js').SynaptiXEngine|null} synaptixEngine
 */
export function setupLiveInputIntegration(renderer, player, audioReactor, bciSession, trainingEngine, synaptixEngine) {
    const bus = new LiveInputBus(renderer);
    bus.deviceSources = { midi: new LiveMidiSource(), hr: new LiveHrSource() };

    // Source: mic features. AudioReactor.update() is still called from
    // main-update-loop.js (it also drives the legacy ReactivityRouter and the
    // onset->injectStimulus hook); this source just reads the result.
    bus.registerSource('audio', {
        hz: 60,
        features: ['bass', 'energy', 'brightness', 'onset'],
        sample: () => audioReactor.getFeatures(),
    });

    // Source: EEG band power. Populated once a BCI device (or its simulation
    // fallback) has produced at least one feature frame.
    if (bciSession) {
        bus.registerSource('bci', {
            hz: 30,
            features: ['alpha', 'beta', 'gamma'],
            sample: () => bciSession.latestFeatures?.bands || {},
        });
    }

    // Source: the same simulated/live-derived metrics Training Mode courses
    // already sample each frame (src/training-engine.js METRICS). Sampling
    // here is independent of whether a course is running, so calm/alpha/flow
    // are available to the mapping matrix even outside Training Mode.
    const trainingCtx = { renderer, audioReactor, synaptixEngine, bciSession };
    bus.registerSource('training', {
        hz: 30,
        features: Object.keys(TRAINING_METRICS),
        sample: () => {
            const values = {};
            for (const [key, metric] of Object.entries(TRAINING_METRICS)) {
                values[key] = metric.sample(trainingCtx);
            }
            return values;
        },
    });

    // Source: Webcam emotion (mock). Provides real-time emotion features like 'stress' and 'calm'
    // to allow for adaptive routines branching on these signals.

    // Source: Webcam emotion. Provides real-time emotion features like 'stress' and 'calm'
    // to allow for adaptive routines branching on these signals.
    bus.registerSource('webcam', {
        hz: 10,
        features: ['stress', 'calm'],
        sample: () => {
            // Read from a real external feed if available, otherwise mock it
            if (window.latestWebcamEmotion) {
                return window.latestWebcamEmotion;
            }
            const time = performance.now() / 1000;
            const stress = (Math.sin(time * 0.5) + 1.0) / 2.0;
            return {
                stress: stress,
                calm: 1.0 - stress
            };
        }
    });
    // Neuromodulation External API
    // Connects to a generic WebSocket bridge only if requested via URL parameter
    // Expects JSON messages: { channels: { alpha: 0.4, stress: 0.8, ... } }
    let latestExternalData = Object.create(null);
    const externalFeatures = new Set(['alpha', 'beta', 'stress', 'focus']);
    bus.registerSource('external', {
        hz: 30,
        features: [...externalFeatures],
        sample: () => latestExternalData,
    });
    const params = new URLSearchParams(window.location.search);
    const externalUrl = params.get('external');

    if (externalUrl) {
        try {
            const ws = new WebSocket(externalUrl);
            ws.onerror = (e) => {
                if (e && e.preventDefault) e.preventDefault();
            };

            ws.onmessage = (event) => {
                try {
                    const data = JSON.parse(event.data);
                    if (data && data.channels && typeof data.channels === 'object' && !Array.isArray(data.channels)) {
                        const channels = Object.create(null);
                        let added = false;
                        for (const [name, value] of Object.entries(data.channels)) {
                            if (!/^[a-zA-Z][a-zA-Z0-9_]{0,63}$/.test(name) ||
                                name === 'constructor' || name === 'prototype' ||
                                typeof value !== 'number' || !Number.isFinite(value)) continue;
                            if (!externalFeatures.has(name)) {
                                if (externalFeatures.size >= 256) continue;
                                externalFeatures.add(name);
                                added = true;
                            }
                            channels[name] = value;
                        }
                        latestExternalData = channels;
                        if (added) {
                            bus.sources.get('external').features = [...externalFeatures];
                            window.dispatchEvent(new Event('live-input-features-changed'));
                        }
                    }
                } catch (err) {
                    // Ignore parse errors on external socket
                }
            };
        } catch (e) {
            // Graceful fallback if WebSocket is blocked or fails to init
        }
    }


    // Collaborative Rooms
    const roomUrl = params.get('room');
    let latestRoomData = {};

    if (roomUrl) {
        try {
            const ws = new WebSocket(roomUrl);
            ws.onerror = (e) => {
                if (e && e.preventDefault) e.preventDefault();
            };

            ws.onmessage = (event) => {
                try {
                    const data = JSON.parse(event.data);

                    if (data.type === 'stimulus' && data.payload) {
                        // Check if voxelDim matches
                        if (data.voxelDim === renderer.voxelDim) {
                             if (typeof renderer.injectStimulus === 'function') {
                                 renderer.injectStimulus(data.payload.x, data.payload.y, data.payload.z, data.payload.intensity);
                             }
                        }
                    } else if (data.type === 'tensor' || data.type === 'note') {
                        let payload = data.payload;
                        if (data.type === 'tensor' && data.voxelDim !== renderer.voxelDim) {
                             if (params.get('resample') === 'true') {
                                 payload = resampleField(payload, data.voxelDim, renderer.voxelDim);
                             } else {
                                 return; // reject mismatched dim
                             }
                        }
                        latestRoomData[data.type] = payload;
                    }

                } catch (err) {
                    // Ignore parse errors on room socket
                }
            };
        } catch (e) {
             // Graceful fallback if WebSocket fails to init
        }
    }

    bus.registerSource('room', {
        hz: 30,
        features: ['stimulus', 'tensor', 'note'],
        sample: () => latestRoomData
    });

    if (!bus.loadFromLocalStorage()) {
        bus.enabled = true;
    }

    player.liveInputBus = bus;
    window.__liveInputDebug = { bus };

    return bus;
}
