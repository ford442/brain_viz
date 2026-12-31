// @ts-check
// brain-renderer.js
// Verified Neuro-Weaver V2.6 Implementation
import { WasmEngineProxy } from './wasm-engine-proxy.js';
import { applyPipelineMethods } from './brain-renderer/pipelines.js';
import { applyGeometryMethods } from './brain-renderer/geometry.js';
import { applyStimulusMethods } from './brain-renderer/stimulus.js';
import { applyUniformsMethods } from './brain-renderer/uniforms.js';
import { applyRenderLoopMethods } from './brain-renderer/render-loop.js';
import { applyCoreMethods } from './brain-renderer/core-methods.js';
import { applySynaptiXBridgeMethods } from './brain-renderer/synaptix-bridges.js';
import { applyPathwayMethods, createPathwayState } from './pathway-renderer.js';
import { applyResolutionMethods } from './brain-renderer/resolution.js';
import { applyClipmapMethods } from './brain-renderer/clipmap.js';
import { applyRegionAtlasMethods } from './brain-renderer/region-atlas.js';
import { defaultRegionAtlas } from './anatomy/atlas-state.js';
import { applyCameraFramingMethods } from './camera-framing.js';
import { SimClock } from './sim-clock.js';
import { applySimulationMethods } from './sim-frame.js';
import { StimulusQueue } from './stimulus-queue.js';
import { RenderScale, applyRenderScaleMethods } from './render-scale.js';
import { applyFieldPassMethods } from './brain-renderer/field-pass.js';
import { applyFieldStatsMethods } from './brain-renderer/field-stats.js';
import { applyFieldTelemetryMethods } from './telemetry/field-telemetry.js';
import { FieldStatsSampler } from './telemetry/field-stats-sampler.js';
import { DEFAULT_VOXEL_DIM, voxelCountFor } from './voxel-dim.js';
import { createDefaultRendererParams } from './renderer-params.js';
import { pendingCapabilities } from './renderer-capabilities.js';

/**
 * WebGPU renderer. Implements the shared `BrainRendererFacade` documented in
 * `src/renderer-contract.js` — the app-facing surface `main.js`, `RoutinePlayer`,
 * the BCI bridge, WebXR, Double Mirror sessions, and SynaptiX call on either
 * backend interchangeably. See `docs/webgl-fallback.md` for the capability
 * matrix against `BrainRendererWebGL`.
 *
 * Not declared with `@implements`: most facade methods are attached to
 * `BrainRenderer.prototype` by the `applyXMethods()` mixins below, and
 * TypeScript's structural check for `@implements` cannot see across that
 * module boundary — it would just report every mixin method as "missing".
 * `scripts/check-renderer-facade.mjs` (`npm run check:facade`) enforces the
 * contract instead, by name, against both backends' source files.
 */
