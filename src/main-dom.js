// @ts-check
// main-dom.js — the sliders, selects and value labels of the control shell.

/** @param {string} id */
const input = (id) => /** @type {HTMLInputElement|null} */ (document.getElementById(id));
/** @param {string} id */
const label = (id) => document.getElementById(id);

export function collectInputsAndLabels() {
    const inputs = {
        frequency: input('freq'),
        amplitude: input('amp'),
        spikeThreshold: input('thresh'),
        smoothing: input('smooth'),
        sliceZ: input('clip'),
        flowSpeed: input('speed'),
        colorShift: input('shift'), // [Phase 5]
        sparkle: input('sparkle'), // [Phase 5]
        growth: input('growth'), // [Phase 6]
        pointCloudDensity: input('pointCloudDensity'), // [V3.1]
        fiberCoupling: input('fiberCoupling'), // [V3.2]
        connectomeVariant: input('connectomeVariant'), // [V3.3]
        fiberSymmetry: input('fiberSymmetry'), // [V3.3]
        bundleCoherence: input('bundleCoherence'), // [V3.3]
        shake: input('shake'), // [Phase 2]
        stress: input('stress'), // [Phase 2] Stress Distortion
        cortisol: input('cortisol'), // [Phase 5] Cortisol Decay
        heavyMetal: input('heavyMetal'), // [Phase 6] Heavy Metal Accumulation
        fluidActive: input('fluidActive'), // [Phase 6] Fluid Dynamics
        fogDensity: input('fogDensity'),
        aberration: input('aberration'), // [Phase 7]
        grain: input('grain'), // [Phase 7]
        focus: input('focus'), // [Phase 7]
        aperture: input('aperture'), // [Phase 7]
        ambientLight: input('ambientLight'), // [Phase 2]
        dirIntensity: input('dirIntensity'), // [Phase 2]
        lightDirX: input('lightDirX'), // [Phase 2]
        lightDirY: input('lightDirY'), // [Phase 2]
        lightDirZ: input('lightDirZ'), // [Phase 2]
        altitude: input('altitude'), // Altitude/Hypoxia
        oxygen: input('oxygen'), // Altitude/Hypoxia (read-only)
        metabolicRate: input('metabolic'), // Altitude/Hypoxia
        style: /** @type {HTMLSelectElement|null} */ (document.getElementById('style-mode')),
        partnerInfluence: input('partnerInfluence'),
        couplingStrength: input('couplingStrength'),
        couplingWindowSeconds: input('couplingWindowSeconds'),
        resonanceThreshold: input('resonanceThreshold'),
        aiLayer: input('aiLayer'),
        fusionParticles: input('fusion-particles'),
        dualAvatar: input('dual-avatar-toggle'),
        frameScrubber: input('frame-scrubber'),
        frameRate: input('frame-rate'),
        liveSourceEnable: input('live-source-enable'),
    };

    const labels = {
        frequency: label('val-freq'),
        amplitude: label('val-amp'),
        spikeThreshold: label('val-thresh'),
        smoothing: label('val-smooth'),
        sliceZ: label('val-clip'),
        flowSpeed: label('val-speed'),
        colorShift: label('val-shift'), // [Phase 5]
        sparkle: label('val-sparkle'), // [Phase 5]
        growth: label('val-growth'), // [Phase 6]
        pointCloudDensity: label('val-pointCloudDensity'), // [V3.1]
        fiberCoupling: label('val-fiberCoupling'), // [V3.2]
        connectomeVariant: label('val-connectomeVariant'), // [V3.3]
        fiberSymmetry: label('val-fiberSymmetry'), // [V3.3]
        bundleCoherence: label('val-bundleCoherence'), // [V3.3]
        shake: label('val-shake'), // [Phase 2]
        stress: label('val-stress'), // [Phase 2] Stress Distortion
        cortisol: label('val-cortisol'), // [Phase 5] Cortisol Decay
        heavyMetal: label('val-heavyMetal'), // [Phase 6] Heavy Metal Accumulation
        fluidActive: label('val-fluidActive'), // [Phase 6] Fluid Dynamics
        fogDensity: label('val-fogDensity'),
        aberration: label('val-aberration'), // [Phase 7]
        grain: label('val-grain'), // [Phase 7]
        focus: label('val-focus'), // [Phase 7]
        aperture: label('val-aperture'), // [Phase 7]
        ambientLight: label('val-ambientLight'), // [Phase 2]
        dirIntensity: label('val-dirIntensity'), // [Phase 2]
        lightDirX: label('val-lightDirX'), // [Phase 2]
        lightDirY: label('val-lightDirY'), // [Phase 2]
        lightDirZ: label('val-lightDirZ'), // [Phase 2]
        altitude: label('val-altitude'), // Altitude/Hypoxia
        oxygen: label('val-oxygen'), // Altitude/Hypoxia (read-only)
        metabolicRate: label('val-metabolic'), // Altitude/Hypoxia
        partnerInfluence: label('val-partnerInfluence'),
        couplingStrength: label('val-couplingStrength'),
        couplingWindowSeconds: label('val-couplingWindowSeconds'),
        resonanceThreshold: label('val-resonanceThreshold'),
        aiLayer: label('val-aiLayer'),
        frameIndex: label('val-frame-index'),
        frameTotal: label('val-frame-total'),
        frameRate: label('val-frame-rate'),
    };

    return { inputs, labels };
}

/** @typedef {ReturnType<typeof collectInputsAndLabels>['inputs']} UIInputs */
/** @typedef {ReturnType<typeof collectInputsAndLabels>['labels']} UILabels */
