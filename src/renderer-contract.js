// src/renderer-contract.js
// [Neuro-Weaver] JSDoc-only facade contract shared by BrainRenderer (WebGPU,
// brain-renderer.js) and BrainRendererWebGL (brain-renderer-webgl.js).
//
// This file has no runtime exports. Two checks hold the backends to it:
//   - `npm run check:facade` (scripts/check-renderer-facade.mjs) greps each
//     backend's mixin files for every method name below. This is the only
//     thing that catches a method *missing* from one backend: the methods are
//     attached by applyXMethods() mixins, which tsc cannot see on the class,
//     so `@implements` on either class would prove nothing. Keep the grep.
//   - `npm run typecheck` checks a facade method's *signature* where it is
//     defined: WebGL mixin literals via `@satisfies {WebGLMixin}`
//     (src/brain-renderer-webgl/types.js), WebGPU methods that carry
//     `@type {BrainRendererFacade['name']}`.
//
// `docs/webgl-fallback.md` "Shared Contracts" / "Capability Matrix" sections
// are the human-readable mirror of this list — keep them in sync.

/**
 * The renderer surface `main.js`, `RoutinePlayer`, the BCI bridge, WebXR,
 * Double Mirror session capture/replay, SynaptiX, and PaintController are
 * allowed to call on *either* backend without a capability check first.
 *
 * A method landing here is a promise: every new BrainRenderer feature that
 * belongs on this list needs an implementation (even a reduced one, per
 * `docs/webgl-fallback.md`) on both `BrainRenderer` and `BrainRendererWebGL`
 * before it ships. Backend-specific extensions (WebGPU pipeline internals,
 * WebGL debug/XR helpers) do not belong here — see the notes at the bottom
 * of this file instead.
 *
 * @typedef {Object} BrainRendererFacade
 * @property {HTMLCanvasElement} canvas
 * @property {boolean} isRunning
 * @property {boolean} frameHeld - While true neither backend schedules animation frames; a check draws them with `renderFrame()` (src/frame-stepper.js).
 * @property {import('./types.js').RendererParams} params
 * @property {number} voxelDim - [Field Resolution] Current grid resolution; runtime, not a constant. Change it with `setVoxelDim()`.
 * @property {number} voxelCount
 * @property {boolean} wasmMode
 * @property {number} zoom
 * @property {number} targetZoom
 * @property {number} fov
 * @property {number} targetFov
 * @property {{x: number, y: number}} rotation
 * @property {{x: number, y: number}} targetRotation
 * @property {Readonly<import('./renderer-capabilities.js').RendererCapabilities>} capabilities - [Capabilities] What this device can run, frozen: `supportedVoxelDims` (the Field Resolution selector disables the rest), `clipmapSupported`/`clipmapReason`, `corticalPatchSupported`/`corticalPatchReason`, `maxCortexTriangles`, `timestampQuery`, `hdrOutput`, `asyncPipelines`, `contextLossRecovery`, the active `limits`, the `shortfalls` the adapter could not grant, and `adapter` vendor/architecture for bug reports. Conservative (`initialized: false`) until `initialize()` resolves; replaced — never mutated — by a reinitialize or a WebGL2 context restore, so read it fresh rather than caching it. Built by src/renderer-capabilities.js on both backends.
 *
 * @property {() => Promise<void>} initialize - Acquire the backend context (GPU device / WebGL2 context) and build initial GPU-side resources.
 * @property {() => void} start - Begin the render loop (sets `isRunning = true`).
 * @property {() => void} stop - Stop the render loop (sets `isRunning = false`).
 * @property {() => void} destroy - Permanently tear down: stop the loop, remove the canvas input listeners (one AbortController per renderer), set `isDestroyed`, and (WebGPU) free GPU resources. Idempotent. The factory calls it on a backend whose `initialize()` failed before falling back, so input is never handled twice.
 * @property {(timestamp?: number) => void} renderFrame - Draw one frame, scheduling nothing. With an animation-frame timestamp the field takes the steps due by then (0 to MAX_SUBSTEPS, src/sim-clock.js); without one, exactly one step. Throws what the frame throws (`render()` guards it).
 * @property {(timestamp?: number) => void} render - `renderFrame()`, then schedule the next. Normally driven by `start()`'s internal `requestAnimationFrame` loop, not called directly by app code.
 *
 * @property {(newParams: Partial<import('./types.js').RendererParams>) => void} setParams - Merge params; flags `geometryDirty` when a geometry-affecting key changes.
 * @property {(newParams: Partial<import('./types.js').RendererParams>) => void} setSynaptiXParams - Alias of `setParams()` used by SynaptiX call sites.
 * @property {() => number} getFitZoom - [Camera] Zoom (camera distance) at which the whole brain fits the viewport at the current FOV and canvas aspect. Routine/XR presets resolve their `'fit'` zoom through it.
 * @property {() => void} frameBrain - [Camera] Re-enter auto-framing: zoom to `getFitZoom()` and keep tracking it across resizes until something else writes `targetZoom` (wheel, routine, XR, router).
 * @property {(preset?: {rotation?: {x?: number, y?: number}, zoom?: number, fov?: number}) => void} setCameraParams - Write *target* camera state; the render loop's smoothing drives the transition. Used by RoutinePlayer camera events, the reactivity router's scroll-zoom binding, and WebXR viewpoint presets.
 *
 * @property {(targetX: number, targetY: number, targetZ: number, intensity: number, duration?: number, radius?: number|null, erase?: boolean, decayHalfLife?: number) => void} injectStimulus - Queue a signal pulse at a voxel-space coordinate (paint gestures, routine stimulus events, BCI-driven region injection) for the next field step. Injections made between two steps all apply, up to 8 per step (docs/tensor-physics.md §12.3).
 * @property {(intensity: number) => void} injectElectrical - [Phase] Electrical shock overlay intensity.
 * @property {(intensity: number) => void} injectMercury - [Phase] Heavy-metal accumulation overlay intensity.
 * @property {(center: number[], radius: number) => void} triggerLesion - Stroke/lesion effect centered at a voxel-space coordinate.
 * @property {(center: number[], strength?: number, radius?: number, durationMs?: number) => void} triggerTMS - [Phase 17] Timed TMS pulse, `durationMs` of simulated time: a sine envelope on `params.tmsPulse`, injecting a tenth of it on every field step. A routine `tms` event calls this unconditionally on whichever backend is active (`src/routine-handlers/core.js`) — it must exist on both.
 * @property {() => void} cancelTMS - End a running TMS pulse.
 * @property {() => void} calmState - Reset the modulator/visual params to their resting defaults and end a TMS pulse.
 * @property {() => void} resetActivity - Zero the field and drop queued stimuli.
 * @property {() => void} updateAltitudeState - Re-derive the altitude/hypoxia params after `params.altitude` changed. The model advances by itself, one field step at a time (src/sim-frame.js).
 *
 * @property {(float32Array: Float32Array) => void} setVoxelData - Upload a full `voxelDim`³ human tensor frame (BCI/session playback/TensorPlayer). The array length must equal `voxelCount`.
 * @property {() => Promise<Float32Array>} getVoxelDataSnapshot - Read back the current human tensor. Always returns a Promise: WebGPU awaits a GPU buffer copy; WebGL resolves immediately from its cached tensor.
 * @property {(float32Array: Float32Array) => boolean} setPartnerTensorData - Upload a full `voxelDim`³ SynaptiX partner/AI tensor frame.
 * @property {(float32Array: Float32Array) => boolean} setAITensorData - Deprecated alias of `setPartnerTensorData()`.
 * @property {(dim: number) => boolean} setVoxelDim - [Field Resolution] Change the neural field's grid resolution at runtime to a member of `SUPPORTED_VOXEL_DIMS` (src/voxel-dim.js). Rebuilds every dim-sized buffer, bind group and the geometry's fiber-affinity map, trilinearly resampling the live field so the simulation continues rather than resetting. Returns false if already at `dim`; throws on an unsupported dimension, or (WebGPU) on a device whose limits cannot hold the larger field. Both backends implement it — the WebGL2 fallback steps the field on the CPU, so the cost scales with dim³ there (see docs/webgl-fallback.md).
 * @property {() => number} getVoxelDim - [Field Resolution] The field's current grid resolution. Equivalent to reading `voxelDim`.
 * @property {(atlas: import('./anatomy/region-atlas.js').RegionAtlas|null) => Readonly<import('./anatomy/region-atlas.js').RegionAtlas>} setRegionAtlas - [Anatomy] Replace the region atlas every stepper reads its regional physics from (docs/tensor-physics.md §3.1, docs/anatomy.md): a per-voxel label volume plus its region table, built with `createRegionAtlas()` (src/anatomy/region-atlas.js). `null` restores the procedural default. An atlas at another resolution is regenerated (rule-based) or mode-filtered (label volume) to `voxelDim`, and `setVoxelDim()` does the same to the atlas in effect. Throws on an invalid atlas before anything changes. Returns the atlas now in effect. WebGPU uploads it to the coarse step, the brick and the render shaders, and to the WASM engine when on; the WebGL2 fallback hands it to the CPU stepper.
 * @property {() => Readonly<import('./anatomy/region-atlas.js').RegionAtlas>} getRegionAtlas - [Anatomy] The region atlas in effect, at `voxelDim`.
 * @property {(mesh: Readonly<import('./anatomy/cortex-mesh.js').CortexMesh>|null) => void} setCortexMesh - [Anatomy] Draw a loaded cortex (docs/anatomy.md), built with `createCortexMesh()` (src/anatomy/cortex-mesh.js), in place of the procedural surface; `null` restores that. Every style draws it. The renderer keeps the mesh, so a device loss, a context restore, `setVoxelDim()` and a geometry rebuild bring it back. Of the tracts and cells, those inside it are drawn. The field and the region atlas do not change. Replaces `capabilities`: the cortical patch is off while a cortex is loaded (`corticalPatchReason`).
 * @property {() => Readonly<import('./anatomy/cortex-mesh.js').CortexMesh>|null} getCortexMesh - [Anatomy] The loaded cortex, or null for the procedural surface.
 * @property {(options?: {enabled?: boolean, focus?: 'auto'|'camera'|'stimulus', autoQuality?: boolean, budgetMs?: number, patch?: boolean, nudge?: number, jobBudgetMs?: number}) => boolean} setClipmapOptions - [Clipmap] Configure the fine brick (docs/field-resolution.md §7): master switch, focus policy (`auto` follows a recent stimulus, else the camera), whether GPU budget pressure may lower its quality tier, the GPU budget, the Phase C cortical-patch swap, and the coarse-coupling nudge. Throws on an invalid value on both backends. Returns whether the backend can run the brick at all — WebGPU `true` (unless the device refused it); the WebGL2 fallback records the options and returns `false` (the brick is WebGPU-only there).
 * @property {() => Object} getClipmapState - [Clipmap] Snapshot for the HUD: `supported` / `reason`, `active`, `mode` (`off`/`interpolate`/`simulate`), quality `tier`, zoom `weight`, brick `origin`/`center`, affinity-bake and cache progress, cortical-patch state, and the budget governor. WebGL2 always reports `supported: false`.
 * @property {() => Object} getFrameTimings - [Clipmap] Last measured frame cost: WebGPU reads `GPUTimer` (`renderMs` = scene + post, `computeMs` = coarse field + brick, per-pass `fieldMs`/`brickMs`/`sceneMs`/`postMs`, `statsMs` = the last field-statistics pass, `null` without `timestamp-query`) plus the rAF interval and the budget governor's `pressure`/`lodLoad`; WebGL2 reports the rAF interval and its CPU field-step time, never GPU time.
 * @property {(quality: import('./render-scale.js').RenderQuality) => void} setRenderQuality - [Render Scale] Canvas pixels per CSS pixel: `high` is the display's own density (capped at 2), `medium` / `low` a fraction of it, `auto` (default) `high` lowered while drawing is over budget, never below one pixel per CSS pixel. Throws on anything else.
 * @property {() => {quality: import('./render-scale.js').RenderQuality, maxPixelRatio: number, pixelRatio: number, level: number}} getRenderScaleState - [Render Scale] The setting and the ratio in effect.
 * @property {() => import('./telemetry/field-stats.js').FieldStats|null} getFieldStats - [Telemetry] The newest region statistics of the human and AI fields (docs/field-telemetry.md): per atlas label, per lobe and for the whole volume, with the simulated `time` they describe. Null until the first sample. Never blocks; calling it is what keeps samples coming (10 per simulated second), so keep asking rather than caching. WebGPU reduces the field in a compute pass and the result trails the field by a frame or two; WebGL2 computes it on the CPU.
 * @property {(fn: (stats: import('./telemetry/field-stats.js').FieldStats) => void, options?: { hz?: number }) => () => void} subscribeFieldStats - [Telemetry] Call `fn` with each sample, up to `hz` (default 10, at most 60) times per simulated second. Returns the unsubscribe function.
 * @property {(target: { label: number }|{ region: string }|null) => void} setRegionHighlight - [Telemetry] Tint one atlas label, or one lobe (`frontal`, `occipital`, `parietal`, `temporal`, `deep`), in the 3D view; null clears it. Throws on an unknown region.
 * @property {(state: Object) => void} setSynaptiXCoupling - Record the latest human/AI regional coupling snapshot for resonance-driven visuals.
 * @property {(opts?: {warmupFrames?: number, sampleFrames?: number}) => Promise<{singleMedianMs: number, dualMedianMs: number, frameTimeRatio: number}>} benchmarkSynaptiX - Measure single- vs dual-avatar frame cost.
 *
 * @property {() => Promise<boolean>} enableWasmMode - Attempt to switch tensor evolution to the C++/WASM engine; resolves false (and stays on the existing backend's own stepper) when unavailable.
 * @property {() => void} disableWasmMode - Return to the backend's own tensor stepper (WebGPU compute shader / CPU reference).
 * @property {(steps?: number) => Promise<{steps: number, elapsedMs: number, stepsPerSec: number}|null>} runWasmBenchmark - Time `steps` WASM field steps. Asynchronous: the engine runs in a Worker (src/wasm-engine-proxy.js). Resolves null when the WASM engine is not loaded — always on WebGL2, which has no WASM path.
 *
 * @property {(name: string, opts?: Object) => boolean} selectPathway - Toggle a named connectome pathway selection on/off.
 * @property {(name: string, blocked: boolean) => void} setPathwayBlocked - Mark a pathway as lesioned/blocked without changing its selection.
 * @property {(name: string, opts?: Object) => void} pulsePathway - One-shot traveling pulse along a selected pathway.
 * @property {() => Object} getPathwayState - Current pathway selection/blocked-state snapshot.
 * @property {() => Object} getPathwayRenderState - Per-frame pathway animation state consumed by routine/session code.
 *
 * @property {(target: number[]|null, intensity?: number) => number} spawnImmuneParticles - Seed a leukocyte migration surge at a site (defaults to the last stimulus site).
 * @property {() => void} clearImmuneParticles - Clear all active immune particles.
 */