export class BrainRenderer {
    /**
     * @param {HTMLCanvasElement} canvas
     */
    constructor(canvas) {
        this.canvas = canvas;
        this.adapter = null;
        this.device = null;
        /** Devices dispose() destroyed on purpose; their 'destroyed' loss is not an error. @type {WeakSet<GPUDevice>} */
        this._retiredDevices = new WeakSet();
        this.context = null;
        this.gpuFeatures = new Set();
        this.isContextLost = false;
        // Optional app-level hook invoked by handleDeviceLost() after the
        // renderer has released its GPU objects (see main-gpu-recovery.js).
        this.onDeviceLost = null;
        /** @type {((error: unknown) => void)|null} Called when the render loop gave up (src/frame-guard.js). */
        this.onRenderFailed = null;
        /** @type {import('./frame-guard.js').FrameGuard|undefined} */
        this._frameGuard = undefined;
        /** Frames submitted to `device` that it has not finished (render-loop.js). @type {{ device: GPUDevice|null, frames: number, doneAt: number }} */
        this._inFlight = { device: null, frames: 0, doneAt: 0 };
        /** @type {number|null} Pending requestAnimationFrame of the render loop. */
        this.frameHandle = null;
        this.lastGPUError = null;
        // [Capabilities] What this device can run (src/renderer-capabilities.js).
        // Conservative until initialize() negotiates the device; frozen, and
        // replaced rather than mutated.
        this.capabilities = pendingCapabilities('webgpu');
        /** What the device can do whatever is loaded (setCortexMesh() narrows `capabilities`). */
        this.deviceCapabilities = this.capabilities;
        // [Anatomy] The loaded cortex; null draws the procedural surface (setCortexMesh()).
        /** @type {Readonly<import('./anatomy/cortex-mesh.js').CortexMesh>|null} */
        this.cortexMesh = null;
        // [Async Pipelines] Formats the scene and the swap chain render to
        // (equal; rgba16float while HDR output is on — setHdrOutput()).
        /** @type {GPUTextureFormat|null} */
        this.sceneFormat = null;
        /** @type {GPUTextureFormat|null} */
        this.canvasFormat = null;
        this.hdrOutput = false;
        /** @type {import('./brain-renderer/shader-diagnostics.js').ShaderDiagnostic[]} */
        this.shaderDiagnostics = [];

        // Pipelines
        this.pipeline = null;      // Solid Mesh
        this.fiberPipeline = null; // Lines
        this.somaPipeline = null;  // Instanced Spheres (Somas)
        this.sparkPipeline = null; // Emissive Sparks
        this.postPipeline = null;  // [Phase 7] Cinematic Post-Process
        
        this.rotation = { x: 0, y: 0 };
        this.targetRotation = { x: 0.3, y: 0 };
        this.zoom = 3.5;
        this.targetZoom = 3.5; // [Neuro-Weaver] Smooth Zoom Target
        // [Camera] Fit-to-brain framing; the first syncAutoFrame() (render loop) replaces 3.5.
        this.autoFrame = true;
        this.autoFrameZoom = NaN;
        this.fov = Math.PI / 4;
        this.targetFov = Math.PI / 4;
        this.time = 0;
        this.pathwayState = createPathwayState();
        this.pathwaySelections = [];
        this.isRunning = false;
        /** True while a check steps frames by hand (src/frame-stepper.js): none are scheduled. */
        this.frameHeld = false;
        /** Frames submitted to the GPU (render-watchdog.js reads it to tell "initialised" from "rendering"). */
        this.framesRendered = 0;
        this.tensorPlaybackMode = false; // [BCI] When true, compute shader skipped; TensorPlayer drives the voxel buffer
        this.geometryRows = 80;
        this.geometryCols = 50;
        this.geometryDirty = false;
        this.geometryRebuildIntervalMs = 80;
        this.lastGeometryRebuildTime = 0;
        this.lastGeometryGenerationMs = 0;

        // [Phase 1 WASM] Hybrid simulation mode.
        // When wasmMode is true the C++ BrainTensorEngine drives the tensor physics
        // instead of the WebGPU compute shader.  Falls back to WebGPU automatically
        // if the WASM build has not been run or the browser does not support it.
        // [Phase D] The engine runs in a dedicated Worker; this is its main-thread
        // proxy (src/wasm-engine-proxy.js), and the field arrives a frame late.
        this.wasmMode   = false;
        this.wasmEngine = new WasmEngineProxy(DEFAULT_VOXEL_DIM); // lazy-initialised on first enable

        // Shared with the WebGL backend: src/renderer-params.js.
        this.params = createDefaultRendererParams();

        // Voxel Grid Settings
        // [Field Resolution] Runtime, not a constant: setVoxelDim() rebuilds
        // every dim-sized GPU buffer, bind group and WASM engine. The device
        // is provisioned for MAX_VOXEL_DIM up front (see gpu-context.js) so a
        // switch never needs a new device. Default is unchanged at 32³.
        this.voxelDim = DEFAULT_VOXEL_DIM;
        this.voxelCount = voxelCountFor(this.voxelDim);
        // [Telemetry] Private: the CPU copy of the field, which GPU steps leave
        // behind. App code reads getFieldStats() or getVoxelDataSnapshot().
        this._lastHumanTensor = new Float32Array(this.voxelCount);
        /** Whether that copy is the newest field: true until the next GPU step. */
        this._cpuFieldIsNewest = true;
        this._lastAITensor = new Float32Array(this.voxelCount);
        // [Anatomy] §3.1 The region atlas the field's regional physics comes
        // from — the procedural lobes until setRegionAtlas() replaces them.
        this.regionAtlas = defaultRegionAtlas(this.voxelDim);
        this.synaptixCouplingState = null;
        // [Telemetry] Region statistics (docs/field-telemetry.md).
        this.fieldStats = new FieldStatsSampler();
        /** highlightCode() of the region the Scope tab points at. */
        this.regionHighlight = 0;

        // [Sim Clock] Simulated time and what each field step consumes, shared by
        // both backends (docs/tensor-physics.md §12, src/sim-frame.js).
        this.simClock = new SimClock();
        /** Called with the simulated seconds passed, before each field step (RoutinePlayer). @type {Set<(seconds: number) => void>} */
        this.simListeners = new Set();
        this.stimulusQueue = new StimulusQueue();
        /** The latest injection. The field reads stimulusQueue. */
        this.stimulus = { pos: [0, 0, 0], injectedAt: Number.NEGATIVE_INFINITY };
        /** Pulse started by triggerTMS(). @type {import('./sim-frame.js').TmsPulse|null} */
        this.tms = null;
        this._altitudeInternal = { activationSteps: 0 };
        /** Real seconds since the last frame; undefined on a manual one. @type {number|undefined} */
        this.frameSeconds = undefined;
        // [Render Scale] Pixels per CSS pixel (src/render-scale.js).
        this.renderScale = new RenderScale();
        /** This frame's field steps (field-pass.js). @type {ArrayBuffer[]} */
        this._plannedSteps = [];
        /** @type {Record<string, GPUBindGroup>} */
        this._fieldAlternates = {};
        /** Upper bound on a step's GPU time where there are no timestamps. @type {number|null} */
        this._gpuStepMsBound = null;

        this.renderTarget = null;
        this.sampler = null;
        this.postBindGroup = null;

        // [Clipmap] Fine-brick + cortical-patch policy (src/clipmap/). GPU
        // objects are created in initialize(); see brain-renderer/clipmap.js.
        // @ts-expect-error attached by applyClipmapMethods() below.
        this.createClipmapController();

        // @ts-expect-error setupInputHandlers is attached to the prototype by
        // applyCoreMethods() below, after this class body — not visible to TS.
        this.setupInputHandlers();
    }
}

applyPipelineMethods(BrainRenderer);
applyGeometryMethods(BrainRenderer);
applyStimulusMethods(BrainRenderer);
applyUniformsMethods(BrainRenderer);
applyRenderLoopMethods(BrainRenderer);
applyCoreMethods(BrainRenderer);
applySynaptiXBridgeMethods(BrainRenderer);
applyPathwayMethods(BrainRenderer);
applyResolutionMethods(BrainRenderer);
applyClipmapMethods(BrainRenderer);
applyRegionAtlasMethods(BrainRenderer);
applyCameraFramingMethods(BrainRenderer);
applyFieldPassMethods(BrainRenderer);
applyFieldStatsMethods(BrainRenderer);
applyFieldTelemetryMethods(BrainRenderer);
applySimulationMethods(BrainRenderer);
applyRenderScaleMethods(BrainRenderer);
