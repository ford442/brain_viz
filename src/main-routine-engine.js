// @ts-nocheck — checkJs backlog; see the comment in jsconfig.json before removing.
// Extracted from main.js
import { RoutinePlayer } from './routine-player.js';
import { AudioReactor } from './audio-reactor.js';
import { MINI_ROUTINES } from './mini-routines.js';
import { DOPAMINE_PATHWAY_DEMO } from './pathways.js';
import { FIT_ZOOM } from './camera-framing.js';
import { setupGpuRecovery } from './main-gpu-recovery.js';
import { createFrameStepper } from './frame-stepper.js';
import { showToast } from './ui/toast.js';

export function setupRoutineEngine(renderer, modeSelector) {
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

    // Define a map of camera coordinates to easily jump to specific views
    const cameraCoordinatesMap = {
        'overview': { rotation: { x: 0.5, y: -0.5 }, zoom: 4.0 },
        'close-up': { rotation: { x: 0.1, y: 0.1 }, zoom: 1.5 },
        'scan': { rotation: { x: 0.8, y: 0.2 }, zoom: 3.0 },
        'cortex-top': { rotation: { x: 1.5, y: 0 }, zoom: 3.0 },
        'brainstem': { rotation: { x: -0.5, y: 3.14 }, zoom: 2.5 },
        'left-hemisphere': { rotation: { x: 0, y: 1.57 }, zoom: 3.5 },
        'right-hemisphere': { rotation: { x: 0, y: -1.57 }, zoom: 3.5 },
        'frontal-lobe': { rotation: { x: 0.2, y: 0 }, zoom: 2.5 },
        'occipital-lobe': { rotation: { x: 0.2, y: 3.14 }, zoom: 2.5 },
        'parietal-lobe': { rotation: { x: 1.0, y: 0 }, zoom: 2.5 },
        'temporal-lobe-left': { rotation: { x: 0.2, y: 1.57 }, zoom: 2.5 },
        'temporal-lobe-right': { rotation: { x: 0.2, y: -1.57 }, zoom: 2.5 },
        'cerebellum': { rotation: { x: -0.8, y: 3.14 }, zoom: 2.5 },
        'amygdala': { rotation: { x: 0.0, y: 1.57 }, zoom: 1.2 },
        'hippocampus': { rotation: { x: 0.2, y: -1.57 }, zoom: 1.4 },
        'frontal': { rotation: { x: 0.1, y: 0 }, zoom: 3.0 },     // Face on
        'occipital': { rotation: { x: 0.2, y: Math.PI }, zoom: 3.0 }, // Back
        'temporal': { rotation: { x: 0, y: -Math.PI / 2 }, zoom: 3.5 }, // Right Side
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

    // Initialize RoutinePlayer, ensuring it expects the BrainRenderer instance
    if (!renderer) {
        console.error("BrainRenderer instance missing. Cannot initialize RoutinePlayer.");
        return {};
    }
    const player = new RoutinePlayer(renderer, regionCoordinatesMap, cameraCoordinatesMap);

    // Expose player to global scope for external API triggers and debugging
    window.routineEngine = player;

    player.splineMap = explicitSplineMap;

    // Pause the timeline and recover when the GPU goes away, on either backend.
    setupGpuRecovery(renderer, player);
    player.subscribe((event) => {
        if (event.type !== 'routine_error') return;
        showToast({ kind: 'error', reason: 'routine-error', title: 'Routine stopped', message: 'An event in this routine failed, so playback was stopped. The view keeps running.' });
    });
    console.log("[Neuro-Script Initialization Cycle] Routine Engine Instantiated.");

    window.playerState = player.state;
    window.visualizerAPI = player.getAPI();
    // [Verification] verification/verify_routine_webgpu.mjs and
    // verify_styles_webgpu.mjs read playback state through this, like
    // window.__clipmapDebug. Read-only by convention, except `frames`: the
    // smoke test steps the app by hand with it (src/frame-stepper.js).
    window.__routineDebug = { player, renderer, frames: createFrameStepper(renderer, player) };

    player.registerSubRoutines({ ...MINI_ROUTINES, 'dopamine-pathway-demo': DOPAMINE_PATHWAY_DEMO });

    // === Audio Reactor (Brain DJ Mode) ===
    const audioReactor = new AudioReactor();
    player.audioReactor = audioReactor;

    // --- INTERACTIVE SYNTHESIS CONTROL LAYOUT ---
    // Map a 13-key row on the keyboard to a C-major/chromatic octave starting at C3 (130.81 Hz)
    const synthKeyMap = {
        'A': 130.81, // C3
        'W': 138.59, // C#3
        'S': 146.83, // D3
        'E': 155.56, // D#3
        'D': 164.81, // E3
        'F': 174.61, // F3
        'T': 185.00, // F#3
        'G': 196.00, // G3
        'Y': 207.65, // G#3
        'H': 220.00, // A3
        'U': 233.08, // A#3
        'J': 246.94, // B3
        'K': 261.63  // C4
    };

    // --- KEYBOARD TRIGGERS ---
    const activeKeys = new Set();
    document.addEventListener('keydown', (e) => {
        if (e.repeat) return; // Ignore hold repeats for synth notes

        const rawKey = e.key;
        activeKeys.add(rawKey);
        activeKeys.add(rawKey.toLowerCase());

        // The Synth control shares keys with the mini-routines.
        // To avoid breaking existing tests (e.g., test using 'a' for Adrenaline)
        // while allowing synth play, we trigger the synth but DO NOT return early
        // if there is a matching routine below.
        const upperKey = e.key.toUpperCase();
        if (synthKeyMap[upperKey] && !e.ctrlKey && !e.metaKey && !e.altKey) {
            const tag = (e.target && e.target.tagName) || '';
            const typing = tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || (e.target && e.target.isContentEditable);
            if (!typing) {
                try {
                    audioReactor.playTone(synthKeyMap[upperKey]);
                } catch (error) {
                    console.warn('[Main] Error playing tone:', error);
                }
            }
        }

        if (e.code === 'Space') {
            e.preventDefault();
            if (player.waitingForSignal === 'continue_scan') {
                player.triggerSignal('continue_scan');
            }
        }

        // [V3.3] Mode hotkeys: 1=Organic, 2=Cyber, 3=Connectome, 4=Heatmap, 5=SynaptiX.
        // Skip while typing in a field so prompts/sliders aren't hijacked.
        const tag = (e.target && e.target.tagName) || '';
        const typing = tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || (e.target && e.target.isContentEditable);
        if (!typing && !e.ctrlKey && !e.metaKey && !e.altKey && e.key >= '1' && e.key <= '5') {
            modeSelector.applyStyle(parseFloat(e.key) - 1.0);
            // Allow execution to continue so mapped mini-routines (like '4' for Serotonin) can run
        }

        let matchedRoutine = null;
        let matchedKey = e.key;

        // Advanced Trigger System implementation for multi-key chords
        if (!typing && !e.ctrlKey && !e.metaKey && !e.altKey) {
            if (e.shiftKey && e.key.toLowerCase() === 'a') {
                matchedRoutine = MINI_ROUTINES['A'];
                matchedKey = 'Shift+A';
            } else {
                matchedRoutine = MINI_ROUTINES[e.key];
            }
        }

        if (matchedRoutine) {
            console.log(`[Main] Triggering Mini-Routine: ${matchedKey}`);
            player.playNow(matchedRoutine);
        }
    });

    document.addEventListener('keyup', (e) => {
        const rawKey = e.key;
        activeKeys.delete(rawKey);
        activeKeys.delete(rawKey.toLowerCase());

        // Ensure modifiers are cleaned up reliably
        if (rawKey === 'Shift') {
            activeKeys.clear();
        }

        const upperKey = e.key.toUpperCase();
        if (synthKeyMap[upperKey]) {
            try {
                audioReactor.stopTone(synthKeyMap[upperKey]);
            } catch (error) {
                console.warn('[Main] Error stopping tone:', error);
            }
        }
    });

    return { player, audioReactor };
}
