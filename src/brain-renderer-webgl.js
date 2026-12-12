// @ts-check
import { createDefaultRendererParams } from './renderer-params.js';
import { applyPathwayMethods, createPathwayState } from './pathway-renderer.js';
import { applyCameraFramingMethods } from './camera-framing.js';
import { createImmunePool } from './immune-particles.js';
import { applyGeometryMethods } from './brain-renderer-webgl/geometry.js';
import { applyImmuneMethods } from './brain-renderer-webgl/immune.js';
import { applyStateMethods } from './brain-renderer-webgl/state.js';
import { applyTensorSimMethods } from './brain-renderer-webgl/tensor-sim.js';
import { applyDynamicBufferMethods } from './brain-renderer-webgl/dynamic-buffers.js';
import { applyDrawMethods } from './brain-renderer-webgl/draw.js';
import { applyLifecycleMethods } from './brain-renderer-webgl/lifecycle.js';
import { applyResolutionMethods } from './brain-renderer-webgl/resolution.js';
import { applyClipmapMethods } from './brain-renderer-webgl/clipmap.js';
import { applyRegionAtlasMethods } from './brain-renderer-webgl/region-atlas.js';
import { defaultRegionAtlas } from './anatomy/atlas-state.js';
import { applyContextMethods, releaseGLResources, webglContextAttributes } from './brain-renderer-webgl/context.js';
import { pendingCapabilities } from './renderer-capabilities.js';
import { DEFAULT_VOXEL_DIM, voxelCountFor } from './voxel-dim.js';
import { BRIDGE_MAX_VERTICES } from './multi-brain-layout.js';

/**
 * WebGL2 fallback/debug renderer. Implements the shared `BrainRendererFacade`
 * documented in `src/renderer-contract.js` — see `BrainRenderer`'s class
 * comment in `brain-renderer.js` for why this isn't declared with
 * `@implements`, and `docs/webgl-fallback.md` for the capability matrix
 * against the WebGPU backend.
 */
