// @ts-nocheck — checkJs backlog; see the comment in jsconfig.json before removing.
/**
 * @file Main application entry point for Neuro-Weaver.
 * Initializes the renderer, UI components, and the Routine Engine.
 *
 * Architectural Features Integrated:
 * - RoutinePlayer Sequencer Integration
 * - Interactive Timeline Controls
 * - Camera Coordinates Mapping
 * - WebGPU Graceful Fallback Checks
 */

import { FilterUIOverlay, initUIControls, initDirectorTools, initTooltips, initRangeTooltips } from './ui-utils.js';
import { mountControlsShell, initTabSwitching, setupLegendPanel, setupOverlays, setupRoutineTransport, setupBciPanel, setupXrPanel, setupNeuromodulatorPanel, setupSessionPanel, setupPathwayPanel, setupLiveInputPanel, setupClipmapPanel, setupGpuDiagnosticsPanel, setupExchangePanel } from './ui-panels.js';
import { setupModeSelector } from './ui-mode-selector.js';
import { collectInputsAndLabels } from './main-dom.js';
import { setupRendererBackend } from './main-renderer-setup.js';
import { setupRoutineEngine } from './main-routine-engine.js';
import { setupPaintIntegration } from './main-paint-integration.js';
import { setupSonificationIntegration } from './main-sonification-integration.js';
import { setupReactivityIntegration } from './main-reactivity-integration.js';
import { setupSynaptiXIntegration } from './main-synaptix-integration.js';
import { setupTrainingIntegration } from './main-training-integration.js';
import { setupLiveInputIntegration } from './main-live-input-integration.js';
import { startMainUpdateLoop } from './main-update-loop.js';
import { announceBuild } from './build-info.js';
import { showErrorCard } from './ui/error-card.js';
import { watchRenderHealth } from './render-watchdog.js';

let isInitialized = false;

