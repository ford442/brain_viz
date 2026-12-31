# WebGL2 Fallback Renderer

## Purpose

The WebGL2 path is a secondary renderer for:

- agent-visible visual debugging
- CI and smoke checks in environments where WebGPU is hard to inspect
- feature-port work between CPU/reference rendering and the full WGSL pipeline

WebGPU remains the authoritative renderer for final visual quality.

## Tensor physics

The fallback does **not** have a simulation of its own. It used to: a simplified
wave/coupling/paint approximation in `src/brain-renderer-webgl/tensor-sim.js`
that was never a port of the WGSL compute shader and drifted further from it
with every new effect, so CI screenshots were rendering different physics from
the app.

`updateTensorSimulation()` now calls the shared CPU reference stepper in
`src/physics/tensor-field.js`, which implements
[`docs/tensor-physics.md`](./tensor-physics.md) — the same specification the
C++/WASM engine implements. `tensor-sim.js` keeps only what is genuinely
renderer-specific: field sampling, resonance, and the per-style colour ramps.

Two consequences worth knowing:

- The fallback is slower per frame than it was — it is running the real field
  (fiber-coupled anisotropic diffusion, criticality cascades, semi-Lagrangian
  advection) at 32³ on the CPU, not a cheap approximation. Measured at roughly
  15–25 ms per step in a browser JS engine, which puts a ceiling of about
  40–60 FPS on the fallback on hardware where rasterisation is free. In the
  headless CI configuration (SwiftShader, `--disable-gpu`) rasterisation
  dominates and the step is around a tenth of the frame, so the suite's timings
  are essentially unchanged. This is a debug and automation path; matching the
  real physics is worth more here than frame rate.
- `src/shaders/volumetric-compute.js` still differs from the CPU model in four
  documented places (the voxel hash, and three points where a GPU-convenient
  discontinuity cannot be reproduced consistently on two CPUs). See
  `docs/tensor-physics.md` §8 before treating a small difference between a
  WebGPU and a WebGL screenshot as a bug.

## Selection

- `?renderer=webgpu` forces the primary WebGPU path
- `?renderer=webgl` forces the WebGL2 fallback
- the control-panel backend dropdown persists the last renderer choice in `localStorage`

If the requested backend fails during initialization, `brain-renderer-factory.js` attempts the other backend and records the fallback reason in the UI.

## Shared Contracts

Both renderers implement the same app-facing method surface, documented as a
single JSDoc contract in
[`src/renderer-contract.js`](../src/renderer-contract.js)
(`BrainRendererFacade`) — `main.js`, `RoutinePlayer`, the BCI bridge, WebXR,
Double Mirror sessions, and SynaptiX all call these without checking which
backend is active:

- `setParams()` / `setSynaptiXParams()` / `setCameraParams()`
- `injectStimulus()` / `injectElectrical()` / `injectMercury()` / `triggerTMS()` / `cancelTMS()` (one implementation for both backends, `src/sim-frame.js`)
- `triggerLesion()`
- `setRenderQuality()` / `getRenderScaleState()` (one implementation, `src/render-scale.js`)
- `setVoxelData()` / `getVoxelDataSnapshot()`
- `setPartnerTensorData()` (`setAITensorData()` remains an alias)
- `setSynaptiXCoupling()` / `benchmarkSynaptiX()`
- `enableWasmMode()` / `disableWasmMode()` / `runWasmBenchmark()`
- `selectPathway()` / `setPathwayBlocked()` / `pulsePathway()` / `getPathwayState()` / `getPathwayRenderState()`
- `spawnImmuneParticles()` / `clearImmuneParticles()`
- `calmState()` / `resetActivity()` / `updateAltitudeState()`
- `start()` / `stop()` / `render()` / `initialize()` / `destroy()` (removes canvas listeners via one `AbortController`; WebGPU also frees GPU objects)
- `setVoxelDim()` / `getVoxelDim()`
- `getFieldStats()` / `subscribeFieldStats()` / `setRegionHighlight()` — region
  statistics of the field and the 3D highlight (`docs/field-telemetry.md`)
- `setRegionAtlas()` / `getRegionAtlas()` — the §3.1 region atlas (`docs/anatomy.md`)
- `setCortexMesh()` / `getCortexMesh()` — a loaded cortex in place of the procedural surface (`docs/anatomy.md`)
- `setClipmapOptions()` / `getClipmapState()` / `getFrameTimings()` — present on
  both so the HUD needs no capability check; on WebGL2 they report the fine
  brick as unsupported and timings as CPU-only (see the matrix below)