export class BrainRendererWebGL {
    constructor(canvas) {
        this.canvas = canvas;
        this.gl = null;
        this.backendType = 'webgl';
        this.usingWebGL = true;
        this.usingWebGPU = false;
        this.device = null;
        this.context = null;
        this.rendererFallbackReason = null;
        // [Capabilities] Conservative until initialize(); see src/renderer-capabilities.js.
        this.capabilities = pendingCapabilities('webgl');
        // Set between 'webglcontextlost' and 'webglcontextrestored' (brain-renderer-webgl/context.js).
        this.isContextLost = false;
        /** @type {(() => void)|null} Optional app hooks around a context loss. */
        this.onContextLost = null;
        /** @type {(() => void)|null} */
        this.onContextRestored = null;
        /** Whether the loop was running when the context was lost (resume on restore). */
        this._resumeAfterRestore = false;
        /** @type {AbortController|null} Removes the context-loss listeners on destroy(). */
        this._contextAbort = null;

        this.rotation = { x: 0, y: 0 };
        this.targetRotation = { x: 0.3, y: 0 };
        this.zoom = 3.5;
        this.targetZoom = 3.5;
        // [Camera] Fit-to-brain framing; the first syncAutoFrame() (render loop) replaces 3.5.
        this.autoFrame = true;
        this.autoFrameZoom = NaN;
        this.fov = Math.PI / 4;
        this.targetFov = Math.PI / 4;
        this.camera = { zoom: this.zoom };
        this.time = 0;
        this.pathwayState = createPathwayState();
        this.pathwaySelections = [];
        this.isRunning = false;
        /** Frames drawn (render-watchdog.js reads it to tell "initialised" from "rendering"). */
        this.framesRendered = 0;
        this.tensorPlaybackMode = false;
        this.geometryRows = 80;
        this.geometryCols = 50;
        this.geometryDirty = false;
        this.geometryRebuildIntervalMs = 80;
        this.lastGeometryRebuildTime = 0;
        this.lastGeometryGenerationMs = 0;
        this.wasmMode = false;
        this.params = createDefaultRendererParams(); // shared with WebGPU: src/renderer-params.js
        // [Field Resolution] Runtime, not a constant — see setVoxelDim() in
        // ./brain-renderer-webgl/resolution.js. Default unchanged at 32³.
        this.voxelDim = DEFAULT_VOXEL_DIM;
        this.voxelCount = voxelCountFor(this.voxelDim);
        this._lastHumanTensor = new Float32Array(this.voxelCount);
        this._lastAITensor = new Float32Array(this.voxelCount);
        this.synaptixCouplingState = null;
        this._nextHumanTensor = new Float32Array(this.voxelCount);
        // [Anatomy] §3.1 The region atlas the CPU field steps with — the
        // procedural lobes until setRegionAtlas() replaces them.
        this.regionAtlas = defaultRegionAtlas(this.voxelDim);
        this._altitudeInternal = {
            activationTime: 0,
            lastAltitude: 0.0
        };
        this.stimulus = {
            pos: [0, 0, 0],
            active: 0.0,
            electricalActive: 0.0,
            mercuryActive: 0.0,
            // [Paint Energy]
            radius: 0.0,
            erase: false,
            decayHalfLife: 0.0,
            lastDecayTime: 0,
            injectedAt: Number.NEGATIVE_INFINITY
        };
        // [Paint Energy] Guards the orbit-drag mouse handlers below so a
        // paint stroke on the canvas doesn't also rotate the camera.
        this.paintModeActive = false;
        this.debugOptions = {
            wireframe: false,
            tensorField: true,
            isolate: 'all'
        };

        this.geometry = null;
        this.baseVertices = null;
        this.baseNormals = null;
        this.baseIndices = null;
        this.baseFiberVertices = null;
        this.baseFiberPaths = null;
        this.baseFiberMeta = null;
        this.basePathwayMeta = null;
        this.baseSomaInstances = null;
        this.fiberAffinityData = null;
        // [Tensor Physics] Unit-normalised copy of fiberAffinityData, rebuilt by
        // prepareFiberAffinities() whenever geometry changes, plus the step
        // counter that seeds the field's voxel hash.
        this._normalizedFiberAffinity = null;
        this._tensorFrame = 0;
        this.tensorPointPositions = null;
        this.tensorPointColorSize = null;
        this.meshPositions = null;
        this.meshColors = null;
        this.partnerMeshPositions = null;
        this.partnerMeshColors = null;
        this.fiberColors = null;
        this.pathwayEmissions = null;
        this.somaColorSize = null;

        this.meshProgram = null;
        this.pointProgram = null;
        this.meshVao = null;
        this.partnerMeshVao = null;
        this.wireVao = null;
        this.fiberVao = null;
        this.tensorVao = null;
        this.somaVao = null;
        // [Phase 6] Simplified CPU immune particles. The fallback uses a
        // smaller pool than WebGPU (point sprites, integrated on the CPU).
        this.immunePool = createImmunePool(512);
        this.immuneVao = null;
        this.immuneDrawCount = 0;
        this.immunePositions = new Float32Array(this.immunePool.capacity * 3);
        this.immuneColorSize = new Float32Array(this.immunePool.capacity * 4);
        this.meshBuffers = {};
        this.frameHandle = null;
        this.bridgeVao = null;
        this.bridgeVertexCount = 0;
        this.bridgePositions = new Float32Array(BRIDGE_MAX_VERTICES * 3);
        this.bridgeColors = new Float32Array(BRIDGE_MAX_VERTICES * 3);
        this.synaptixPerformance = { singleWorkUnits: 0, dualWorkUnits: 0, workRatio: 1, frameTimes: [] };
        this.wireIndexCount = 0;
        // [Phase 17] Pulse started by triggerTMS(), decayed by _updateTms().
        /** @type {{center: number[], strength: number, radius: number, duration: number, startTime: number}|null} */
        this.tms = null;
        this._immuneSurgeSeed = 0;
        // [Clipmap] Read by getFrameTimings(); written by render() and
        // updateTensorSimulation(). Null until the first frame measures them.
        /** @type {number|null} */
        this._lastRenderAt = null;
        /** @type {number|null} */
        this._lastIntervalMs = null;
        /** @type {number|null} */
        this._lastFieldStepMs = null;
        /** @type {import('./clipmap/clipmap-controller.js').ClipmapOptions|null} */
        this._clipmapOptions = null;

        this.setupInputHandlers();
    }

