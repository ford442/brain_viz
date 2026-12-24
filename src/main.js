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
import { mountControlsShell, initTabSwitching, setupLegendPanel, setupOverlays, setupRoutineTransport, setupNeuromodulatorPanel, setupPathwayPanel, setupClipmapPanel, setupGpuDiagnosticsPanel } from './ui-panels.js';
import { setupModeSelector } from './ui-mode-selector.js';
import { collectInputsAndLabels } from './main-dom.js';
import { setupRendererBackend } from './main-renderer-setup.js';
import { setupRoutineEngine } from './main-routine-engine.js';
import { setupPaintIntegration } from './main-paint-integration.js';
import { setupSynaptiXIntegration } from './main-synaptix-integration.js';
import { loadFeatures } from './main-features.js';
import { InferenceEngine } from './inference-engine.js';
import { preloadBrainRenderer } from './brain-renderer-factory.js';
import { installErrorBoundary, watchForErrors, showStartFailedCard } from './error-boundary.js';
import { startMainUpdateLoop } from './main-update-loop.js';
import { announceBuild } from './build-info.js';
import { showErrorCard } from './ui/error-card.js';
import { setupPanelLayout, makeSectionHeadersAccessible, showRendererBadge } from './ui/panel-layout.js';
import { beginLoading, endLoading, leaveBootPosition } from './ui/loading-status.js';
import { statusStack } from './ui/toast.js';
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
    makeSectionHeadersAccessible();
    setupPanelLayout();
    statusStack();

    const canvas = document.getElementById('canvas');
    const filterOverlay = new FilterUIOverlay(canvas);
    if (!canvas) return; // Safety guard
    const { inputs, labels } = collectInputsAndLabels();

    try {
        beginLoading('gpu', 'Starting the renderer…');
        const { renderer, rendererInfo } = await setupRendererBackend(canvas);
        endLoading('gpu');
        showRendererBadge(rendererInfo);
        const modeSelector = setupModeSelector(renderer);

        // Initialize Routine Engine subsystems (RoutinePlayer, AudioReactor).
        // Safely injected without breaking existing renderer initialization flow.
        const { player, audioReactor } = setupRoutineEngine(renderer, modeSelector);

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
            // Same markup as the panel's own sections, first after the heading.
            const section = document.createElement('div');
            section.className = 'legend-section';
            const heading = document.createElement('div');
            heading.className = 'legend-section-title';
            heading.textContent = 'Modes & Demos';
            const row = document.createElement('div');
            row.className = 'legend-row';
            for (const [key, label] of HOTKEY_LEGEND) {
                const item = document.createElement('div');
                item.className = 'legend-item';
                const k = document.createElement('span');
                k.className = 'legend-key';
                k.textContent = key;
                const l = document.createElement('span');
                l.textContent = label;
                item.append(k, l);
                row.appendChild(item);
            }
            section.append(heading, row);
            legendPanel.querySelector('h3')?.after(section);
        }

        if (player) {
            setupOverlays(player, filterOverlay, inputs, labels);
        }
        const controls = document.getElementById('controls');
        // Panels whose code arrives after the first frame keep their place in #controls.
        const slot = () => {
            const el = document.createElement('div');
            controls.appendChild(el);
            return el;
        };
        const slots = { sonification: slot(), reactivity: slot() };
        const transport = setupRoutineTransport(player, controls);
        slots.gallery = transport.gallerySlot;

        // Synthetic until AI dreaming is used: that is what fetches the model.
        const inferenceEngine = new InferenceEngine();
        const aiPromptRef = { value: 'visual cortex resonance prompt' };

        const { synaptixEngine, tensorPlayer } = setupSynaptiXIntegration(
            renderer, player, controls, inputs, labels, inferenceEngine, aiPromptRef, rendererInfo
        );

        setupNeuromodulatorPanel(renderer, controls);
        setupPathwayPanel(renderer, player, modeSelector);
        setupClipmapPanel(renderer);
        setupGpuDiagnosticsPanel(renderer);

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

        const features = {};
        startMainUpdateLoop({
            renderer, player, inputs, labels, tensorPlayer, synaptixEngine, inferenceEngine,
            audioReactor, transport, directorLabels, modeSelector, aiPromptRef, features,
        });

        renderer.start();
        console.log('Renderer started');
        leaveBootPosition();
        // Initialised is not rendering: replace a silently blank canvas with the error card.
        watchRenderHealth(renderer);
        watchForErrors(renderer);

        // The brain is on screen; now fetch everything that did not hold it up.
        const featuresReady = loadFeatures({ renderer, player, audioReactor, synaptixEngine, tensorPlayer, slots }, features);
        if (window.visualizerAPI) window.visualizerAPI.featuresReady = featuresReady;
        const { failed } = await featuresReady;
        document.documentElement.dataset.nwFeatures = failed.length ? `failed:${failed.join(',')}` : 'ready';
    } catch (error) {
        // The raw error stays in the console; the card says what to do about it.
        console.error('Failed to initialize:', error);
        endLoading('gpu');
        if (error?.name !== 'NoRendererError') {
            showStartFailedCard();
            return;
        }
        showErrorCard({
            title: 'Neural Interface Offline — No Supported Renderer',
            message: 'Neuro-Weaver needs WebGPU (Chrome or Edge 113+) or WebGL2, and this browser could not start either. '
                + 'Update the browser, or turn on hardware acceleration in its settings, then reload.',
            actions: [{ id: 'reload', label: 'Reload', onClick: () => window.location.reload() }],
            reason: 'no-renderer',
        });
    }
}

installErrorBoundary();
preloadBrainRenderer();
announceBuild();
init();
