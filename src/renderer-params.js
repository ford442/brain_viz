// @ts-check
// [Neuro-Weaver] The one set of renderer parameter defaults.
//
// Both backends start from this object (BrainRenderer and BrainRendererWebGL
// constructors), so a key exists on both or on neither. That matters to the
// routine engine: RoutinePlayer.startLerp() refuses a key the renderer has no
// value for, so a param missing from one backend's defaults used to make every
// lerp of it a silent no-op there (heavyMetal on WebGPU, 22 keys on WebGL).
// tests/test_routine_engine.js checks every routine lerp/param target and
// every phenomenon preset envelope against these keys.
//
// To add a renderer param: add it here (and to RendererParams in
// src/types.js). If it is a uniform, also add it to the layout in
// src/shaders/uniform-layout.js and read it in a shader — the routine-engine
// test fails on a param whose uniform no shader reads (see
// UNREAD_UNIFORM_ALLOWLIST there for the documented exceptions).

/** @type {Readonly<import('./types.js').RendererParams>} */
export const DEFAULT_RENDERER_PARAMS = Object.freeze({
    cognitiveLoad: 0.0, // [Phase 9] Visual Cortex Fatigue (Dynamic LoD)
    frequency: 2.0,
    amplitude: 0.5,
    spikeThreshold: 0.8,
    smoothing: 0.9,
    style: 0.0, // 0=Organic, 1=Cyber, 2=Connectome, 3=Heatmap, >=4 SynaptiX
    sliceZ: 2.0, // Slice plane Z value (starts outside bounds)
    flowSpeed: 4.0, // V2.3: Signal Speed
    colorShift: 0.0, // [Phase 5] Serotonin Color Shift
    dopamineTrails: 0.0,

    // [Phase 21] Neuromodulator physics defaults (docs/tensor-physics.md §3.4)
    decayRate: 0.96,
    diffusionRate: 0.1,
    pulseSaturation: 1.0,
    trailLength: 1.0,
    retentionBiasX: 0.5,
    retentionBiasY: 0.0,
    retentionBiasZ: 0.2,
    retentionBiasW: 0.2,

    sparkle: 0.0, // [Phase 5] Synaptic Sparkles
    growth: 1.0, // [Phase 6] Dendritic Growth
    shake: 0.0, // [Phase 2] Camera Shake Intensity (Trauma/Panic)
    aberration: 0.0, // [Phase 7] Chromatic Aberration Intensity
    grain: 0.0, // [Phase 7] Film Grain Intensity
    focus: 0.5, // [Phase 7] Focus Distance (0.0 - 1.0)
    aperture: 0.0, // [Phase 7] Blur Strength (DoF)
    lightDirX: 1.0,
    lightDirY: 1.0,
    lightDirZ: 1.0,
    ambientLight: 0.2,
    dirIntensity: 0.8,
    stress: 0.0, // [Phase 2] Cognitive Stress Distortion (§3.3)
    cortisol: 0.0, // [Phase 5] Cortisol Structural Decay
    heavyMetal: 0.0, // [Phase 6] Heavy-metal accumulation (render erosion + §6 field clamp)
    lesionActive: 0.0,
    lesionCenterX: 0.0,
    lesionCenterY: 0.0,
    lesionCenterZ: 0.0,
    lesionRadius: 0.0,
    decimation: 0.0,
    myelin_degradation: 0.0, // [V3.1] Connectome myelin loss visualization
    fluidActive: 0.0,
    immuneActivity: 0.0, // [Phase 6] Immune cell migration
    plasticityDecay: 0.0,
    visualFatigue: 0.0, // post-fx: desaturate + soften (src/shaders/post-fx.js)
    sensoryDeprivation: 0.0,
    spatialMemory: 0.0,
    apoptosis: 0.0, // mesh: cells dissolve (src/shaders/mesh.js)
    particleSpeed: 1.0, // spark travel speed multiplier (src/shaders/spark-render.js)
    edgeDetection: 0.0, // post-fx: Sobel edge overlay (src/shaders/post-fx.js)
    psychedelic: 0.0, // post-fx: hue rotation (src/shaders/post-fx.js)

    // [Phase 17] TMS pulse state, written by triggerTMS() and the render loop.
    tmsActive: 0.0,
    tmsCenterX: 0.0,
    tmsCenterY: 0.0,
    tmsCenterZ: 0.0,
    tmsPulse: 0.0,
    tmsRadius: 0.0,

    // Altitude/Hypoxia Simulation Parameters
    altitude: 0.0, // meters (0-8000)
    oxygenLevel: 1.0, // saturation (1.0-0.3)
    hypoxiaStress: 0.0, // cellular stress response (0.0-1.0)
    metabolicRate: 1.0, // ATP consumption multiplier (0.5-2.0)
    mitochondrialFunction: 1.0, // ATP synthesis efficiency (0.0-1.0)
    fogDensity: 0.0, // Volumetric Fog

    // [SynaptiX]
    partnerInfluence: 0.5,
    aiInfluence: 0.5, // Deprecated alias, synchronized by setParams().
    resonanceThreshold: 0.2,
    couplingStrength: 1.0,
    couplingWindowSeconds: 2.0,
    dualAvatarEnabled: true,
    aiLayer: 0.0,
    pointCloudDensity: 1.0,
    fiberCoupling: 0.5,

    // Geometry keys (setParams() marks the mesh dirty when these change)
    foldScale: 1.0,
    foldStrength: 0.16,
    fissureDepth: 0.52,
    lobeFoldBias: 1.0,
    corticalThickness: 0.11,
    networkTopology: 0.0,
    fiberSymmetry: 0.85, // [V3.3] Bilateral connectome symmetry (0=free, 1=mirrored)
    bundleCoherence: 0.6, // [V3.3] Tightness of fibers within a tract bundle
    connectomeVariant: 0.0, // [V3.3] 0=Anatomical (DTI tracts), 1=Reasoning Pathways
});

/**
 * A fresh, mutable copy of the defaults for a renderer instance.
 * @returns {import('./types.js').RendererParams}
 */
export function createDefaultRendererParams() {
    return { ...DEFAULT_RENDERER_PARAMS };
}