    /** Canvas orbit/zoom input; see the WebGPU twin in brain-renderer/core-methods.js. */
    setupInputHandlers() {
        if (this._inputAbort) this._inputAbort.abort();
        this._inputAbort = new AbortController();
        const { signal } = this._inputAbort;
        let isDragging = false;
        let lastX = 0;
        let lastY = 0;
        this.canvas.addEventListener('mousedown', (e) => {
            if (this.paintModeActive) return;
            isDragging = true; lastX = e.clientX; lastY = e.clientY;
        }, { signal });
        this.canvas.addEventListener('mousemove', (e) => {
            if (this.paintModeActive) return;
            if (isDragging) {
                this.targetRotation.y += (e.clientX - lastX) * 0.01;
                this.targetRotation.x += (e.clientY - lastY) * 0.01;
                this.targetRotation.x = Math.max(-Math.PI / 2, Math.min(Math.PI / 2, this.targetRotation.x));
                lastX = e.clientX;
                lastY = e.clientY;
            }
        }, { signal });
        this.canvas.addEventListener('mouseup', () => { isDragging = false; }, { signal });
        this.canvas.addEventListener('wheel', (e) => {
            e.preventDefault();
            this.targetZoom = Math.max(2, Math.min(10, this.targetZoom + e.deltaY * 0.01));
        }, { signal, passive: false });
    }

    /**
     * Permanently tear the renderer down: stop the loop, remove its canvas
     * listeners (input and context loss) and delete every GL object it owns
     * (GL_RESOURCE_KEYS). Idempotent. The context itself belongs to the
     * canvas and is left for the browser to reclaim.
     * @type {import('./renderer-contract.js').BrainRendererFacade['destroy']}
     */
    destroy() {
        if (this.isDestroyed) return;
        this.isDestroyed = true;
        // @ts-expect-error stop is attached by applyLifecycleMethods() (brain-renderer-webgl/lifecycle.js).
        this.stop();
        if (this._inputAbort) { this._inputAbort.abort(); this._inputAbort = null; }
        if (this._contextAbort) { this._contextAbort.abort(); this._contextAbort = null; }
        if (this.gl) releaseGLResources(this, this.isContextLost ? null : this.gl);
    }

    /** @type {import('./renderer-contract.js').BrainRendererFacade['setCameraParams']} */
    setCameraParams({ rotation, zoom, fov } = {}) {
        if (rotation) {
            if (rotation.x !== undefined) this.targetRotation.x = rotation.x;
            if (rotation.y !== undefined) this.targetRotation.y = rotation.y;
        }
        if (zoom !== undefined) {
            this.targetZoom = Math.max(2, Math.min(10, zoom));
        }
        if (fov !== undefined) {
            this.targetFov = Math.max(0.1, Math.min(Math.PI - 0.1, fov));
        }
    }

    async initialize() {
        // Attributes and their rationale: brain-renderer-webgl/context.js.
        const gl = this.canvas.getContext('webgl2', webglContextAttributes());
        if (!gl) {
            throw new Error('WebGL2 is unavailable in this browser.');
        }
        this.gl = gl;
        this.context = gl;
        this.isContextLost = false;

        // @ts-expect-error installContextLossHandlers/buildGLResources/collectWebGLCapabilities
        // are attached by applyContextMethods() below — not visible to TS across
        // the mixin boundary, same as setupInputHandlers()/generate() elsewhere.
        this.installContextLossHandlers();
        // @ts-expect-error see above.
        this.buildGLResources();
        // @ts-expect-error see above.
        this.capabilities = this.collectWebGLCapabilities();
    }
}

applyGeometryMethods(BrainRendererWebGL);
applyImmuneMethods(BrainRendererWebGL);
applyStateMethods(BrainRendererWebGL);
applyTensorSimMethods(BrainRendererWebGL);
applyDynamicBufferMethods(BrainRendererWebGL);
applyDrawMethods(BrainRendererWebGL);
applyLifecycleMethods(BrainRendererWebGL);
applyPathwayMethods(BrainRendererWebGL);
applyResolutionMethods(BrainRendererWebGL);
applyClipmapMethods(BrainRendererWebGL);
applyRegionAtlasMethods(BrainRendererWebGL);
applyContextMethods(BrainRendererWebGL);
applyCameraFramingMethods(BrainRendererWebGL);