`scripts/check-renderer-facade.mjs` (`npm run check:facade`, part of `npm
test`) enforces this list statically against both backends' source files —
see [CLAUDE.md](../CLAUDE.md) §3b for why a JSDoc `@implements` on the
classes themselves can't do this (the methods above are attached by mixins
that TypeScript can't see across a module boundary). Within the WebGL mixins,
`src/brain-renderer-webgl/types.js` types each method literal against this
facade (`@satisfies {WebGLMixin}`), so `npm run typecheck` catches a wrong
signature or return type there — but only the grep proves a method exists.

Both renderers also share:

- `BrainGeometry` output
- two independent `voxelDim`³ avatar/partner tensor buffers (32³ by default; `setVoxelDim()` resamples both)
- camera orbit / zoom state
- style selection and SynaptiX controls

## Capability Matrix

Backend-specific extensions — not part of the shared facade, called behind a
capability check (`renderer.method?.(...)`, `renderer.backendType`). A new PR
must add a row here (or extend an existing one) when it adds a feature to
only one backend, and say why the other doesn't need it.

| Feature | WebGPU (`BrainRenderer`) | WebGL2 (`BrainRendererWebGL`) | WASM engine |
|---|---|---|---|
| Tensor field evolution | Compute shader (`src/shaders/volumetric-compute.js`), authoritative | CPU reference stepper (`src/physics/tensor-field.js`) | Optional drop-in for either backend's stepper via `enableWasmMode()`; WebGPU only today — WebGL's `enableWasmMode()` warns and returns `false` |
| 5 visualization styles (Organic/Cyber/Connectome/Heatmap/SynaptiX) | Full WGSL pipelines | Supported, simplified shading | — |
| Post-processing (aberration, grain, DoF, fog) | Dedicated post pipeline | Not implemented | — |
| Camera controls, TMS/lesion/stimulus injection, pathways, immune particles | Full | Full (same facade methods, see above) | — |
| Capabilities (`renderer.capabilities`, shared facade; `src/renderer-capabilities.js`) | Negotiated at `initialize()`: requested limits are clamped to the adapter, every clamp is a recorded `shortfall`, and `supportedVoxelDims` / `clipmapSupported` are derived from the granted limits. `tier`: `full` or `reduced`. Initialization refuses (before touching the canvas) an adapter that cannot hold the default 32³ field | Collected from the GL context (`MAX_TEXTURE_SIZE`, extensions, unmasked renderer). `tier: 'debug'`, every `SUPPORTED_VOXEL_DIMS` entry (the field is CPU-stepped, so GPU limits don't bound it), `clipmapSupported: false` | — |
| Device / context-loss recovery (what the person sees: [`performance.md`](performance.md)) | `dispose()`, `reinitialize()`, `handleDeviceLost()`, `reconfigure()` — `src/main-gpu-recovery.js` reinitializes, puts the field and the partner back and resumes the routine | **Yes.** `webglcontextlost` is `preventDefault`ed, the loop stops and every GL handle in `GL_RESOURCE_KEYS` (`src/brain-renderer-webgl/context.js`) is dropped; `webglcontextrestored` rebuilds programs, geometry, the tensor grid and immune buffers, re-reads capabilities and restarts the loop if it was running. The CPU field is never lost. `onContextLost` / `onContextRestored` hooks, `isContextLost` flag | — |
| Context attributes | `GPUCanvasConfiguration`: `alphaMode: 'opaque'`, `toneMapping` per HDR state | `alpha: false`, `powerPreference: 'high-performance'`, `antialias`, `xrCompatible`. `desynchronized` is opt-in (`?webglDesync`): it can tear, and the fallback's job is screenshots and capture | — |
| Pipeline compilation | Async (`create*PipelineAsync`), in named groups. Only `core` (mesh, post, field compute) is awaited by `initialize()`; `connectome`, `synaptix`, `clipmap`, `patch` and `cortex` compile on first use and are skipped (not drawn) until ready. A "Compiling shaders…" pill shows meanwhile. `getPipelineStatus()` / `neuroweaver:pipelines` event | Synchronous `linkProgram` of two small programs at init and on context restore | — |
| Shader diagnostics | `createCheckedShaderModule()` awaits `getCompilationInfo()` in dev builds (or `?gpuDebug`) and reports `[shader <file>:<export>] line:col message` with the source line; pipeline creation runs inside a `validation` error scope (`[pipeline <label>] …`). Kept in `renderer.shaderDiagnostics`, shown in the GPU Diagnostics panel. A failing optional group leaves the rest of the renderer running | GLSL compile/link errors throw from `createProgram()` | — |
| HDR output (`setHdrOutput()`, extension) | Opt-in, offered when `matchMedia('(dynamic-range: high)')` matches and the browser honours canvas `toneMapping`. See [HDR output](#hdr-output) | No | — |
| GPU Diagnostics panel (Activity tab) | Adapter, tier, shortfalls, voxel dims, clipmap, features, pipeline groups with compile times, shader messages; HDR toggle; "Copy diagnostics" | Same panel: adapter, tier, limits, extensions, context-loss state | — |
| Debug visualization (`setDebugOptions()`/`getDebugOptions()`: wireframe, tensor-point visibility, layer isolation) | Not implemented | Yes | — |
| WebXR (`beginXRFrame()`, `drawXRView()`) | Not implemented | Yes — `webxr-manager.js` requires the WebGL2 backend and throws if WebGPU is active | — |
| Region atlas (`setRegionAtlas()`, `getRegionAtlas()`; `docs/anatomy.md`) | Labels in an `r8uint` 3D texture and the table in a uniform, read by the coarse step, the brick and the mesh/fiber vertex shaders; `setVoxelDim()` recreates the texture and rebuilds every bind group holding it | Same API; the CPU stepper reads the atlas directly, nothing to upload | `bte_set_region_atlas()`, uploaded on `enableWasmMode()` and every `setRegionAtlas()` |
| Loaded cortex (`setCortexMesh()`, `docs/anatomy.md`) | Up to 300,000 triangles (`capabilities.maxCortexTriangles`), folds shaded by sulcal depth; rebuilt after device loss. The cortical patch is off (`corticalPatchReason`), the fine brick is not | Up to 40,000, because every vertex is coloured on the CPU; a larger one is simplified on import. Rebuilt after context restore | — |
| Field resolution (`setVoxelDim()`, `docs/field-resolution.md`) | 32³/48³/64³. Device limits are requested for 64³ up front (clamped to the adapter; a dim it cannot hold is left out of `capabilities.supportedVoxelDims`); the compute shader reads `params.voxelDim`, so the cost is GPU-side and scales with dim³ | Same API and same supported dims, but the field is stepped on the **CPU** every step — 64³ is 8× the work of 32³. Treat above-32³ as a debug/verification capability, not a shipping mode | `bte_create(dim)` has always taken a dim. Steps in a Worker (never blocks the main thread; one frame behind), SIMD stencil and fiber gathers: ~7 ms at 32³, ~50 ms at 64³ single-threaded, 14–21 ms at 64³ on 4 threads with the opt-in pthreads build, which needs a cross-origin-isolated host (`npm run bench:wasm`, `docs/wasm-engine.md`) |
| Simulated time (`simClock`, `docs/tensor-physics.md` §12) | 0–8 field steps per frame in one submit | Same clock; fewer steps per frame when a CPU step is slow (at 64³, simulated time then runs slower than real time). XR frames use the XR timestamp | One batch of steps per frame |
| Render resolution (`setRenderQuality()`, `docs/performance.md`) | `devicePixelRatio` up to 2, governor on GPU time or the frame interval | Same, governor on the frame interval less CPU time; XR views use the headset's own framebuffer | — |
| SynaptiX performance stats (`getSynaptiXPerformanceStats()`) | Frame-time based | Work-unit based (different stat shape — see `synaptixPerformance` on each class) | — |
| Region statistics (`getFieldStats()`, `subscribeFieldStats()`; `docs/field-telemetry.md`) | Compute pass plus a readback ring of three; samples trail the field by a frame or two | Same API and numbers, computed on the CPU when a sample is due | The CPU path, on the engine's field |
| Clipmap fine brick (`setClipmapOptions()`, `getClipmapState()`; `docs/field-resolution.md` §7) | **Yes.** A 64³ brick of a 256³ fine lattice, stepped on the GPU by the same §6 body as the coarse field, nested one-way, zoom- and budget-gated | **No.** Both methods exist; `setClipmapOptions()` returns `false` and `getClipmapState()` reports `supported: false`. Coarse `setVoxelDim()` is unchanged. A fine brick would be another 262k voxels of scalar JS per frame on top of the CPU coarse step | Never runs the brick. Hybrid mode steps the *coarse* field; the brick still steps on the GPU around it |
| Recursive-zoom cortical patch (Phase C) | Yes — mesh + laminar somas, point impostors at the reduced tier | No | — |
| GPU frame timing (`getFrameTimings()`) | `GPUTimer` per pass (coarse field, brick, scene, post) when the adapter has `timestamp-query`; budget governor + Activity HUD | No GPU timing: rAF interval and the CPU field-step time | — |
| Brick snapshot readback (`readBrickSnapshot()`, extension) | Yes (verification/debug) | No | — |
| UI treatment of capability-gated controls | Field Resolution options outside `capabilities.supportedVoxelDims` are disabled with the shortfall as their tooltip (`applyVoxelDimCapabilities()`), and `setVoxelDim()` refuses them. Clipmap controls follow `capabilities.clipmapSupported` / `clipmapReason` | Every dim enabled | — |
| UI treatment of WebGPU-only controls | Live | Disabled, badged "WebGPU only" with an explanatory tooltip (`src/ui-backend-capabilities.js`: fog/aberration/grain/focus/aperture sliders, clipmap controls; the WASM toggle in `main-synaptix-integration.js`). The `active: … \| fallback: …` status line stays visible. Add a new WebGPU-only control's id to `WEBGPU_ONLY_CONTROL_IDS` | — |

## HDR output

`renderer.setHdrOutput(true)` (WebGPU only; the "HDR output" checkbox in GPU
Diagnostics) reconfigures the canvas as `rgba16float` with
`toneMapping: { mode: 'extended' }`, so values above 1.0 reach an HDR display
instead of being clipped. It is offered only when `capabilities.hdrOutput` is
true — `matchMedia('(dynamic-range: high)')` matches **and**
`context.getConfiguration().toneMapping` echoes back, so a browser that ignores
the member is not offered it. SDR stays the default.

- The post pass is the only shader that changes: `post-fx.js` has a WGSL
  `override HDR_OUTPUT: bool`. SDR clamps to `[0, 1]` as before; HDR only clamps
  below 0. The value is a pipeline constant, so there is no per-frame branch.
- The scene render target follows the canvas format, so the pipelines drawing
  into it (mesh, post, and the lazily built `connectome` / `synaptix` / `patch` / `cortex`
  groups) are rebuilt for the new format. The new mesh and post pipelines are
  built *before* the canvas is reconfigured, so a failure leaves SDR running;
  the lazy groups simply recompile on next use.
- `COPY_SRC` stays on the swap chain usage: session capture, `toDataURL` and
  `copyTextureToBuffer` work in both modes (`verification/verify_gpu_context.mjs`
  checks it). An HDR capture is tone-mapped by the browser like any other
  `rgba16float` canvas read.

## Compatibility mode (`featureLevel: 'compatibility'`) — investigation

Not implemented. `requestAdapter({ featureLevel: 'compatibility' })` would
reach GPUs that only have OpenGL ES 3.1 / D3D11-class drivers. This is what
would have to change first, so a compatibility tier can be judged before
anyone commits to it. Checked against the gpuweb compatibility-mode proposal
and the shaders as of this change:

| Restriction in compat | What hits it here | Change needed |
|---|---|---|
| `maxStorageBuffersInVertexStage` defaults to **0** | The shared `scene` bind group layout (`core-methods.js`) exposes `activityTensor`, `aiTensor` and `fiberDirections` as read-only storage to `VERTEX`. Every render vertex shader reads the field: `mesh.js` (displacement), `fiber.js`, `soma-render.js`, `spark-render.js`, `pointcloud-render.js`, `immune.js`, `cortical-patch.js` | The big one. Either ask for the limit when the adapter offers it (many compat adapters do), or copy the field into an `r32float` 3D texture after the compute pass (`copyBufferToTexture`) and `textureLoad` it in the vertex stage — sampled textures are allowed there. Fragment-stage reads can stay storage |
| `textureLoad` on `texture_depth_*` is disallowed | `post-fx.js` loads `tDepth` for depth of field and fog | Sample it with a non-filtering sampler (`textureSampleLevel`), or write linear depth to a colour attachment in the scene pass |
| `rg32float` / `rg32uint` / `rg32sint` storage textures are disallowed | `brick-compute.js` — the clipmap state and means textures | Clipmap off in the compat tier (it is an optional, zoom-gated detail), or split each into two `r32float` textures |
| `maxStorageBuffersPerShaderStage` default 4 | `volumetric-compute.js` binds exactly 4 storage buffers | Fits, with no headroom: a new field input would have to share a buffer, or not be storage. The region atlas (`docs/tensor-physics.md` §3.1) is the first such input and is not: its labels are an `r8uint` sampled 3D texture and its table a 4 KiB uniform array, which fit every stage — the vertex stage included, where it is read by `mesh.js` / `fiber.js` |
| `maxInterStageShaderVariables` default 15 | Highest `@location` is 10 (`mesh.js`, `fiber.js`) | Fits |
| No `linear` / `sample` interpolation; `depthBiasClamp` must be 0; one view dimension per texture | None used | — |

A compat tier would therefore be: 32³ (and 48³, limits allowing), no clipmap or
cortical patch, a tensor texture mirror for the vertex stage, and a sampled depth
read in post. That is two shader-binding changes across seven render shaders,
not a rewrite. `capabilities.tier` already has room for a `compat` value.

On conforming *core* adapters the limits this engine asks for are below the
spec defaults (64³ needs a 12 MiB storage binding; the default is 128 MiB), so
`shortfalls` is empty in practice. Negotiation earns its keep on adapters that
report less than the defaults, in compat mode, and for any future dim above 64³.

## Differences

### WebGPU

- compute shader owns tensor evolution
- WGSL pipelines drive cortex, fibers, somas, sparks, and post
- authoritative feature path

### WebGL2

- tensor evolution is the CPU reference stepper (`src/physics/tensor-field.js`) — the same specified field (`docs/tensor-physics.md`) the C++ engine is golden-tested against, not an approximation of it. Differences from the WGSL path are the documented §8 divergences
- dynamic vertex and color uploads drive the visible scene
- adds debug controls for wireframe, tensor-point visibility, and layer isolation
- intended as a reference/debug renderer, not a perfect match for the WGSL path, and labelled so in the panel header (`WebGL2 · debug renderer` badge, `src/ui/panel-layout.js`)
- the cortex is lit (`src/webgl-shaders.js`): the Lighting tab's ambient + directional light, a half-Lambert fill and a Fresnel rim, from static per-vertex normals (`meshBuffers.normal`, attribute 2). Fibers, bridges and the wireframe stay unlit (`uLit = 0`)
- the tensor-point overlay is **off by default** (it is not part of the WebGPU Organic look); the "tensor field" debug checkbox turns it on. Inactive voxels (size 0) are culled in the vertex shader, and the overlay never writes depth — both were behind the dotted moiré grid the Organic mesh used to show

## Porting Notes

When moving a visual or scientific feature from WebGL2/reference logic back into WebGPU:

1. Prove the state contract in `main.js` first.
2. Keep geometry ownership in `BrainGeometry`.
3. Treat the WebGL2 path as an inspectable reference for:
   - tensor-to-structure mapping
   - style-specific color and visibility rules
   - SynaptiX blending behavior
4. Re-implement the final behavior in WGSL rather than trying to mirror WebGL2 buffer churn one-for-one.
5. Preserve explicit backend selection and never remove the fallback toggle during cutovers.

## Verification

Recommended smoke path:

```bash
npm run dev
```

Then check:

- `http://127.0.0.1:5173/?renderer=webgl`
- backend status shows `active: webgl`
- style changes still affect cortex/fiber/tensor output
- WebGL debug controls visibly change the scene

### Automated Verification

The Playwright-based verification suite uses the WebGL2 fallback by default (`?renderer=webgl`) because:

- **WebGPU headless is unreliable** — Chromium's SwiftShader + `--enable-unsafe-webgpu` frequently triggers `GPUDeviceLostInfo` and context-loss errors.
- **WebGL2 is deterministic** — Screenshots are stable across runs in headless mode.
- **Debug controls are scriptable** — Wireframe, tensor visibility, and layer isolation can be toggled via DOM inputs for targeted visual regression.

Run the full suite:

```bash
python verification/verify_suite.py
```

Individual checks:

```bash
python verification/verify_brain.py      # Cycles all 5 styles + wireframe/isolation debug
python verification/verify_stimulus.py   # Frontal / parietal / temporal / occipital / deep stimuli
python verification/verify_camera.py     # Camera presets and spline fly-throughs
python verification/verify_routine.py    # Mini-routines (heartbeat, respiration, electrical)
python verification/verify_synaptix.py   # SynaptiX AI↔Human resonance blending
```