async function init() {
    if (isInitialized) return; // Safety: Prevent multiple initializations
    if (!window || !document) return; // Safety guard
    // Safety check for critical DOM elements before proceeding
    if (!document.getElementById('canvas')) {
        console.error('Canvas element not found. Initialization aborted.');
        return;
    }
    isInitialized = true;
    if (window.RoutinePlayerInstance) { console.warn('RoutinePlayer already initialized.'); }
    // Initializing UI and backend connections
    mountControlsShell();
    initTabSwitching();

    const canvas = document.getElementById('canvas');
    const filterOverlay = new FilterUIOverlay(canvas);
    if (!canvas) return; // Safety guard
    const { inputs, labels } = collectInputsAndLabels();

    try {
        const { renderer, rendererInfo } = await setupRendererBackend(canvas);
        const modeSelector = setupModeSelector(renderer);

        // Initialize Routine Engine subsystems (RoutinePlayer, AudioReactor).
        // Safely injected without breaking existing renderer initialization flow.
        const { player, audioReactor } = setupRoutineEngine(renderer, canvas, modeSelector, rendererInfo);

        if (player) {
            console.log('[Routine Engine] RoutinePlayer sequencer initialized successfully.');
        } else {
            console.warn('[Routine Engine] RoutinePlayer failed to initialize.');
        }
        const paintController = setupPaintIntegration(renderer, canvas, player);

        setupLegendPanel();
        const legendPanel = document.getElementById('legend-panel');
        if (legendPanel) {
            // Hotkeys whose mini-routine is defined in src/mini-routines/part3.js.
            const HOTKEY_LEGEND = [
                ['1-5', 'Switch Mode (Organic/Cyber/Connectome/Heatmap/SynaptiX)'],
                ['6/7/8', 'Training Demo (Calm Focus/Panic Recovery/Flow Sustain)'],
                ['M', 'Memory Fragmentation'], ['S', 'Frontal Tour (Spline)'], ['D', 'Dynamic Topology Shift'],
                ['E', 'Visual Cortex Processing'], ['G', 'Procedural Binaural Generation'],
                ['L', 'Cognitive Load'], ['I', 'Neuro-Inflammation'], ['B', 'Biofeedback Adaptive Audio'],
                ['e', 'Endorphin Rush'], ['Y', 'Cortisol Surge'], ['4', 'Serotonin Surge'],
                ['k', 'Long-Term Potentiation'], ['c', 'Cellular Senescence'], ['b', 'Collaborative Brain Storming'],
                ['U', 'Eureka Moment'], ['X', 'SynaptiX Showcase'], ['m', 'Cellular Memory'],
            ];
            const entry = document.createElement('div');
            entry.innerHTML = HOTKEY_LEGEND.map(([key, label]) => `<b>${key}</b> : ${label}`).join('<br>');
            legendPanel.appendChild(entry);
        }

        if (player) {
            setupOverlays(player, filterOverlay, inputs, labels);
        }
        const controls = document.getElementById('controls');
        const sonificationEngine = setupSonificationIntegration(renderer, player, audioReactor, controls);
        const reactivityRouter = setupReactivityIntegration(renderer, player, audioReactor, controls);
        const transport = setupRoutineTransport(player, controls);
        // Ensuring RoutineTransport logic satisfies core timing UI controls

        const { InferenceEngine } = await import('./inference-engine.js');
        const inferenceEngine = new InferenceEngine();
        const aiPromptRef = { value: 'visual cortex resonance prompt' };

        const { synaptixEngine, tensorPlayer } = setupSynaptiXIntegration(
            renderer, player, controls, inputs, labels, inferenceEngine, aiPromptRef, rendererInfo
        );

        const bciSession = setupBciPanel(renderer, controls, tensorPlayer, player);
        const sessionController = setupSessionPanel(renderer, tensorPlayer, bciSession, player, synaptixEngine);
        setupXrPanel(renderer, player);
        setupNeuromodulatorPanel(renderer, controls);
        setupPathwayPanel(renderer, player, modeSelector);
        setupClipmapPanel(renderer);
        setupGpuDiagnosticsPanel(renderer);
        setupExchangePanel(player);
        // [Personality] Persona tab + an embedding hook for the_jokesters /
        // weeks_on_fire: visualizerAPI.loadPersonality(json, 'human'|'partner').
        // Loaded as its own chunk, like the inference engine above.
        const { setupPersonalityPanel, recordsFromAnyJson } = await import('./ui-personality-panel.js');
        const personalityController = setupPersonalityPanel(renderer, synaptixEngine);
        if (window.visualizerAPI) {
            window.visualizerAPI.personality = personalityController;
            window.visualizerAPI.loadPersonality = (json, side = 'human') => {
                const { records, errors } = recordsFromAnyJson(typeof json === 'string' ? JSON.parse(json) : json);
                if (!records.length) throw new Error(errors[0] ?? '[Personality] no record');
                return side === 'partner' ? personalityController.loadPartner(records[0]) : Boolean(personalityController.loadHuman(records[0]));
            };
        }
        const trainingEngine = setupTrainingIntegration(renderer, player, audioReactor, synaptixEngine, bciSession);
        const liveInputBus = setupLiveInputIntegration(renderer, player, audioReactor, bciSession, trainingEngine, synaptixEngine);
        setupLiveInputPanel(liveInputBus);

        initUIControls(renderer, inputs, labels, paintController);

        const mainStyleDropdown = document.getElementById('style-mode');
        if (mainStyleDropdown) {
            mainStyleDropdown.addEventListener('change', () => {
                const selectedStyle = parseFloat(mainStyleDropdown.value);
                if (selectedStyle === 4.0) {
                    renderer.setParams({ frequency: 3.0, smoothing: 0.85, amplitude: 0.8 });
                    if (inputs.frequency) { inputs.frequency.value = 3.0; if (labels.frequency) labels.frequency.textContent = (3.0).toFixed(2); }
                    if (inputs.smoothing) { inputs.smoothing.value = 0.85; if (labels.smoothing) labels.smoothing.textContent = (0.85).toFixed(2); }
                    if (inputs.amplitude) { inputs.amplitude.value = 0.8; if (labels.amplitude) labels.amplitude.textContent = (0.8).toFixed(2); }
                }
                const synaptixStyle = document.getElementById('style-mode-synaptix');
                if (synaptixStyle) synaptixStyle.value = String(selectedStyle);
            });
        }

        initRangeTooltips(controls);
        initTooltips();
        const directorLabels = initDirectorTools(renderer, player);


        // Global hook for external data sonification.
        window.triggerExternalData = (feedType = 'stock_market') => {
            if (player) {
                player.executeEvent({ type: 'external_data', feedType: feedType, duration: 10.0 });
            }
        };

        startMainUpdateLoop(renderer
, player, inputs, labels, tensorPlayer, synaptixEngine,
            inferenceEngine, audioReactor, transport, directorLabels, modeSelector, aiPromptRef, trainingEngine, sessionController, sonificationEngine, reactivityRouter, liveInputBus, personalityController);

        // Ensure InferenceEngine is valid before initialization
        if (inferenceEngine) {
            await inferenceEngine.initialize();
            const liveSourceStatus = document.getElementById('live-source-status');
            if (liveSourceStatus) liveSourceStatus.textContent = `status: ${inferenceEngine.status}`;
        }

        renderer.start();
        console.log('Renderer started');
        // Initialised is not rendering: replace a silently blank canvas with the error card.
        watchRenderHealth(renderer);
    } catch (error) {
        console.error('Failed to initialize:', error);
        const noRenderer = error?.name === 'NoRendererError';
        showErrorCard(noRenderer ? {
            title: 'Neural Interface Offline — No Supported Renderer',
            message: `Neuro-Weaver needs WebGPU (Chrome/Edge 113+) or WebGL2. ${error.message}`,
            reason: 'no-renderer',
        } : {
            title: 'Neural Interface Failed to Start',
            message: `Something went wrong while starting Neuro-Weaver: ${error?.message ?? error}. Reloading the page may help.`,
            actions: [{ id: 'reload', label: 'Reload', onClick: () => window.location.reload() }],
            reason: 'init-failed',
        });
    }
}

announceBuild();
init();
