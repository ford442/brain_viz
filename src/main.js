// @ts-check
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
import { createKeymap } from './keymap.js';
import { FrameTasks } from './frame-tasks.js';
import { appWindow } from './app-window.js';
import { collectInputsAndLabels } from './main-dom.js';
import { setupRendererBackend } from './main-renderer-setup.js';
import { setupRoutineEngine } from './main-routine-engine.js';
import { setupPaintIntegration } from './main-paint-integration.js';
import { setupSynaptiXIntegration } from './main-synaptix-integration.js';
import { loadFeatures } from './main-features.js';
import { InferenceEngine } from './inference-engine.js';
import { preloadBrainRenderer } from './brain-renderer-factory.js';
import { installErrorBoundary, watchForErrors, showStartFailedCard, showControlsFailedCard } from './error-boundary.js';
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
    if (appWindow.RoutinePlayerInstance) { console.warn('RoutinePlayer already initialized.'); }
    // Initializing UI and backend connections
    mountControlsShell();
    initTabSwitching();
    makeSectionHeadersAccessible();
    setupPanelLayout();
    statusStack();

    const canvas = /** @type {HTMLCanvasElement|null} */ (document.getElementById('canvas'));
    const controls = document.getElementById('controls');
    if (!canvas || !controls) return; // Safety guard
    const filterOverlay = new FilterUIOverlay(canvas);
    const { inputs, labels } = collectInputsAndLabels();

    try {
        beginLoading('gpu', 'Starting the renderer…');
        const { renderer, rendererInfo } = await setupRendererBackend(canvas);
        endLoading('gpu');
        showRendererBadge(rendererInfo);

        // One keyboard listener and one per-frame scheduler for the whole app.
        const keymap = createKeymap();
        keymap.attach();
        const frameTasks = new FrameTasks({ onGiveUp: showControlsFailedCard });
        const modeSelector = setupModeSelector(renderer, keymap);

        // Initialize Routine Engine subsystems (RoutinePlayer, AudioReactor).
        const { player, audioReactor } = setupRoutineEngine(renderer, keymap);
        console.log('[Routine Engine] RoutinePlayer sequencer initialized successfully.');
        const paintController = setupPaintIntegration(renderer, canvas, player);

        setupLegendPanel(keymap);
        setupOverlays(player, filterOverlay, inputs, labels);

        // Panels whose code arrives after the first frame keep their place in #controls.
        const slot = () => {
            const el = document.createElement('div');
            controls.appendChild(el);
            return el;
        };
        /** @type {Record<string, HTMLElement>} */
        const slots = { sonification: slot(), reactivity: slot() };
        const transport = setupRoutineTransport(player, controls, frameTasks);
        slots.gallery = transport.gallerySlot;

        // Synthetic until AI dreaming is used: that is what fetches the model.
        const inferenceEngine = new InferenceEngine();
        const aiPrompt = { value: 'visual cortex resonance prompt' };

        const { synaptixEngine, tensorPlayer } = setupSynaptiXIntegration({
            renderer, rendererInfo, player, controls, inputs, labels, inferenceEngine, aiPrompt,
        });

        setupNeuromodulatorPanel(renderer, controls);
        setupPathwayPanel(renderer, player, modeSelector, frameTasks);
        setupClipmapPanel(renderer, frameTasks);
        setupGpuDiagnosticsPanel(renderer, frameTasks);

        initUIControls(renderer, inputs, labels, paintController);

        const mainStyleDropdown = /** @type {HTMLSelectElement|null} */ (document.getElementById('style-mode'));
        if (mainStyleDropdown) {
            mainStyleDropdown.addEventListener('change', () => {
                const selectedStyle = parseFloat(mainStyleDropdown.value);
                if (selectedStyle === 4.0) {
                    const preset = /** @type {const} */ ({ frequency: 3.0, smoothing: 0.85, amplitude: 0.8 });
                    renderer.setParams(preset);
                    for (const key of /** @type {const} */ (['frequency', 'smoothing', 'amplitude'])) {
                        const input = inputs[key];
                        const label = labels[key];
                        if (!input) continue;
                        input.value = String(preset[key]);
                        if (label) label.textContent = preset[key].toFixed(2);
                    }
                }
                const synaptixStyle = /** @type {HTMLSelectElement|null} */ (document.getElementById('style-mode-synaptix'));
                if (synaptixStyle) synaptixStyle.value = String(selectedStyle);
            });
        }

        initRangeTooltips(controls);
        initTooltips();
        const directorLabels = initDirectorTools(renderer, player);

        // Global hook for external data sonification.
        appWindow.triggerExternalData = (feedType = 'stock_market') => {
            player.executeEvent({ type: 'external_data', feedType, duration: 10.0 });
        };

        /** @type {import('./app-context.js').AppContext} */
        const app = {
            renderer, rendererInfo, player, audioReactor, synaptixEngine, tensorPlayer, inferenceEngine, aiPrompt,
            modeSelector, keymap, frameTasks, inputs, labels, controls, slots, transport, directorLabels,
            features: {},
        };
        startMainUpdateLoop(app);

        renderer.start();
        console.log('Renderer started');
        leaveBootPosition();
        // Initialised is not rendering: replace a silently blank canvas with the error card.
        watchRenderHealth(renderer);
        watchForErrors(renderer);

        // The brain is on screen; now fetch everything that did not hold it up.
        const featuresReady = loadFeatures(app, app.features);
        if (appWindow.visualizerAPI) appWindow.visualizerAPI.featuresReady = featuresReady;
        const { failed } = await featuresReady;
        document.documentElement.dataset.nwFeatures = failed.length ? `failed:${failed.join(',')}` : 'ready';
    } catch (error) {
        // The raw error stays in the console; the card says what to do about it.
        console.error('Failed to initialize:', error);
        endLoading('gpu');
        if (/** @type {Error|undefined} */ (error)?.name !== 'NoRendererError') {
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
