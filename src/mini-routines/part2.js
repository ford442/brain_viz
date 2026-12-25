// @ts-nocheck — checkJs backlog; see the comment in jsconfig.json before removing.
// [Neuro-Weaver] Mini routines data, part 2 of 2 (split from mini-routines.js for file-size limits)
export const MINI_ROUTINES_PART2 = {
    '@': [
        { time: 0.0, type: 'text', message: 'SIMULATING CIRCADIAN RHYTHM (24H CYCLE)', duration: 3.0 },
        { time: 0.0, type: 'circadian_rhythm', duration: 12.0 },
        { time: 12.0, type: 'text', message: 'CIRCADIAN CYCLE COMPLETE', duration: 2.0 }
    ],
    'cortical_spreading_depression': [ // Cortical Spreading Depression
        { time: 0.0, type: 'text', message: 'CORTICAL SPREADING DEPRESSION', duration: 2.0 },
        { time: 0.0, type: 'csd', duration: 8.0, intensity: 1.0 },
        { time: 8.0, type: 'text', message: 'CSD SUPPRESSION RECOVERING...', duration: 2.0 }
    ],

    '7': [ // Top View
        { time: 0.0, type: 'camera', target: 'top', duration: 1.5, ease: 'quadInOut' },
        { time: 0.0, type: 'text', message: 'Dorsal View', duration: 1.5 }
    ],
    '8': [ // Bottom View
        { time: 0.0, type: 'camera', target: 'bottom', duration: 1.5, ease: 'quadInOut' },
        { time: 0.0, type: 'text', message: 'Ventral View', duration: 1.5 }
    ],
    '9': [ // Isometric View
        { time: 0.0, type: 'camera', target: 'iso', duration: 1.5, ease: 'quadInOut' },
        { time: 0.0, type: 'text', message: 'Isometric Projection', duration: 1.5 }
    ],
    'g': [ // Volumetric Fog Demo
        { time: 0.0, type: 'style', value: 0 },
        { time: 0.0, type: 'text', message: 'Atmospheric Depth...', duration: 2.0 },
        { time: 0.0, type: 'lerp', key: 'fogDensity', value: 0.5, duration: 2.0, ease: 'quadOut' },
        { time: 3.0, type: 'lerp', key: 'fogDensity', value: 0.0, duration: 2.0, ease: 'quadIn' }
    ],
    'css_filter_demo': [ // CSS Filter Demo
        { time: 0.0, type: 'text', message: 'Applying CSS Filters...', duration: 2.0 },
        { time: 0.0, type: 'cssFilter', filter: 'blur(5px) sepia(0.8)' },
        { time: 2.0, type: 'text', message: 'High Contrast', duration: 2.0 },
        { time: 2.0, type: 'cssFilter', filter: 'contrast(200%) hue-rotate(90deg)' },
        { time: 4.0, type: 'text', message: 'Inverted', duration: 2.0 },
        { time: 4.0, type: 'cssFilter', filter: 'invert(100%)' },
        { time: 6.0, type: 'calm' },
        { time: 6.0, type: 'cssFilter', filter: 'none' },
        { time: 6.0, type: 'text', message: 'Filters Removed', duration: 2.0 }
    ],
    '0': [ // Microscope (DoF Demo)
        { time: 0.0, type: 'style', value: 2 }, // Connectome
        { time: 0.0, type: 'text', message: 'Microscopic Analysis', duration: 2.0 },
        { time: 0.0, type: 'camera', target: 'deep', zoom: 8.0, duration: 2.0, ease: 'quadOut' },
        { time: 0.0, type: 'lerp', key: 'aperture', value: 0.5, duration: 1.0 },
        { time: 0.0, type: 'lerp', key: 'focus', value: 0.15, duration: 2.0 }, // Start close focus
        { time: 2.0, type: 'lerp', key: 'focus', value: 0.25, duration: 3.0, ease: 'sineInOut' }, // Rack focus
        { time: 5.0, type: 'lerp', key: 'aperture', value: 0.0, duration: 1.0 }, // Clear up
        { time: 5.0, type: 'camera', zoom: 'fit', duration: 2.0 } // Reset Zoom (whole brain in frame)
    ],
    '-': [ // Deep Breathing (Parameter Interpolation Demo)
        { time: 0.0, type: 'text', message: 'Inhale...', duration: 3.0 },
        { time: 0.0, type: 'lerp', key: 'growth', value: 1.0, duration: 3.0, ease: 'sineInOut' },
        { time: 0.0, type: 'lerp', key: 'flowSpeed', value: 8.0, duration: 3.0, ease: 'sineInOut' },
        { time: 0.0, type: 'lerp', key: 'amplitude', value: 1.0, duration: 3.0, ease: 'sineInOut' },
        { time: 3.0, type: 'text', message: 'Exhale...', duration: 4.0 },
        { time: 3.0, type: 'lerp', key: 'growth', value: 0.5, duration: 4.0, ease: 'sineInOut' },
        { time: 3.0, type: 'lerp', key: 'flowSpeed', value: 2.0, duration: 4.0, ease: 'sineInOut' },
        { time: 3.0, type: 'lerp', key: 'amplitude', value: 0.2, duration: 4.0, ease: 'sineInOut' },
        { time: 7.0, type: 'text', message: 'Centered', duration: 2.0 },
        { time: 7.0, type: 'calm' }
    ],
    '=': [ // Exponential Easing Demo
        { time: 0.0, type: 'text', message: 'Exponential Easing...', duration: 2.0 },
        { time: 0.0, type: 'style', value: 2 },
        { time: 0.0, type: 'lerp', key: 'flowSpeed', value: 20.0, duration: 2.0, ease: 'expoInOut' },
        { time: 0.0, type: 'lerp', key: 'amplitude', value: 1.5, duration: 2.0, ease: 'expoInOut' },
        { time: 2.0, type: 'lerp', key: 'flowSpeed', value: 4.0, duration: 2.0, ease: 'expoInOut' },
        { time: 2.0, type: 'lerp', key: 'amplitude', value: 0.5, duration: 2.0, ease: 'expoInOut' },
        { time: 4.0, type: 'calm' }
    ],
    'l': [ // Dynamic Lighting Demo
        { time: 0.0, type: 'text', message: 'Lights Out', duration: 2.0 },
        { time: 0.0, type: 'light', ambient: 0.0, dirIntensity: 0.0, duration: 2.0, ease: 'quadOut' },
        { time: 2.5, type: 'text', message: 'Sunrise', duration: 3.0 },
        { time: 2.5, type: 'light', dirX: 1.0, dirY: 0.5, dirZ: 1.0, dirIntensity: 2.0, ambient: 0.1, duration: 3.0, ease: 'sineInOut' },
        { time: 6.0, type: 'text', message: 'High Noon', duration: 2.0 },
        { time: 6.0, type: 'light', dirX: 0.0, dirY: 1.0, dirZ: 0.0, dirIntensity: 3.0, ambient: 0.3, duration: 2.0, ease: 'quadInOut' },
        { time: 8.5, type: 'text', message: 'Sunset', duration: 3.0 },
        { time: 8.5, type: 'light', dirX: -1.0, dirY: 0.2, dirZ: 0.5, dirIntensity: 1.5, ambient: 0.05, duration: 3.0, ease: 'sineInOut' },
        { time: 12.0, type: 'text', message: 'Default Lights', duration: 2.0 },
        { time: 12.0, type: 'light', dirX: 1.0, dirY: 1.0, dirZ: 1.0, dirIntensity: 0.8, ambient: 0.2, duration: 2.0 }
    ],
    '!': [ // Glitch Storm (moved from G)
        { time: 0.0, type: 'text', message: 'DATA CORRUPTION DETECTED', duration: 2.0 },
        { time: 0.0, type: 'glitch', intensity: 1.0, autoRestore: false },
        { time: 0.2, type: 'glitch', intensity: 1.5, autoRestore: true },
        { time: 0.5, type: 'glitch', intensity: 2.0, autoRestore: false },
        { time: 0.8, type: 'glitch', intensity: 1.2, autoRestore: true },
        { time: 1.2, type: 'glitch', intensity: 2.5, autoRestore: false },
        { time: 1.5, type: 'text', message: 'SYSTEM REBOOTING...', duration: 2.0 },
        { time: 2.5, type: 'calm' },
        { time: 2.5, type: 'cinematic', aberration: 0.0, grain: 0.0, duration: 0.5 }
    ],
    'memory_flashback': [ // Memory Flashback
        { time: 0.0, type: 'flashback', message: 'MEMORY FRAGMENT #42', intensity: 1.5 },
        { time: 0.0, type: 'haptic', duration: 200 },
        { time: 0.0, type: 'sound', frequency: 1200, oscType: 'sine', duration: 0.5, volume: 0.3 }, // High pitch ring
        { time: 0.8, type: 'flashback', message: 'ERROR: TRAUMA DETECTED', intensity: 2.0 },
        { time: 0.8, type: 'haptic', duration: [100, 50, 100] }, // Haptic pattern
        { time: 0.8, type: 'sound', frequency: 150, oscType: 'sawtooth', duration: 0.5, volume: 0.7 }, // Error buzz
        { time: 2.0, type: 'calm' },
        { time: 2.0, type: 'text', message: 'Memory Suppressed', duration: 2.0 }
    ],
    'd': [ // Dopamine Burst
        { time: 0.0, type: 'text', message: 'Dopamine Rush', duration: 2.0 },
        { time: 0.0, type: 'style', value: 2 }, // Connectome
        { time: 0.0, type: 'dopamine', intensity: 1.2, duration: 3.0 },
        { time: 3.0, type: 'text', message: 'Baseline restored.', duration: 2.0 },
        { time: 4.0, type: 'calm' }
    ],


    'endocannabinoid_flow': [ // Endocannabinoid Flow
        { time: 0.0, type: 'text', message: 'Endocannabinoid Release: Flow & Appetite', duration: 4.0 },
        { time: 0.0, type: 'style', value: 2 }, // Connectome
        { time: 0.0, type: 'endocannabinoid', duration: 5.0 },
        { time: 6.0, type: 'text', message: 'Baseline restored.', duration: 2.0 },
        { time: 7.0, type: 'calm' }
    ],
    'melatonin_sleep_onset': [ // Melatonin Sleep Onset
        { time: 0.0, type: 'text', message: 'Melatonin Release: Sleep Onset', duration: 4.0 },
        { time: 0.0, type: 'style', value: 0 }, // Organic
        { time: 0.0, type: 'melatonin', duration: 5.0 },
        { time: 6.0, type: 'calm' },
        { time: 6.0, type: 'text', message: 'Deep Sleep', duration: 2.0 }
    ],
    'sleep_deprivation_demo': [ // Sleep Deprivation
        { time: 0.0, type: 'text', message: 'Sleep Deprivation Simulation Initiated...', duration: 3.0 },
        { time: 0.0, type: 'style', value: 2 }, // Connectome
        { time: 0.0, type: 'sleep_deprivation', intensity: 1.0, duration: 10.0 },
        { time: 10.0, type: 'text', message: 'Critical Fatigue Level Reached', duration: 2.0 },
        { time: 13.0, type: 'calm' }
    ],
    'visual_cortex_fatigue_lod': [ // Visual Cortex Fatigue: the softening is the visualFatigue post effect
        { time: 0.0, type: 'text', message: 'High Cognitive Load Detected', duration: 3.0 },
        { time: 0.0, type: 'cognitive_load', intensity: 0.8, duration: 5.0 },
        { time: 3.0, type: 'text', message: 'Visual Cortex Fatigue: Vision Softening', duration: 3.0 },
        { time: 3.0, type: 'lerp', key: 'visualFatigue', value: 0.8, duration: 2.0 },
        { time: 8.0, type: 'text', message: 'Recovering...', duration: 2.0 },
        { time: 8.0, type: 'lerp', key: 'visualFatigue', value: 0.0, duration: 3.0 },
        { time: 8.0, type: 'cognitive_load', intensity: 0.0, duration: 4.0 },
        { time: 12.0, type: 'calm' }
    ],
    'endorphin_rush_demo': [ // Endorphin Rush
        { time: 0.0, type: 'text', message: 'Endorphin Rush: Immunity to Stress', duration: 2.0 },
        { time: 0.0, type: 'style', value: 2 }, // Connectome
        { time: 0.0, type: 'stress', intensity: 2.0, duration: 0.0 }, // simulate prior stress
        { time: 0.0, type: 'shake', intensity: 0.1, duration: 0.0 }, // simulate prior shake
        { time: 1.0, type: 'text', message: 'Releasing Endorphins...', duration: 2.0 },
        { time: 1.0, type: 'endorphin', duration: 4.0 },
        { time: 5.0, type: 'calm' }
    ],
    'u': [ // Noradrenaline Spike
        { time: 0.0, type: 'text', message: 'Noradrenaline Spike: Global Alertness!', duration: 2.0 },
        { time: 0.0, type: 'style', value: 2 }, // Connectome
        { time: 0.0, type: 'sound', frequency: 1200, oscType: 'square', duration: 0.3, volume: 0.6 },
        { time: 0.0, type: 'neuromod_noradrenaline', intensity: 1.5, duration: 3.0 },
        { time: 3.0, type: 'text', message: 'Alertness returning to baseline.', duration: 2.0 },
        { time: 4.0, type: 'calm' }
    ],
    'a': [ // Adrenaline Surge
        { time: 0.0, type: 'text', message: 'Adrenaline Surge!', duration: 2.0 },
        { time: 0.0, type: 'style', value: 2 }, // Connectome
        { time: 0.0, type: 'sound', frequency: 800, oscType: 'sawtooth', duration: 0.5, volume: 0.8 },
        { time: 0.0, type: 'neuromod_adrenaline', intensity: 1.5, duration: 4.0 },
        { time: 4.0, type: 'text', message: 'Stabilized.', duration: 2.0 },
        { time: 5.0, type: 'calm' }
    ],
    'custom_audio_demo': [ // Custom Audio Support
        { time: 0.0, type: 'text', message: 'Playing External Audio', duration: 2.0 },
        { time: 0.0, type: 'sound', url: 'https://cdn.freesound.org/previews/339/339809_5923383-lq.mp3', volume: 0.8 },
        { time: 0.0, type: 'style', value: 3 }, // Heatmap
        { time: 0.0, type: 'lerp', key: 'growth', value: 1.0, duration: 1.0, ease: 'quadOut' },
        { time: 2.0, type: 'calm' }
    ],
    't': [ // Time Warp (Time Dilation Demo)
        { time: 0.0, type: 'text', message: 'Time Dilation: Bullet Time', duration: 2.0 },
        { time: 0.0, type: 'style', value: 2 }, // Connectome
        { time: 0.0, type: 'lerp', key: 'flowSpeed', value: 10.0, duration: 0.5 },
        { time: 0.0, type: 'speed', value: 0.1, duration: 2.0, ease: 'quadOut' }, // Slow down time
        { time: 1.0, type: 'text', message: 'Time Dilation: Fast Forward', duration: 2.0 },
        { time: 1.0, type: 'speed', value: 3.0, duration: 2.0, ease: 'quadIn' }, // Speed up time
        { time: 3.0, type: 'text', message: 'Time Dilation: Normal', duration: 2.0 },
        { time: 3.0, type: 'speed', value: 1.0, duration: 1.0, ease: 'linear' }, // Back to normal
        { time: 4.0, type: 'calm' }
    ],
    'K': [
        { time: 0.0, type: 'text', message: 'Memory Formation Sequence', duration: 4.0 },
        { time: 0.0, type: 'camera', target: 'temporal-lobe', duration: 3.0, ease: 'sineInOut' },
        { time: 1.0, type: 'memory_formation', intensity: 2.5, duration: 4.0 },
        { time: 5.0, type: 'camera', target: 'global', duration: 3.0, ease: 'sineInOut' }
    ],

    'x': [ // Advanced Time Modulation Demo
        { time: 0.0, type: 'text', message: 'Advanced Time Dilation: Modulate Speed...', duration: 2.0 },
        { time: 0.0, type: 'style', value: 2 }, // Connectome
        { time: 0.0, type: 'lerp', key: 'flowSpeed', value: 15.0, duration: 1.0 },
        { time: 0.0, type: 'modulate_speed', targetSpeed: 0.2, duration: 3.0, ease: 'sineInOut' },
        { time: 3.0, type: 'text', message: 'Time Rebounding...', duration: 2.0 },
        { time: 3.0, type: 'modulate_speed', targetSpeed: 4.0, duration: 2.0, ease: 'quadIn' },
        { time: 5.0, type: 'text', message: 'Time Stabilized.', duration: 2.0 },
        { time: 5.0, type: 'modulate_speed', targetSpeed: 1.0, duration: 2.0, ease: 'quadOut' },
        { time: 7.0, type: 'calm' }
    ],
    'spline_path_demo': [ // Spline Path Demo
        { time: 0.0, type: 'text', message: 'Spline Interpolation...', duration: 2.0 },
        { time: 0.0, type: 'style', value: 2 },
        { time: 0.0, type: 'lerp', key: 'flowSpeed', path: [10.0, 1.0, 20.0, 0.5, 4.0], duration: 5.0, ease: 'linear' },
        { time: 0.0, type: 'lerp', key: 'amplitude', path: [1.5, 0.2, 2.0, 0.1, 0.5], duration: 5.0, ease: 'linear' },
        { time: 5.0, type: 'calm' },
        { time: 5.0, type: 'text', message: 'Spline Complete', duration: 2.0 }
    ],
    'spline_camera_flythrough': [ // Spline Camera Fly-Through Demo
        { time: 0.0, type: 'text', message: 'Spline Camera Fly-Through...', duration: 5.0 },
        { time: 0.0, type: 'style', value: 2 },
        { time: 0.0, type: 'camera', path: ['frontal', 'temporal', 'occipital', 'parietal', 'frontal'], duration: 10.0, ease: 'linear' },
        { time: 10.0, type: 'calm' },
        { time: 10.0, type: 'text', message: 'Fly-Through Complete', duration: 2.0 }
    ],
    'lobe_tour': [ // Lobe Tour Demo
        { time: 0.0, type: 'text', message: 'Lobe Tour: Frontal Lobe', duration: 3.0 },
        { time: 0.0, type: 'camera', target: 'frontal-lobe', duration: 3.0, ease: 'quadInOut' },
        { time: 4.0, type: 'text', message: 'Lobe Tour: Parietal Lobe', duration: 3.0 },
        { time: 4.0, type: 'camera', target: 'parietal-lobe', duration: 3.0, ease: 'quadInOut' },
        { time: 8.0, type: 'text', message: 'Lobe Tour: Occipital Lobe', duration: 3.0 },
        { time: 8.0, type: 'camera', target: 'occipital-lobe', duration: 3.0, ease: 'quadInOut' },
        { time: 12.0, type: 'text', message: 'Lobe Tour: Cerebellum', duration: 3.0 },
        { time: 12.0, type: 'camera', target: 'cerebellum', duration: 3.0, ease: 'quadInOut' },
        { time: 16.0, type: 'text', message: 'Lobe Tour: Left Temporal Lobe', duration: 3.0 },
        { time: 16.0, type: 'camera', target: 'temporal-lobe-left', duration: 3.0, ease: 'quadInOut' },
        { time: 20.0, type: 'text', message: 'Lobe Tour: Right Temporal Lobe', duration: 3.0 },
        { time: 20.0, type: 'camera', target: 'temporal-lobe-right', duration: 3.0, ease: 'quadInOut' },
        { time: 24.0, type: 'camera', target: 'global', duration: 3.0, ease: 'quadOut' }
    ],
    'gsr_sync_demo': [ // GSR Sync Demo
        { time: 0.0, type: 'text', message: 'Galvanic Skin Response (GSR) Sync', duration: 2.0 },
        { time: 0.0, type: 'gsr_sync', intensity: 1.5, duration: 4.0 },
        { time: 5.0, type: 'gsr_sync', intensity: 0.0, duration: 3.0 },
        { time: 8.0, type: 'text', message: 'GSR Baseline Restored', duration: 2.0 },
        { time: 9.0, type: 'calm' }
    ],

    'V': [ // HRV Glitch Sync Demo
        { time: 0.0, type: 'text', message: 'HRV Glitch Sync Initiated...', duration: 3.0 },
        { time: 0.0, type: 'hrv_sync', intensity: 0.5, duration: 2.0 },
        { time: 2.0, type: 'hrv_sync', intensity: 1.5, duration: 0.5, ease: 'expoInOut' },
        { time: 3.0, type: 'text', message: 'Heart Rate Variability Spiking', duration: 3.0 },
        { time: 3.0, type: 'hrv_sync', intensity: 2.0, duration: 2.0, ease: 'backOut' },
        { time: 6.0, type: 'hrv_sync', intensity: 0.0, duration: 4.0, ease: 'sineInOut' },
        { time: 6.0, type: 'text', message: 'HRV Stabilized', duration: 4.0 },
        { time: 10.0, type: 'calm' }
    ],
    'i': [ // Interactive Visual Overlays Demo
        { time: 0.0, type: 'text', message: 'Interactive Overlay Initiated...', duration: 2.0 },
        { time: 0.0, type: 'style', value: 1 }, // Cyber
        { time: 2.0, type: 'overlay', content: '<h3>SYSTEM HALTED</h3><p>Awaiting user confirmation to proceed with deep scan.</p>', interactive: true, buttonText: 'Authorize Scan' },
        { time: 2.0, type: 'text', message: 'Waiting for Authorization...', duration: 0.0 },
        { time: 2.5, type: 'text', message: 'Authorization Accepted. Scanning...', duration: 3.0 },
        { time: 2.5, type: 'style', value: 2 }, // Connectome
        { time: 2.5, type: 'camera', target: 'deep', duration: 2.0, ease: 'quadInOut' },
        { time: 5.5, type: 'calm' },
        { time: 5.5, type: 'camera', target: 'global', duration: 2.0, ease: 'quadOut' }
    ],
    'branching_demo': [ // Branching Demo
        { time: 0.0, type: 'text', message: 'Evaluating Brain State...', duration: 2.0 },
        { time: 2.0, type: 'branch', condition: 'Math.random() > 0.5', trueBranch: 'branch_calm', falseBranch: 'branch_panic' }
    ],
    'branch_calm': [
        { time: 0.0, type: 'text', message: 'State: CALM', duration: 2.0 },
        { time: 0.0, type: 'style', value: 0 },
        { time: 0.0, type: 'calm' }
    ],
    'branch_panic': [
        { time: 0.0, type: 'text', message: 'State: PANIC', duration: 2.0 },
        { time: 0.0, type: 'style', value: 1 },
        { time: 0.0, type: 'shake', intensity: 0.1, duration: 2.0 }
    ],
    's': [ // Stress Spike
        { time: 0.0, type: 'text', message: 'Stress Level Critical', duration: 2.0 },
        { time: 0.0, type: 'lerp', key: 'stress', value: 1.0, duration: 2.0, ease: 'quadOut' },
        { time: 2.0, type: 'lerp', key: 'stress', value: 0.0, duration: 3.0, ease: 'quadInOut' },
        { time: 5.0, type: 'calm' }
    ],
    'w': [ // Math/Variables Demo
        { time: 0.0, type: 'text', message: 'Initializing Variables...', duration: 2.0 },
        { time: 0.0, type: 'state', key: 'loopCount', value: 0 },
        { time: 0.0, type: 'state', key: 'baseIntensity', value: 1.5 },
        { time: 2.0, type: 'call', routine: 'math_loop' }
    ],
    'math_loop': [
        { time: 0.0, type: 'math', operator: 'add', var1: 'state.loopCount', var2: 1, target: 'state.loopCount' },
        { time: 0.0, type: 'math', operator: 'mul', var1: 'state.baseIntensity', var2: 'state.loopCount', target: 'state.currentIntensity' },
        { time: 0.0, type: 'text', message: 'Loop $state.loopCount! Intensity: $state.currentIntensity', duration: 1.5 },
        { time: 0.0, type: 'stimulus', target: 'deep', intensity: '$state.currentIntensity' },
        { time: 2.0, type: 'branch', condition: () => window.playerState.loopCount < 3, trueBranch: 'math_loop', falseBranch: 'math_end' }
    ],
    'math_end': [
        { time: 0.0, type: 'text', message: 'Math Sequence Complete', duration: 2.0 },
        { time: 0.0, type: 'calm' }
    ],
    'wait_signal_demo': [ // Wait/Signal Demo
        { time: 0.0, type: 'text', message: 'Waiting for User Signal (Press Space)...', duration: 0.0 },
        { time: 0.0, type: 'style', value: 1 },
        { time: 0.0, type: 'wait', signal: 'continue_scan' },
        { time: 0.0, type: 'text', message: 'Signal Received! Proceeding...', duration: 2.0 },
        { time: 0.0, type: 'style', value: 2 },
        { time: 0.0, type: 'camera', target: 'deep', duration: 2.0, ease: 'quadInOut' },
        { time: 3.0, type: 'calm' },
        { time: 3.0, type: 'camera', target: 'global', duration: 2.0, ease: 'quadOut' }
    ],
    'o': [ // Orbit/Avoid Collision Demo
        { time: 0.0, type: 'text', message: 'Linear Transition (Clipping)', duration: 2.0 },
        { time: 0.0, type: 'style', value: 2 },
        { time: 0.0, type: 'camera', target: 'frontal', duration: 0.5 },
        { time: 2.0, type: 'camera', target: 'occipital', duration: 3.0, ease: 'linear' },
        { time: 6.0, type: 'text', message: 'Pathfinding Transition (Arcing)', duration: 3.0 },
        { time: 6.0, type: 'camera', target: 'frontal', duration: 0.5 },
        { time: 7.0, type: 'camera', target: 'occipital', duration: 4.0, avoidCollision: true, ease: 'quadInOut' },
        { time: 12.0, type: 'calm' },
        { time: 12.0, type: 'camera', target: 'global', duration: 2.0 }
    ],
    'q': [ // Interactive Neuro-Storytelling Demo
        { time: 0.0, type: 'text', message: 'Entering Simulation...', duration: 2.0 },
        { time: 0.0, type: 'camera', target: 'frontal', duration: 2.0, ease: 'quadOut' },
        { time: 0.0, type: 'style', value: 1 },
        { time: 2.0, type: 'choice', message: 'Anomalous signal detected in the temporal lobe. How to proceed?', choices: [
            { text: 'Investigate Signal', branch: 'q_investigate' },
            { text: 'Suppress Signal', branch: 'q_suppress' },
            { text: 'Ignore', branch: 'q_ignore' }
        ]}
    ],
    'q_investigate': [
        { time: 0.0, type: 'text', message: 'Focusing sensors...', duration: 2.0 },
        { time: 0.0, type: 'camera', target: 'temporal', duration: 2.0, ease: 'sineInOut' },
        { time: 0.0, type: 'style', value: 2 },
        { time: 2.0, type: 'stimulus', target: 'temporal', intensity: 3.0 },
        { time: 2.5, type: 'text', message: 'Memory fragment recovered.', duration: 3.0 },
        { time: 6.0, type: 'calm' },
        { time: 6.0, type: 'camera', target: 'global', duration: 2.0 }
    ],
    'q_suppress': [
        { time: 0.0, type: 'text', message: 'Initiating suppression protocol...', duration: 2.0 },
        { time: 0.0, type: 'lerp', key: 'flowSpeed', value: 0.5, duration: 2.0 },
        { time: 0.0, type: 'lerp', key: 'amplitude', value: 0.1, duration: 2.0 },
        { time: 0.0, type: 'lerp', key: 'colorShift', value: 0.5, duration: 2.0 },
        { time: 2.0, type: 'text', message: 'Signal stabilized.', duration: 3.0 },
        { time: 5.0, type: 'calm' },
        { time: 5.0, type: 'camera', target: 'global', duration: 2.0 }
    ],
    'q_ignore': [
        { time: 0.0, type: 'text', message: 'Signal ignored. Continuing normal operation.', duration: 2.0 },
        { time: 0.0, type: 'style', value: 0 },
        { time: 2.0, type: 'calm' },
        { time: 2.0, type: 'camera', target: 'global', duration: 2.0 }
    ],
        'binaural_beats_demo': [ // Binaural Beats Demo
            { time: 0.0, type: 'text', message: 'Inducing Gamma Waves (40Hz)', duration: 5.0 },
            { time: 0.0, type: 'binaural', baseFrequency: 200, targetBrainwave: 'gamma', duration: 5.0, volume: 0.5 },
            { time: 0.0, type: 'style', value: 2 },
            { time: 0.0, type: 'lerp', key: 'flowSpeed', value: 15.0, duration: 2.0 },
            { time: 5.0, type: 'text', message: 'Inducing Theta Waves (6Hz)', duration: 5.0 },
            { time: 5.0, type: 'binaural', baseFrequency: 150, targetBrainwave: 'theta', duration: 5.0, volume: 0.5 },
            { time: 5.0, type: 'lerp', key: 'flowSpeed', value: 2.0, duration: 2.0 },
            { time: 10.0, type: 'calm' }
        ],
    'y': [ // Oxytocin Burst
        { time: 0.0, type: 'text', message: 'Oxytocin Release: Bonding & Trust', duration: 3.0 },
        { time: 0.0, type: 'style', value: 2 }, // Connectome
        { time: 0.0, type: 'sound', frequency: 528, oscType: 'sine', duration: 3.0, volume: 0.4 }, // 528Hz Love Frequency
        { time: 0.0, type: 'neuromod_oxytocin', intensity: 1.5, duration: 4.0 },
        { time: 4.0, type: 'text', message: 'Connection established.', duration: 2.0 },
        { time: 5.0, type: 'calm' }
    ],
    'interpolation_demo': [ // Parameter Interpolation/Easing Feature Demo
        { time: 0.0, type: 'text', message: 'Smooth Interpolation Demo...', duration: 2.0 },
        { time: 0.0, type: 'style', value: 2 },
        { time: 0.0, type: 'lerp', key: 'flowSpeed', value: 25.0, duration: 1.0, ease: 'expoInOut' },
        { time: 0.0, type: 'lerp', key: 'colorShift', value: 0.8, duration: 1.0, ease: 'expoInOut' },
        { time: 2.0, type: 'lerp', key: 'flowSpeed', value: 4.0, duration: 2.0, ease: 'expoInOut' },
        { time: 2.0, type: 'lerp', key: 'colorShift', value: 0.0, duration: 2.0, ease: 'expoInOut' },
        { time: 5.0, type: 'calm' }
    ],
    'r': [ // Acetylcholine Memory Consolidation
        { time: 0.0, type: 'text', message: 'Acetylcholine Release: Memory Consolidation', duration: 3.0 },
        { time: 0.0, type: 'style', value: 2 }, // Connectome
        { time: 0.0, type: 'acetylcholine', intensity: 1.5, duration: 4.0 },
        { time: 4.0, type: 'text', message: 'Memory solidified.', duration: 2.0 },
        { time: 5.0, type: 'calm' }
    ],
    'h': [ // GABA Deceleration
        { time: 0.0, type: 'text', message: 'GABA Release: Decelerating Pulses...', duration: 3.0 },
        { time: 0.0, type: 'style', value: 2 }, // Connectome
        { time: 0.0, type: 'gaba', intensity: 1.5, duration: 4.0 },
        { time: 5.0, type: 'text', message: 'System Relaxed.', duration: 2.0 },
        { time: 6.0, type: 'lerp', key: 'playbackSpeed', value: 1.0, duration: 2.0, ease: 'quadInOut' },
        { time: 6.0, type: 'calm' }
    ],
    'myelin_degradation_demo': [ // Myelin Sheath Degradation
        { time: 0.0, type: 'text', message: 'Simulating Myelin Sheath Degradation...', duration: 4.0 },
        { time: 0.0, type: 'style', value: 2 }, // Connectome
        { time: 0.0, type: 'myelin_degradation', intensity: 1.0, duration: 12.0 },
        { time: 12.0, type: 'text', message: 'Severe Neurodegeneration Reached', duration: 4.0 }
    ],
    'n': [ // Neuro-Cinema: Dramatic animated mode-shifting narrative
        { time: 0.0,  type: 'text',   message: 'Neural Deep Scan — Initializing', duration: 3.0 },
        { time: 0.0,  type: 'style',  value: 0 },
        { time: 0.0,  type: 'camera', target: 'global', duration: 1.5 },
        { time: 0.0,  type: 'lerp',   key: 'flowSpeed', value: 3.0, duration: 1.0 },
        { time: 0.5,  type: 'stimulus', target: 'deep', intensity: 2.0 },
        { time: 1.5,  type: 'stimulus', target: 'frontal', intensity: 1.5 },
        { time: 2.5,  type: 'text',   message: 'Organic cortex mapped — switching to fiber view', duration: 3.5 },
        { time: 3.0,  type: 'mode-transition', toMode: 2, duration: 2.0, ease: 'sineInOut' },
        { time: 3.0,  type: 'lerp',   key: 'flowSpeed', value: 10.0, duration: 2.0, ease: 'quadIn' },
        { time: 4.0,  type: 'stimulus', target: 'temporal', intensity: 2.0 },
        { time: 4.5,  type: 'stimulus', target: 'parietal', intensity: 2.0 },
        { time: 5.5,  type: 'text',   message: 'Connectome active — propagation cascade', duration: 3.5 },
        { time: 7.0,  type: 'camera', target: 'deep', zoom: 5.0, duration: 2.0, ease: 'quadOut' },
        { time: 8.5,  type: 'text',   message: 'Thermal gradient — metabolic demand', duration: 3.5 },
        { time: 9.0,  type: 'mode-transition', toMode: 3, duration: 2.5, ease: 'sineInOut' },
        { time: 9.0,  type: 'stimulus', target: 'frontal', intensity: 3.0 },
        { time: 10.0, type: 'camera', target: 'global', duration: 2.0, ease: 'quadOut' },
        { time: 11.5, type: 'stimulus', target: 'occipital', intensity: 2.5 },
        { time: 12.0, type: 'text',   message: 'Returning to surface — scan complete', duration: 3.5 },
        { time: 13.0, type: 'mode-transition', toMode: 0, duration: 2.5, ease: 'sineInOut' },
        { time: 13.0, type: 'lerp',   key: 'flowSpeed', value: 4.0, duration: 2.0 },
        { time: 15.5, type: 'calm' },
        { time: 15.5, type: 'text',   message: 'Scan complete.', duration: 2.0 }
    ],
    'altitude_ascent': [ // Altitude Ascent (climb to 5,500m with progression)
        { time: 0.0, type: 'text', message: 'Ascending to High Altitude...', duration: 3.0 },
        { time: 0.0, type: 'camera', target: 'iso', duration: 2.0 },
        { time: 0.0, type: 'style', value: 2 }, // Connectome to see degradation
        { time: 0.0, type: 'lerp', key: 'altitude', value: 5500, duration: 8.0, ease: 'quadIn' },
        { time: 0.0, type: 'lerp', key: 'flowSpeed', value: 2.0, duration: 8.0 }, // Slowed cognition
        { time: 1.0, type: 'stimulus', target: 'frontal', intensity: 1.5 }, // Frontal impact
        { time: 2.0, type: 'stimulus', target: 'temporal', intensity: 1.0 },
        { time: 3.0, type: 'stimulus', target: 'parietal', intensity: 0.8 },
        { time: 8.0, type: 'text', message: 'Severe Hypoxia Detected', duration: 2.0 },
        { time: 8.0, type: 'cinematic', grain: 0.6, duration: 2.0 } // Perceptual fog
    ],
    'altitude_descent': [ // Descent (recovery to sea level)
        { time: 0.0, type: 'text', message: 'Descending to Sea Level...', duration: 4.0 },
        { time: 0.0, type: 'lerp', key: 'altitude', value: 0, duration: 8.0, ease: 'quadOut' },
        { time: 0.0, type: 'lerp', key: 'flowSpeed', value: 4.0, duration: 8.0, ease: 'quadOut' },
        { time: 0.0, type: 'lerp', key: 'grain', value: 0.0, duration: 8.0 },
        { time: 8.0, type: 'text', message: 'Oxygen Saturation Restored', duration: 2.0 },
        { time: 8.0, type: 'calm' }
    ],
    'H': [ // Hypoxic Crisis (acute severe altitude)
        { time: 0.0, type: 'text', message: 'HYPOXIC CRISIS!', duration: 1.5 },
        { time: 0.0, type: 'param', key: 'altitude', value: 8500 }, // Extreme
        { time: 0.0, type: 'shake', intensity: 0.2, duration: 5.0 },
        { time: 0.0, type: 'lerp', key: 'flowSpeed', value: 1.0, duration: 2.0 }, // Shutdown
        { time: 0.0, type: 'lerp', key: 'aberration', value: 1.5, duration: 2.0 },
        { time: 0.0, type: 'lerp', key: 'grain', value: 0.9, duration: 2.0 },
        { time: 0.0, type: 'lerp', key: 'colorShift', value: 1.0, duration: 1.0 }, // Cyanotic shift
        { time: 2.0, type: 'stimulus', target: 'deep', intensity: 2.0 }, // Emergency response
        { time: 5.0, type: 'text', message: 'Initiating Emergency Descent...', duration: 2.0 },
        { time: 5.0, type: 'lerp', key: 'altitude', value: 0, duration: 6.0, ease: 'quadOut' },
        { time: 5.0, type: 'lerp', key: 'shake', value: 0.0, duration: 6.0 },
        { time: 11.0, type: 'calm' }
    ],
    'histamine_response': [ // Inflammatory Response (Histamine)
        { time: 0.0, type: 'text', message: 'Histamine Release: Inflammatory Response', duration: 3.0 },
        { time: 0.0, type: 'style', value: 2 }, // Connectome
        { time: 0.0, type: 'histamine', target: 'frontal', intensity: 1.5, duration: 4.0 },
        { time: 0.5, type: 'immune_migration', target: 'frontal', intensity: 1.2, duration: 3.5 },
        { time: 4.0, type: 'text', message: 'Inflammation subsiding.', duration: 2.0 },
        { time: 5.0, type: 'calm' }
    ],
    'C': [ // Glial Cell Cleanup
        { time: 0.0, type: 'text', message: 'Activating Glial Cells: Cleanup Process', duration: 3.0 },
        { time: 0.0, type: 'style', value: 2 }, // Connectome
        { time: 0.0, type: 'histamine', target: 'frontal', intensity: 1.0, duration: 0.0 }, // Pre-existing inflammation
        { time: 1.0, type: 'glial_cleanup', intensity: 1.5, duration: 5.0 },
        { time: 1.5, type: 'immune_migration', target: 'frontal', intensity: 1.8, duration: 4.5 },
        { time: 6.0, type: 'text', message: 'Tissue repaired.', duration: 2.0 },
        { time: 7.0, type: 'calm' }
    ],
    'F': [ // Procedural Volumetric Fluid Dynamics
        { time: 0.0, type: 'text', message: 'Initiating Volumetric Fluid Dynamics...', duration: 3.0 },
        { time: 0.0, type: 'style', value: 3 }, // Heatmap to see density
        { time: 0.0, type: 'fluid', intensity: 1.5, duration: 4.0, ease: 'sineInOut' },
        { time: 0.0, type: 'lerp', key: 'colorShift', value: 0.8, duration: 4.0 }, // Shift to liquid colors
        { time: 4.0, type: 'text', message: 'Neurotransmitter diffusion active.', duration: 3.0 },
        { time: 7.0, type: 'text', message: 'Stabilizing fluid flow...', duration: 2.0 },
        { time: 7.0, type: 'fluid', intensity: 0.0, duration: 3.0, ease: 'quadOut' },
        { time: 7.0, type: 'lerp', key: 'colorShift', value: 0.0, duration: 3.0 },
        { time: 10.0, type: 'calm' }
    ],
    'dmn_tpn_transition': [ // DMN to TPN Transition
        { time: 0.0, type: 'style', value: 2 }, // Connectome
        { time: 0.0, type: 'text', message: 'Engaging Task-Positive Network (Focus)', duration: 3.0 },
        { time: 0.0, type: 'camera', target: 'frontal', duration: 2.0, ease: 'sineInOut' },
        { time: 2.0, type: 'dmn_to_tpn', phase: 'engage', intensity: 1.0, duration: 4.0 },
        { time: 8.0, type: 'text', message: 'Reverting to Default Mode Network (Idle)', duration: 3.0 },
        { time: 9.0, type: 'dmn_to_tpn', phase: 'release', intensity: 1.0, duration: 4.0 }
    ],

    'auditory_hallucination_demo': [ // Auditory Hallucination
        { time: 0.0, type: 'text', message: 'Auditory Hallucination: Temporal Lobe Flashes', duration: 3.0 },
        { time: 0.0, type: 'style', value: 2 }, // Connectome
        { time: 0.0, type: 'camera', target: 'temporal-lobe', duration: 2.0 },
        { time: 0.5, type: 'auditory_hallucination', flashes: 15, duration: 4.0, intensity: 2.5 },
        { time: 5.0, type: 'text', message: 'Hallucination Subsided.', duration: 2.0 },
        { time: 6.0, type: 'camera', target: 'global', duration: 2.0 },
        { time: 6.0, type: 'calm' }
    ],
    '[': [ // Synaptic Binding Kinetics
        { time: 0.0, type: 'text', message: 'Synaptic Binding Kinetics Initiated', duration: 2.0 },
        { time: 0.0, type: 'synapse_kinetics', intensity: 1.0, duration: 2.0, ease: 'cubicOut' },
        { time: 3.0, type: 'synapse_kinetics', intensity: 0.0, duration: 2.0, ease: 'sineInOut' }
    ],

    '}': [ // Neuroplasticity Decay
        { time: 0.0, type: 'text', message: 'Neuroplasticity: Synaptic Pruning / Decay', duration: 3.0 },
        { time: 0.0, type: 'style', value: 2 }, // Connectome
        { time: 0.0, type: 'neuroplasticity_decay', duration: 5.0 },
        { time: 5.0, type: 'text', message: 'Network pruned.', duration: 2.0 },
        { time: 6.0, type: 'calm' }
    ],
    '_': [ // Visual Cortex Fatigue Demo
        { time: 0.0, type: 'text', message: 'Visual Cortex Fatigue Demo', duration: 2.0 },
        { time: 0.0, type: 'visual_cortex_fatigue', intensity: 1.0, duration: 4.0 },
        { time: 5.0, type: 'visual_cortex_fatigue', intensity: 0.0, duration: 4.0 }
    ],
    'neuroplasticity_sprouting': [ // Neuroplasticity Sprouting
        { time: 0.0, type: 'text', message: 'Neuroplasticity: Forming New Connections', duration: 3.0 },
        { time: 0.0, type: 'style', value: 2 }, // Connectome
        { time: 0.0, type: 'neuroplasticity', intensity: 2.0, duration: 5.0 },
        { time: 5.0, type: 'text', message: 'Connections established.', duration: 2.0 },
        { time: 6.0, type: 'calm' }
    ],
    '+': [ // Dendritic Growth Animation
        { time: 0.0, type: 'text', message: 'Dendritic Growth Initiated', duration: 3.0 },
        { time: 0.0, type: 'style', value: 2 }, // Connectome
        { time: 0.0, type: 'camera', target: 'overview', duration: 2.0 },
        { time: 1.0, type: 'dendritic_growth', intensity: 1.8, duration: 4.0 },
        { time: 5.0, type: 'text', message: 'New Pathways Formed', duration: 2.0 },
        { time: 7.0, type: 'dendritic_growth', intensity: 1.0, duration: 3.0 },
        { time: 10.0, type: 'calm' }
    ],
    '*': [ // Synchronized Firing Patterns
        { time: 0.0, type: 'text', message: 'Synchronized Multi-Region Burst', duration: 3.0 },
        { time: 0.0, type: 'style', value: 2 },
        { time: 0.0, type: 'sync_burst', duration: 5.0, intensity: 2.0, rate: 0.5 },
        { time: 6.0, type: 'calm' }
    ],
    '#': [ // Psychedelic Visuals
        { time: 0.0, type: 'text', message: 'Initiating Psychedelic Visuals', duration: 3.0 },
        { time: 0.0, type: 'style', value: 0 },
        { time: 0.0, type: 'camera', target: 'overview', duration: 2.0 },
        { time: 1.0, type: 'psychedelic_trip', intensity: 1.0, duration: 5.0, message: 'Morphing Geometry...' },
        { time: 7.0, type: 'psychedelic_trip', intensity: 0.0, duration: 4.0, message: 'Fading...' },
        { time: 11.0, type: 'text', message: 'Visuals Normalized', duration: 2.0 },
        { time: 11.0, type: 'calm' }
    ],

    '?': [ // Cognitive Dissonance Simulation
        { time: 0.0, type: 'text', message: 'Inducing Cognitive Dissonance...', duration: 4.0 },
        { time: 0.0, type: 'style', value: 3 }, // Heatmap
        { time: 0.0, type: 'camera', target: 'global', duration: 2.0 },
        { time: 1.0, type: 'cognitive_dissonance', intensity: 2.5, duration: 6.0 },
        { time: 7.0, type: 'text', message: 'Resolving conflict...', duration: 2.0 },
        { time: 7.0, type: 'cognitive_dissonance', intensity: 0.0, duration: 3.0 },
        { time: 10.0, type: 'calm' }
    ],

    '^': [ // Signal Trails
        { time: 0.0, type: 'text', message: 'Simulating Long Signal Trails', duration: 3.0 },
        { time: 0.0, type: 'style', value: 2 }, // Connectome mode to see trails well
        { time: 0.0, type: 'camera', target: 'overview', duration: 2.0 },
        { time: 1.0, type: 'signal_trails', intensity: 3.0, duration: 4.0, message: 'Increasing pulse decay tail length...' },
        { time: 7.0, type: 'signal_trails', intensity: 1.0, duration: 3.0, message: 'Restoring normal signal speed...' },
        { time: 10.0, type: 'calm' }
    ],

    '<': [ // Hypothermia Simulation
        { time: 0.0, type: 'text', message: 'Hypothermia: Reduced Metabolic Rate', duration: 4.0 },
        { time: 0.0, type: 'style', value: 2 }, // Connectome
        { time: 0.0, type: 'camera', target: 'overview', duration: 2.0 },
        { time: 1.0, type: 'hypothermia', intensity: 1.0, duration: 6.0, message: 'Cooling... slowing neural flow...' },
        { time: 8.0, type: 'text', message: 'Rewarming...', duration: 3.0 },
        { time: 8.0, type: 'hypothermia', intensity: 0.0, duration: 4.0 },
        { time: 12.0, type: 'calm' }
    ],
    '|': [ // Environmental Noise Simulation
        { time: 0.0, type: 'text', message: 'Environmental Noise: Lighting Shifts', duration: 3.0 },
        { time: 0.0, type: 'camera', target: 'overview', duration: 2.0 },
        { time: 1.0, type: 'environmental_noise', intensity: 1.5, duration: 4.0, message: 'Simulating Background Noise...' },
        { time: 7.0, type: 'environmental_noise', intensity: 0.0, duration: 3.0, message: 'Noise clearing...' },
        { time: 10.0, type: 'calm' }
    ],
    '&': [ // Targeted Drug Delivery
        { time: 0.0, type: 'text', message: 'Targeted Drug Delivery: Micro-capsule Burst', duration: 4.0 },
        { time: 0.0, type: 'style', value: 2 }, // Connectome
        { time: 0.0, type: 'camera', target: 'overview', duration: 2.0 },
        { time: 1.0, type: 'drug_delivery', target: 'frontal', intensity: 1.5, duration: 5.0, message: 'Capsules bursting, diffusing color...' },
        { time: 7.0, type: 'text', message: 'Diffusion Complete', duration: 2.0 },
        { time: 9.0, type: 'calm' }
    ],


    '"': [ // [Phase 2.5] Spatial Memory Retrieval
        { time: 0.0, type: 'text', message: 'Retrieving Spatial Memory...', duration: 4.0 },
        { time: 0.0, type: 'spatial_memory', intensity: 1.0, duration: 4.0 },
        { time: 4.0, type: 'spatial_memory', intensity: 0.0, duration: 2.0 },
        { time: 4.0, type: 'text', message: 'Memory Consolidated', duration: 2.0 }
    ],

    'I': [ // Neuro-Inflammation Simulation
        { time: 0.0, type: 'text', message: 'Neuro-Inflammation Triggered', duration: 2.0 },
        { time: 0.0, type: 'neuro_inflammation', intensity: 1.5, duration: 6.0 }
    ],


    '(': [ // Cortical Thickness Visualization
        { time: 0.0, type: 'text', message: 'Simulating Cortical Atrophy...', duration: 4.0 },
        { time: 0.0, type: 'camera', target: 'overview', duration: 3.0 },
        { time: 1.0, type: 'cortical_thickness', intensity: -1.5, duration: 6.0, message: 'Cortical mantle thinning' },
        { time: 8.0, type: 'text', message: 'Initiating Neuroplasticity Recovery...', duration: 3.0 },
        { time: 8.0, type: 'cortical_thickness', intensity: 1.0, duration: 5.0, message: 'Cortical mantle swelling' },
        { time: 14.0, type: 'cortical_thickness', intensity: 0.0, duration: 4.0, message: 'Returning to baseline' },
        { time: 18.0, type: 'calm' }
    ],

    ']': [ // Cellular Apoptosis Simulation
        { time: 0.0, type: 'text', message: 'Cellular Apoptosis Initiated...', duration: 4.0 },
        { time: 0.0, type: 'camera', target: 'overview', duration: 3.0 },
        { time: 1.0, type: 'cellular_apoptosis', intensity: 1.0, duration: 8.0, message: 'Programmed Cell Death Progressing' },
        { time: 10.0, type: 'cellular_apoptosis', intensity: 0.0, duration: 4.0, message: 'Recovery and Regeneration' },
        { time: 14.0, type: 'calm' }
    ],

    '$': [ // [Phase 2.5] Dynamic Seasonal Lighting Simulation
        { time: 0.0, type: 'text', message: 'SIMULATING DYNAMIC SEASONAL LIGHTING', duration: 3.0 },
        // Spring (0-4s)
        { time: 0.0, type: 'lerp', key: 'ambientLight', path: [0.1, 0.3], duration: 4.0, ease: 'sineInOut' },
        { time: 0.0, type: 'lerp', key: 'dirIntensity', path: [0.2, 0.8], duration: 4.0, ease: 'sineInOut' },
        { time: 0.0, type: 'lerp', key: 'colorShift', path: [0.0, -0.4], duration: 4.0, ease: 'sineInOut' },
        { time: 0.0, type: 'lerp', key: 'flowSpeed', path: [1.0, 1.5], duration: 4.0, ease: 'sineInOut' },
        // Summer (4-8s)
        { time: 4.0, type: 'lerp', key: 'ambientLight', value: 0.5, duration: 4.0, ease: 'sineInOut' },
        { time: 4.0, type: 'lerp', key: 'dirIntensity', value: 1.2, duration: 4.0, ease: 'sineInOut' },
        { time: 4.0, type: 'lerp', key: 'colorShift', value: 0.5, duration: 4.0, ease: 'sineInOut' },
        { time: 4.0, type: 'lerp', key: 'flowSpeed', value: 2.0, duration: 4.0, ease: 'sineInOut' },
        // Autumn (8-12s)
        { time: 8.0, type: 'lerp', key: 'ambientLight', value: 0.3, duration: 4.0, ease: 'sineInOut' },
        { time: 8.0, type: 'lerp', key: 'dirIntensity', value: 0.6, duration: 4.0, ease: 'sineInOut' },
        { time: 8.0, type: 'lerp', key: 'colorShift', value: 0.8, duration: 4.0, ease: 'sineInOut' },
        { time: 8.0, type: 'lerp', key: 'flowSpeed', value: 1.0, duration: 4.0, ease: 'sineInOut' },
        // Winter (12-16s)
        { time: 12.0, type: 'lerp', key: 'ambientLight', value: 0.1, duration: 4.0, ease: 'sineInOut' },
        { time: 12.0, type: 'lerp', key: 'dirIntensity', value: 0.2, duration: 4.0, ease: 'sineInOut' },
        { time: 12.0, type: 'lerp', key: 'colorShift', value: -0.6, duration: 4.0, ease: 'sineInOut' },
        { time: 12.0, type: 'lerp', key: 'flowSpeed', value: 0.5, duration: 4.0, ease: 'sineInOut' },
        { time: 16.0, type: 'text', message: 'SEASONAL CYCLE COMPLETE', duration: 2.0 }
    ],

    '%': [ // [Phase 2.5] Dynamic Particle Speed Modulation
        { time: 0.0, type: 'style', value: 2.0 }, // Connectome Mode (where sparks are most visible)
        { time: 0.0, type: 'text', message: 'PARTICLE SPEED BURST (SLOW FLOW)', duration: 4.0 },
        { time: 0.0, type: 'lerp', key: 'flowSpeed', value: 0.5, duration: 1.0 }, // Slow down global flow
        { time: 0.0, type: 'lerp', key: 'particleSpeed', value: 10.0, duration: 0.5 }, // Boost just particles
        { time: 3.0, type: 'lerp', key: 'particleSpeed', value: 1.0, duration: 2.0 }, // Settle back down

        { time: 5.0, type: 'text', message: 'PARTICLE HALT (FAST FLOW)', duration: 4.0 },
        { time: 5.0, type: 'lerp', key: 'flowSpeed', value: 5.0, duration: 1.0 }, // Speed up global flow
        { time: 5.0, type: 'lerp', key: 'particleSpeed', value: 0.0, duration: 1.0 }, // Halt particles
        { time: 9.0, type: 'lerp', key: 'particleSpeed', value: 1.0, duration: 2.0 }, // Resume
        { time: 9.0, type: 'lerp', key: 'flowSpeed', value: 1.0, duration: 2.0 }, // Normal flow
        { time: 0.0, type: 'text', message: 'DYNAMIC PARTICLE SPEED MODULATION', duration: 3.0 },
        { time: 0.0, type: 'lerp', key: 'particleSpeed', path: [1.0, 10.0], duration: 4.0, ease: 'sineInOut' },
        { time: 4.0, type: 'lerp', key: 'particleSpeed', path: [10.0, 0.1], duration: 4.0, ease: 'sineInOut' },
        { time: 8.0, type: 'lerp', key: 'particleSpeed', path: [0.1, 1.0], duration: 4.0, ease: 'sineInOut' },
        { time: 12.0, type: 'text', message: 'ROUTINE COMPLETE', duration: 2.0 }
    ],

    'B': [ // [Phase 34] Biofeedback Adaptive Audio
        { time: 0.0, type: 'text', message: 'Enabling Biofeedback Audio...', duration: 2.0 },
        { time: 0.0, type: 'sonify_enable', preset: 'meditation' },
        { time: 1.0, type: 'biofeedback_audio', heartRate: 70, duration: 2.0, message: 'Heart Rate: 70 BPM (Calm)' },
        { time: 4.0, type: 'biofeedback_audio', heartRate: 110, duration: 3.0, message: 'Heart Rate: 110 BPM (Elevated)' },
        { time: 8.0, type: 'biofeedback_audio', heartRate: 150, duration: 3.0, message: 'Heart Rate: 150 BPM (High Stress)' },
        { time: 12.0, type: 'biofeedback_audio', heartRate: 70, duration: 4.0, message: 'Recovering... Heart Rate: 70 BPM' },
        { time: 16.0, type: 'sonify_disable' },
        { time: 16.0, type: 'calm' }
    ],

    'T': [ // [Phase 28] DMN to TPN Handoff
        { time: 0.0, type: 'text', message: 'Entering Default Mode Network (Idle)...', duration: 2.0 },
        { time: 0.0, type: 'style', value: 2 }, // Connectome
        { time: 0.0, type: 'camera', target: 'overview', duration: 2.0 },
        { time: 0.0, type: 'dmn', intensity: 1.0, duration: 4.0 },

        { time: 5.0, type: 'text', message: 'Task-Positive Network Engaging...', duration: 2.0 },
        { time: 5.0, type: 'camera', target: 'frontal-tour', duration: 4.0 },
        { time: 5.0, type: 'dmn_to_tpn', phase: 'engage', duration: 3.0 },

        { time: 10.0, type: 'text', message: 'Task Complete. Releasing TPN...', duration: 2.0 },
        { time: 10.0, type: 'camera', target: 'isometric', duration: 3.0 },
        { time: 10.0, type: 'dmn_to_tpn', phase: 'release', duration: 3.0 },

        { time: 14.0, type: 'calm' },
        { time: 14.0, type: 'style', value: 0 }
    ],

    'J': [ // Multi-Brain Mode Demo
        { time: 0.0, type: 'reset' },
        { time: 0.0, type: 'text', message: 'SynaptiX Multi-Brain: two minds enter a shared space', duration: 2.4 },
        { time: 0.0, type: 'camera', target: 'overview', duration: 1.0 },
        { time: 0.0, type: 'style', value: 4 },
        { time: 0.0, type: 'synaptix', action: 'paired-phantom-sequence', sequence: 'social-coupling', partnerInfluence: 0.72 },
        { time: 0.1, type: 'synaptix', action: 'play-frames', rate: 3 },
        { time: 0.2, type: 'mirror_coupling', enabled: true, strength: 0.35, windowSeconds: 2.0 },
        { time: 1.5, type: 'text', message: 'Shared attention begins to align regional rhythms.', duration: 2.2 },
        { time: 1.6, type: 'mirror_coupling', enabled: true, strength: 0.9, windowSeconds: 2.0 },
        { time: 2.2, type: 'empathy_pulse', region: 'frontal', intensity: 1.0, duration: 1.6 },
        { time: 3.2, type: 'empathy_pulse', region: 'temporal', intensity: 0.85, duration: 1.4 },
        { time: 4.4, type: 'text', message: 'Divergence interrupts the mirror-neuron bridge.', duration: 2.0 },
        { time: 4.5, type: "divergence_storm", intensity: 1.0, duration: 2.0 },
        { time: 6.6, type: 'text', message: 'The pair re-couples without altering either source signal.', duration: 2.4 },
        { time: 6.7, type: 'mirror_coupling', enabled: true, strength: 1.0, windowSeconds: 1.5 },
        { time: 7.0, type: 'empathy_pulse', region: 'deep', intensity: 1.0, duration: 1.8 },
        { time: 9.0, type: 'synaptix', action: 'pause-frames' }
    ],

    'adaptive_emotion_branching': [ // Adaptive Emotion Branching (Live Input Bus)
        { time: 0.0, type: 'text', message: 'Analyzing Webcam Emotion...', duration: 2.0 },

        // High Stress Branch
        { time: 2.0, if: "live.webcam.stress > 0.5", type: 'text', message: 'High Stress Detected: Activating Calming Protocol', duration: 3.0 },
        { time: 2.0, if: "live.webcam.stress > 0.5", type: 'gaba', intensity: 1.5, duration: 5.0 },
        { time: 2.0, if: "live.webcam.stress > 0.5", type: 'camera', target: 'deep', duration: 3.0 },

        // Calm Branch
        { time: 2.0, if: "live.webcam.stress <= 0.5", type: 'text', message: 'Calm State Detected: Enhancing Focus', duration: 3.0 },
        { time: 2.0, if: "live.webcam.stress <= 0.5", type: 'acetylcholine', intensity: 1.2, duration: 5.0 },
        { time: 2.0, if: "live.webcam.stress <= 0.5", type: 'camera', target: 'frontal', duration: 3.0 },

        { time: 8.0, type: 'text', message: 'Adaptive Routine Complete', duration: 2.0 },
        { time: 8.0, type: 'calm' },
        { time: 8.0, type: 'camera', target: 'overview', duration: 2.0 }
    ],

    '{': [ // Pulse Saturation Surge
        { time: 0.0, type: 'text', message: 'Pulse Saturation Surge', duration: 2.0 },
        { time: 0.0, type: 'pulse_saturation_surge', intensity: 2.5, duration: 4.0 }
    ],

    '.': [ // External Data Sonification
        { time: 0.0, type: 'style', value: 2.0 }, // Connectome view
        { time: 0.0, type: 'text', message: 'Connecting to External Data Feed...', duration: 2.0 },
        { time: 0.0, type: 'sonify_enable', preset: 'meditation' },
        { time: 2.0, type: 'external_data_sonification', feedType: 'stock_market', duration: 10.0, message: 'Stock Market Data Stream Active' },
        { time: 14.0, type: 'sonify_disable' },
        { time: 14.0, type: 'calm' },
        { time: 14.0, type: 'style', value: 0 }
    ],
};