/**
 * Extensions implemented by only one backend today. Calling one of these
 * without a capability check (`renderer.method?.(...)`, `renderer.backendType`,
 * or an explicit try/catch) is a bug — app code must degrade gracefully, the
 * way `main-renderer-setup.js` and `synaptix-engine.js` already do with `?.()`.
 *
 * WebGPU-only (`BrainRenderer`): dispose(), reinitialize(), handleDeviceLost(),
 * reconfigure(), getSynaptiXPerformanceStats() (WebGL implements this one too,
 * but with a different stat shape — see docs/webgl-fallback.md),
 * readBrickSnapshot() ([Clipmap] reads the fine brick's render copy back for
 * verification — resolves null while the brick is off), setHdrOutput(enabled)
 * ([HDR] async; resolves false unless `capabilities.hdrOutput` and the display
 * still reports HDR), getPipelineStatus() ([Async Pipelines] which pipeline
 * groups are compiling / ready / failed — also dispatched as the
 * 'neuroweaver:pipelines' canvas event), loadPipelineGroup() /
 * ensurePipelineGroup(), `shaderDiagnostics` (latest `[shader <label>] line:col`
 * messages — also the 'neuroweaver:shader-diagnostics' canvas event), and every
 * `init*`/`build*`/pipeline-internal method (initComputeResources,
 * buildCorePipelines, buildConnectomePipelines, initClipmap, …).
 *
 * WebGL2-only (`BrainRendererWebGL`): setDebugOptions(), getDebugOptions(),
 * resize(), beginXRFrame(), drawXRView() (WebXR requires the WebGL2 backend —
 * see webxr-manager.js), onContextLost / onContextRestored (optional app hooks
 * around a WebGL context loss; the backend recovers by itself —
 * brain-renderer-webgl/context.js), and the draw-/build-/update-prefixed
 * rendering internals.
 *
 * See docs/webgl-fallback.md for the full feature by backend capability matrix.
 * @typedef {never} BrainRendererBackendExtensions
 */

