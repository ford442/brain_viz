// @ts-check
// Extracted from main.js: the RoutinePlayer, its camera maps and the routine,
// synth and scan-continue keys.
import { RoutinePlayer } from './routine-player.js';
import { AudioReactor } from './audio-reactor.js';
import { MINI_ROUTINES } from './mini-routines.js';
import { DOPAMINE_PATHWAY_DEMO } from './pathways.js';
import { FIT_ZOOM } from './camera-framing.js';
import { HEMISPHERE_X } from './anatomy/space.js';
import { setupGpuRecovery } from './main-gpu-recovery.js';
import { createFrameStepper } from './frame-stepper.js';
import { showToast } from './ui/toast.js';
import { appWindow } from './app-window.js';

/**
 * @param {import('./renderer-contract.js').AppRenderer} renderer
 * @param {import('./keymap.js').Keymap} keymap
 */
export function setupRoutineEngine(renderer, keymap) {
    // Setup Routine Engine integrating main UI with RoutinePlayer.
    // --- 1. SETUP ROUTINE PLAYER ---
    // Define explicit regions for easy scripting and better camera angles
    const regionCoordinatesMap = {
        'frontal': [0, 0, 1.2],
        'occipital': [0, 0, -1.2],
        'parietal': [0, 1.0, 0],
        'temporal': [1.0, 0, 0],
        'deep': [0, 0, 0]
    };

    // Orbiting by −π/2 puts the camera at +x, which is the subject's left.
    const sideView = { left: -Math.PI / 2 * HEMISPHERE_X.left, right: -Math.PI / 2 * HEMISPHERE_X.right };

    // Define a map of camera coordinates to easily jump to specific views
    const cameraCoordinatesMap = {
        'overview': { rotation: { x: 0.5, y: -0.5 }, zoom: 4.0 },
        'close-up': { rotation: { x: 0.1, y: 0.1 }, zoom: 1.5 },
        'scan': { rotation: { x: 0.8, y: 0.2 }, zoom: 3.0 },
        'cortex-top': { rotation: { x: 1.5, y: 0 }, zoom: 3.0 },
        'brainstem': { rotation: { x: -0.5, y: 3.14 }, zoom: 2.5 },
        'left-hemisphere': { rotation: { x: 0, y: sideView.left }, zoom: 3.5 },
        'right-hemisphere': { rotation: { x: 0, y: sideView.right }, zoom: 3.5 },
        'frontal-lobe': { rotation: { x: 0.2, y: 0 }, zoom: 2.5 },
        'occipital-lobe': { rotation: { x: 0.2, y: 3.14 }, zoom: 2.5 },
        'parietal-lobe': { rotation: { x: 1.0, y: 0 }, zoom: 2.5 },
        'temporal-lobe-left': { rotation: { x: 0.2, y: sideView.left }, zoom: 2.5 },
        'temporal-lobe-right': { rotation: { x: 0.2, y: sideView.right }, zoom: 2.5 },
        'cerebellum': { rotation: { x: -0.8, y: 3.14 }, zoom: 2.5 },
        'amygdala': { rotation: { x: 0.0, y: 1.57 }, zoom: 1.2 },
        'hippocampus': { rotation: { x: 0.2, y: -1.57 }, zoom: 1.4 },
        'frontal': { rotation: { x: 0.1, y: 0 }, zoom: 3.0 },     // Face on
        'occipital': { rotation: { x: 0.2, y: Math.PI }, zoom: 3.0 }, // Back
        'temporal': { rotation: { x: 0, y: sideView.left }, zoom: 3.5 }, // Left side, where the 'temporal' stimulus is
        'parietal': { rotation: { x: 1.0, y: 0 }, zoom: 3.5 },    // Top-ish
        'deep': { rotation: { x: 0.3, y: 0.3 }, zoom: 2.5 },      // Close up angle
        'global': { rotation: { x: 0.3, y: 0 }, zoom: FIT_ZOOM },      // Standard view
        'top': { rotation: { x: 1.57, y: 0 }, zoom: 3.5 },        // Direct Top-down
        'bottom': { rotation: { x: -1.57, y: 0 }, zoom: 3.5 },    // Bottom-up
        'iso': { rotation: { x: 0.5, y: 0.5 }, zoom: 3.0 }        // Isometric-like
    };

    const explicitSplineMap = {
        'frontal-tour': ['overview', 'cortex-top', 'frontal-lobe', 'close-up'],
        'full-rotation': ['overview', 'left-hemisphere', 'brainstem', 'right-hemisphere', 'overview']
    };

    const player = new RoutinePlayer(renderer, regionCoordinatesMap, cameraCoordinatesMap);

    // Expose player to global scope for external API triggers and debugging
    appWindow.routineEngine = player;

    player.splineMap = explicitSplineMap;

    // Pause the timeline and recover when the GPU goes away, on either backend.
    setupGpuRecovery(renderer, player);
    player.subscribe((/** @type {{ type?: string }} */ event) => {
        if (event.type !== 'routine_error') return;
        showToast({ kind: 'error', reason: 'routine-error', title: 'Routine stopped', message: 'An event in this routine failed, so playback was stopped. The view keeps running.' });
    });
    console.log("[Neuro-Script Initialization Cycle] Routine Engine Instantiated.");

    appWindow.playerState = player.state;
    appWindow.visualizerAPI = player.getAPI();
    // [Verification] verification/verify_routine_webgpu.mjs and
    // verify_styles_webgpu.mjs read playback state through this, like
    // window.__clipmapDebug. Read-only by convention, except `frames`: the
    // smoke test steps the app by hand with it (src/frame-stepper.js).
    appWindow.__routineDebug = { player, renderer, frames: createFrameStepper(renderer, player) };

    player.registerSubRoutines({ ...MINI_ROUTINES, 'dopamine-pathway-demo': DOPAMINE_PATHWAY_DEMO });

    // === Audio Reactor (Brain DJ Mode) ===
    const audioReactor = new AudioReactor();
    player.audioReactor = audioReactor;

    // --- Keyboard: mini-routines, the scan gate and the synth (src/keymap.js) ---
    keymap.on('routine', ({ routine }) => {
        console.log(`[Main] Triggering Mini-Routine: ${routine}`);
        player.playNow(MINI_ROUTINES[routine]);
    });
    keymap.on('continueScan', (_, event) => {
        if (player.waitingForSignal !== 'continue_scan') return;
        event.preventDefault();
        player.triggerSignal('continue_scan');
    });
    keymap.on(
        'note',
        ({ frequency }) => audioReactor.playTone(frequency),
        ({ frequency }) => audioReactor.stopTone(frequency),
    );

    return { player, audioReactor };
}
