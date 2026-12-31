// @ts-check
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
import { appWindow } from './app-window.js';
import { registerFieldSignals } from './telemetry/field-signals.js';

/** @typedef {Pick<import('./app-context.js').AppContext, 'renderer'|'player'|'audioReactor'|'synaptixEngine'>} LiveInputApp */

/**
 * The bus and its Live tab, as src/main-features.js loads them.
 * @param {LiveInputApp} app
 * @param {import('./bci/bci-session.js').BCISession|null} bciSession
 */
export function setupLiveInput(app, bciSession) {
    const bus = setupLiveInputIntegration(app, bciSession);
    const panel = setupLiveInputPanel(bus);
    return Object.assign(bus, {
        dispose: () => {
            panel.dispose();
            bus.close();
        },
    });
}

/**
 * @param {LiveInputApp} app
 * @param {import('./bci/bci-session.js').BCISession|null} bciSession
 */
export function setupLiveInputIntegration({ renderer, player, audioReactor, synaptixEngine }, bciSession) {
    const bus = new LiveInputBus(renderer);
    bus.deviceSources = { midi: new LiveMidiSource(), hr: new LiveHrSource() };
    /** @type {WebSocket[]} */
    const sockets = [];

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
            /** @type {Record<string, number>} */
            const values = {};
            for (const [key, metric] of Object.entries(TRAINING_METRICS)) {
                values[key] = metric.sample(trainingCtx);
            }
            return values;
        },
    });

    // Sources: the field's own region statistics (field.<region>.<stat>).
    registerFieldSignals(bus, renderer, player);

    // Source: Webcam emotion (mock). Provides real-time emotion features like 'stress' and 'calm'
    // to allow for adaptive routines branching on these signals.

    // Source: Webcam emotion. Provides real-time emotion features like 'stress' and 'calm'
    // to allow for adaptive routines branching on these signals.
    bus.registerSource('webcam', {
        hz: 10,
        features: ['stress', 'calm'],
        sample: () => {
            // Read from a real external feed if available, otherwise mock it
            if (appWindow.latestWebcamEmotion) {
                return appWindow.latestWebcamEmotion;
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
    /** @type {Record<string, number>} */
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
            sockets.push(ws);
            ws.onerror = (e) => {
                if (e && e.preventDefault) e.preventDefault();
            };

            ws.onmessage = (event) => {
                try {
                    const data = JSON.parse(event.data);
                    if (data && data.channels && typeof data.channels === 'object' && !Array.isArray(data.channels)) {
                        /** @type {Record<string, number>} */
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
                            const external = bus.sources.get('external');
                            if (external) external.features = [...externalFeatures];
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
    /** @type {Record<string, unknown>} */
    let latestRoomData = {};

    if (roomUrl) {
        try {
            const ws = new WebSocket(roomUrl);
            sockets.push(ws);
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
    appWindow.__liveInputDebug = { bus };

    return Object.assign(bus, {
        /** Close the bridge sockets and release any connected device. */
        close: () => {
            bus.enabled = false; // the frame task still ticks it; not saved
            for (const socket of sockets.splice(0)) socket.close?.();
            for (const source of Object.values(bus.deviceSources)) source.disconnect();
            if (player.liveInputBus === bus) player.liveInputBus = null;
        },
    });
}