/**
 * Runtime state app code may read off either backend without a capability
 * check, but which is backend-specific or optional. Typing these is what
 * makes misuse a type error: e.g. `GPUDevice.lost` is a *Promise* (always
 * truthy), so `if (renderer.device.lost)` is flagged by tsc — device loss is
 * `isContextLost`, set by the WebGPU backend's handleDeviceLost().
 *
 * @typedef {Object} BrainRendererRuntimeState
 * @property {'webgpu'|'webgl'} [backendType] - Which backend this is.
 * @property {GPUDevice|null} [device] - WebGPU only; null after dispose().
 * @property {boolean} [isContextLost] - True while the GPU context is gone. WebGPU: once the device was lost, until reinitialize(). WebGL2: between 'webglcontextlost' and the automatic rebuild on 'webglcontextrestored'.
 * @property {boolean} [isDestroyed] - Set once destroy() has run.
 * @property {((error: unknown) => void)|null} [onRenderFailed] - App hook, both backends: the render loop threw on every frame and was stopped (src/frame-guard.js), or a WebGL context restore failed. main-gpu-recovery.js shows the error card.
 * @property {import('./sim-clock.js').SimClock} [simClock] - [Sim Clock] Simulated time: `time`, `stepCount`, `speed`, `paused`, `droppedTime`.
 * @property {Set<(seconds: number) => void>} [simListeners] - [Sim Clock] Called with the simulated seconds passed, before every field step. RoutinePlayer's clock.
 * @property {number|null} [frameHandle] - The pending requestAnimationFrame of the render loop.
 * @property {number} [framesRendered] - Frames submitted/drawn since construction. render-watchdog.js reads it: a backend whose init succeeded but whose count never advances is shown the error card instead of a blank canvas.
 * @property {Object|null} [xrSession] - WebGL2 only (WebXR).
 * @property {boolean} [xrPresenting] - WebGL2 only (WebXR).
 * @property {'webgpu'|'webgl'} [requestedRenderer] - The backend that was asked for (brain-renderer-factory.js).
 * @property {string|null} [rendererFallbackReason] - Why the other backend is in use, if it is.
 * @property {import('./synaptix-engine.js').SynaptiXEngine} [synaptixEngine] - Set by main-synaptix-integration.js; the render loops ask it for coupling state.
 * @property {() => { wireframe: boolean, tensorField: boolean, isolate: string }} [getDebugOptions] - WebGL2 only.
 * @property {(options: { wireframe?: boolean, tensorField?: boolean, isolate?: string }) => void} [setDebugOptions] - WebGL2 only.
 * @property {() => Object} [getSynaptiXPerformanceStats] - Frame cost with one and two avatars.
 * @property {{ buildFeatures?: { simd128: boolean }|null, threadCount?: number, handoff?: string|null, unavailableReason?: string|null }|null} [wasmEngine] - WebGPU only, once WASM mode was asked for.
 * @property {(params: Object) => void} [setCameraParams]
 */

/**
 * What RoutinePlayer and other app code should type a renderer reference as.
 * @typedef {BrainRendererFacade & BrainRendererRuntimeState} AppRenderer
 */

export {};
