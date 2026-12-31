// @ts-check
// [Neuro-Weaver] Mini routines data, part 3: the hotkeys main.js and
// main-routine-engine.js used to assign onto MINI_ROUTINES at startup (which
// silently replaced 24 of the part 1/2 routines; those now have their own
// names). Every key in parts 1–3 is unique — src/mini-routines.js throws on a
// collision and tests/test_routine_engine.js checks the sources.
import { generateNarrativeRoutine } from '../narrative-generator.js';

/** @type {Record<string, any[]>} */
export const MINI_ROUTINES_PART3 = {
    'A': generateNarrativeRoutine('Anxiety Spike', false),

    'e': [{ time: 0, type: 'endorphin', intensity: 1.5, duration: 4.0, message: 'Endorphin Release: Stress Suppressed, Harmonic Sync Increased' }],
    '4': [{ time: 0, type: 'text', message: 'Serotonin Surge', duration: 2.0 }, { time: 0, type: 'serotonin', intensity: 1.5, duration: 5.0 }],
    'c': [{ time: 0, type: 'text', message: 'Cellular Senescence', duration: 2.0 }, { time: 0, type: 'cellular_senescence', intensity: 1.5, duration: 5.0 }],
    'p': [{ time: 0, type: 'parameter_interpolation', targetParam: 'sparkle', targetValue: 1.0, duration: 2.0, ease: 'sineInOut' }],
    '>': [
        { time: 0, type: 'text', message: 'Gamma Waves', duration: 2.0 },
        { time: 0, type: 'binaural', targetBrainwave: 'gamma', duration: 10.0 },
        { time: 2.0, type: 'text', message: 'Easing to Alpha', duration: 2.0 },
        { time: 2.0, type: 'binaural', targetBrainwave: 'alpha', duration: 8.0, transitionDuration: 2.0 },
    ],
    'Q': [{ time: 0, type: 'acetylcholine', duration: 4.0 }],
    'O': [{ time: 0, type: 'text', message: 'Oxytocin Release', duration: 2.0 }, { time: 0, type: 'oxytocin', intensity: 1.5, duration: 5.0 }],
    'N': [{ time: 0, type: 'text', message: 'Neuroplasticity Triggered', duration: 2.0 }, { time: 0, type: 'neuroplasticity', intensity: 1.5, duration: 5.0 }],
    'W': [{ time: 0, type: 'text', message: 'Web Traffic Sync', duration: 2.0 }, { time: 0, type: 'web_traffic', intensity: 1.5, duration: 5.0 }],
    'j': [{ time: 0, type: 'text', message: 'Melatonin Release', duration: 2.0 }, { time: 0, type: 'melatonin', intensity: 1.0, duration: 5.0 }],
    'z': [{ time: 0, type: 'text', message: 'Neuro-Genesis: Structural Complexity', duration: 2.0 }, { time: 0, type: 'neuro_genesis', intensity: 1.5, duration: 8.0 }],
    'k': [{ time: 0, type: 'text', message: 'Long-Term Potentiation Activated', duration: 2.0 }, { time: 0, type: 'long_term_potentiation', intensity: 1.5, duration: 5.0 }],
    'Y': [{ time: 0, type: 'text', message: 'Cortisol Surge Detected', duration: 2.0 }, { time: 0, type: 'cortisol', intensity: 1.5, duration: 5.0 }],
    'v': [{ time: 0, type: 'text', message: 'Environmental Turbulence', duration: 2.0 }, { time: 0, type: 'environmental_turbulence', intensity: 1.5, duration: 5.0 }],
    'b': [{ time: 0, type: 'text', message: 'Collaborative Brain Storming', duration: 2.0 }, { time: 0, type: 'collaborative_brain_storming', intensity: 1.5, duration: 5.0 }],
    'm': [{ time: 0, type: 'text', message: 'Cellular Memory Simulation', duration: 2.0 }, { time: 0, type: 'cellular_memory', intensity: 1.5, duration: 5.0 }],
    'reward_interaction_demo': [{ time: 0, type: 'text', message: 'Reward Interaction Triggered', duration: 2.0 }, { time: 0, type: 'reward_interaction', intensity: 1.5, duration: 5.0 }],
    'U': [{ time: 0, type: 'text', message: 'Eureka Moment Triggered', duration: 2.0 }, { time: 0, type: 'eureka_moment', intensity: 1.5, duration: 5.0 }],
    'L': [{ time: 0, type: 'text', message: 'Cognitive Load Active', duration: 2.0 }, { time: 0, type: 'cognitive_load', intensity: 1.5, duration: 5.0 }],
    ':': [{ time: 0, type: 'text', message: 'Sleep Spindles Burst', duration: 2.0 }, { time: 0, type: 'sleep_spindles', intensity: 1.5, duration: 4.0 }],
    '/': [
        { time: 0, type: 'text', message: 'Spatial Audio Mapping (Left)', duration: 2.0 },
        { time: 0, type: 'spatial_audio_mapping', pan: -1.0, intensity: 2.0, duration: 2.0 },
        { time: 2, type: 'text', message: 'Spatial Audio Mapping (Right)', duration: 2.0 },
        { time: 2, type: 'spatial_audio_mapping', pan: 1.0, intensity: 2.0, duration: 2.0 },
        { time: 4, type: 'text', message: 'Spatial Audio Mapping (Center)', duration: 2.0 },
        { time: 4, type: 'spatial_audio_mapping', pan: 0.0, intensity: 1.5, duration: 2.0 },
    ],
    'f': [ // Focus State
        { time: 0.0, type: 'text', message: 'Sharpening Focus', duration: 2.0 },
        { time: 0.0, type: 'focus', value: 0.85 },
    ],
    'binaural_alpha_theta': [ // Binaural Generation (was a shadowed 'k')
        { time: 0.0, type: 'text', message: 'Entering Alpha State', duration: 2.0 },
        { time: 0.0, type: 'binaural', targetBrainwave: 'alpha' },
        { time: 3.0, type: 'text', message: 'Descending to Theta', duration: 2.0 },
        { time: 3.0, type: 'binaural', targetBrainwave: 'theta' },
    ],
    ';': [ // Field Feedback: branches on what the simulated field is doing (docs/field-telemetry.md)
        { time: 0.0, type: 'text', message: 'Listening to the simulated frontal lobe', duration: 2.0 },
        { time: 0.0, type: 'camera', target: 'frontal', duration: 2.0 },

        { time: 2.0, if: 'live.field.frontal.mean > 0.05', type: 'text', message: 'Frontal activity is up: letting it settle', duration: 3.0 },
        { time: 2.0, if: 'live.field.frontal.mean > 0.05', type: 'gaba', intensity: 1.0, duration: 4.0 },
        { time: 2.0, if: 'live.field.frontal.mean <= 0.05', type: 'text', message: 'Frontal activity is low: stimulating it', duration: 3.0 },
        { time: 2.0, if: 'live.field.frontal.mean <= 0.05', type: 'stimulus', target: 'frontal', intensity: 2.0 },

        { time: 7.0, if: 'live.field.occipital.mean > 0.02', type: 'text', message: 'Activity has reached the occipital lobe', duration: 3.0 },
        { time: 7.0, if: 'live.field.occipital.mean <= 0.02', type: 'text', message: 'The occipital lobe stayed quiet', duration: 3.0 },
        { time: 10.0, type: 'calm' },
        { time: 10.0, type: 'camera', target: 'overview', duration: 2.0 },
    ],
    'neuro_inflammation_cleanup': [ // was a separate 'i' keydown listener in main.js
        { time: 0, type: 'text', message: 'Neuro-inflammation', duration: 2 },
        { time: 0, type: 'neuro_inflammation', target: 'frontal', intensity: 1.2, duration: 4 },
        { time: 5, type: 'glial_cleanup', duration: 3 },
    ],

    // From main-routine-engine.js
    'G': [
        { time: 0.0, type: 'binaural_target', target: 'gamma', message: 'Generating Gamma Binaural Beats (40Hz)', duration: 4.0 },
        { time: 5.0, type: 'binaural_target', target: 'alpha', message: 'Generating Alpha Binaural Beats (10Hz)', duration: 4.0 },
    ],
    'Z': [
        { time: 0.0, type: 'text', message: 'Synaptic Pruning Activated', duration: 2.0 },
        { time: 0.0, type: 'camera', target: 'close-up', duration: 2.0, ease: 'sineInOut' },
        { time: 2.0, type: 'synaptic_pruning', intensity: 1.5, duration: 6.0 },
        { time: 8.0, type: 'text', message: 'Cleanup Complete', duration: 2.0 },
        { time: 9.0, type: 'camera', target: 'overview', duration: 2.0, ease: 'sineInOut' },
    ],
    'E': [
        { time: 0.0, type: 'text', message: 'Visual Cortex Processing', duration: 3.0 },
        { time: 0.0, type: 'visual_cortex_filter', intensity: 1.0, duration: 1.5, ease: 'cubicOut' },
        { time: 0.0, type: 'camera', target: 'occipital', duration: 2.0, ease: 'sineInOut' },
        { time: 4.0, type: 'visual_cortex_filter', intensity: 0.0, duration: 2.0, ease: 'sineInOut' },
        { time: 6.0, type: 'calm' },
    ],
    'M': [
        { time: 0.0, type: 'text', message: 'Memory Fragmentation Sequence', duration: 2.0 },
        { time: 0.0, type: 'style', value: 1 },
        { time: 0.0, type: 'camera', target: 'close-up', duration: 1.0 },
        { time: 1.0, type: 'memory_fragmentation', value: 0.8, duration: 2.5, message: 'Synaptic uncoupling detected...' },
        { time: 3.5, type: 'flashback', duration: 1.5, intensity: 1.2 },
        { time: 5.0, type: 'memory_fragmentation', value: 1.5, duration: 3.0, message: 'Data loss imminent.' },
        { time: 8.0, type: 'calm' },
        { time: 8.0, type: 'camera', target: 'overview', duration: 2.0 },
        { time: 8.0, type: 'text', message: 'Fragmentation Subsided.', duration: 2.0 },
    ],
    'S': [
        { time: 0.0, type: 'text', message: 'Frontal Tour Sequence', duration: 2.0 },
        { time: 0.0, type: 'camera', target: 'frontal-tour', duration: 5.0, ease: 'sineInOut' },
    ],
    'D': [
        { time: 0.0, type: 'text', message: 'Dynamic Network Topology Shift', duration: 2.0 },
        { time: 0.0, type: 'camera', target: 'overview', duration: 2.0, ease: 'sineInOut' },
        { time: 1.0, type: 'dynamic_topology', intensity: 2.0, duration: 5.0 },
        { time: 6.0, type: 'text', message: 'Structural Plasticity Active', duration: 2.0 },
        { time: 10.0, type: 'dynamic_topology', intensity: 0.0, duration: 4.0 },
        { time: 14.0, type: 'text', message: 'Topology Stabilized.', duration: 2.0 },
    ],
};
