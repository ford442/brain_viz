# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Quick Commands

```bash
npm install                    # Install dependencies
npm test                       # Every headless check, side by side: test:unit, check:facade, lint, typecheck, knip
npm run test:unit              # node --test, one file per topic (uniform layout, shaders, naga, tensor physics, routines, …)
npm run test:golden            # C++ neural field vs the JS reference (needs a host C++ compiler)
GOLDEN_WASM=1 npm run test:golden  # + the em++ -msimd128 build under node (needs emsdk)
npm run bench:wasm             # WASM bte_update() ms/step at 32³/48³/64³ (needs emsdk)
npm run gen:compile-commands   # clangd graph for wasm/ (host flags; :wasm for the Emscripten graph)
npm run test:golden:sanitize   # the host golden test under ASan+UBSan, then TSan
npm run test:all               # npm test + npm run test:golden
npm run test:wgsl              # WGSL compute shader vs the JS reference on SwiftShader WebGPU (needs a Playwright Chromium)
npm run typecheck              # tsc --noEmit, checkJs on for src/ minus the @ts-nocheck backlog (see §3b)
npm run lint                   # ESLint: eslint:recommended + JSDoc tag validity + bare-32 / routine-clock rules, no formatting rules
npm run check:bundle           # After build: entry chunk ≤ 400 kB, first-visit budget, dist/assets/* within 10% of scripts/bundle-budget.json
npm run verify:hardening       # After build: device loss, uncaught errors, bad files, offline, … each end in a recovery or a designed message
npm run verify:cache -- <url>  # A deployed host's Cache-Control vs docs/performance.md
npm run bench:frames           # After build: frame-time p50/p95 per style × voxelDim × clipmap
npm run bench:idle             # After build: main-thread time per frame with the app idle
npm run soak                   # After build: 30-minute leak check on both backends (soak-out/)
npm run verify:webgpu-routine  # WebGPU (SwiftShader) routine playback check
npm run verify:webgpu-styles   # WebGPU (SwiftShader) per-style screenshots vs verification/goldens/ (-- --update)
npm run verify:gpu-context     # WebGPU/WebGL context hardening: capabilities, reduced adapter, lazy pipelines, shader diagnostics, HDR, WebGL context loss
npm run verify:region-atlas    # WebGPU (SwiftShader) + WebGL2: region atlas upload, setVoxelDim(48|64) resampling + bind-group rebuild, clipmap brick
npm run verify:field-stats     # WebGPU (SwiftShader) + WebGL2: GPU region statistics vs the CPU twin, readback ring, highlight, Scope tab
npm run verify:anatomy         # WebGPU (SwiftShader) + WebGL2: the Anatomy tab — cortex in every style and after GPU loss, parcellation at every resolution, recording, refused files
npm run verify:sim-clock       # WebGPU (SwiftShader) + WebGL2: same field at any frame rate, two stimuli in one frame, hidden tab, canvas at DPR 2
npm run check:facade           # Both renderer backends implement src/renderer-contract.js
npm run dev                    # Start dev server (http://localhost:5173)
npm run build                  # Build production bundle to dist/
npm run preview                # Preview production build locally
npm run build && npm run smoke:prod  # Production-build smoke test in a real browser (any URL: -- <url>; docs/smoke-prod.md)
npm run build && npm run ui:audit    # UI audit: 5 styles × 4 viewports × 2 backends, overlaps / brain visible / states (docs/smoke-prod.md)
python3 verification/verify_suite.py  # Full visual verification suite (WebGL fallback)
python3 verification/verify_clipmap_webgpu.py  # Optional WebGPU-only clipmap check (SwiftShader is fine)
```

## Project Overview

**Neuro-Weaver** is a high-performance 3D volumetric brain visualization engine built with WebGPU and WGSL, with a WebGL2 fallback/debug renderer. It renders stylized brain animations driven by tensor data, supporting five visualization styles (Organic surface, Cyber wireframe, Connectome fibers, Heatmap thermal, and SynaptiX comparative human/AI mode).

**Key tech:** Vanilla JavaScript (ES Modules, no TypeScript), WebGPU graphics API, WGSL compute/rendering shaders, Vite 8 (Rolldown) build tool.

## Architecture & Core Components

### Main Modules
- **`main.js`** — Application bootstrap. Initializes BrainRenderer, builds the typed `AppContext` (`src/app-context.js`), wires DOM controls and the keymap (`src/keymap.js`), and starts the UI tasks (`src/frame-tasks.js`). See §3h.
- **`brain-renderer.js`** — Core rendering engine. Manages WebGPU device/context, pipelines (render and compute), camera controls, uniforms, and the render loop. Methods: `setParams()`, `injectStimulus()`, `calmState()`, `resetActivity()`, `setVoxelData()`.
- **`brain-geometry.js`** — Procedurally generates a deformed UV sphere (mimics gyri/sulci) and a Manhattan-style internal circuit grid. Outputs vertex, index, fiber, and soma buffers.
- **`shaders.js`** — All WGSL code (vertex, fragment, compute, post-processing) as template strings for all five visualization styles.
- **`src/physics/tensor-field.js`** — CPU reference implementation of the neural field (`docs/tensor-physics.md`). Drives the WebGL2 fallback and is the standard the C++/WASM engine is tested against.
- **`brain-renderer-webgl.js`** / **`brain-renderer-factory.js`** — WebGL2 fallback/debug renderer and backend-selection bootstrap (`?renderer=webgpu` vs `?renderer=webgl`). See `docs/webgl-fallback.md`.
- **`routine-player.js`** — Orchestrates timed events (stimulus, camera movement, animations, audio, text, branching). Handlers: `src/routine-handlers/` (one per type); phenomenon presets: `src/phenomena/`; clock/lerp internals: `src/routine-engine/`.
- **`tensor-player.js`** — Synthesizes BCI patterns and loads pre-recorded tensor series (.bin, .npy, .csv).
- **`inference-engine.js`** — SqueezeNet inference (AI dreaming mode). ONNX Runtime and the model load on first use, through `onnx-runtime.js` only.
- **`audio-reactor.js`** — Web Audio API microphone input for real-time audio reactivity.
- **`synaptix-engine.js`** — AI tensor projection, phantom generation, frame playback, and resonance metrics for comparative mode.
- **`src/multi-brain-layout.js`** — The two-cortex SynaptiX layout and bridge geometry, shared by both backends (multi-brain rendering goes here, not into `synaptix-engine.js`).
- **`src/nwroutine-format.js`** / **`src/nwroutine-gallery.js`** / **`src/ui-nwroutine-gallery.js`** — Neuro-Script Exchange: `.nwroutine` validation, fork lineage, the built-in gallery, and sandboxed import (untrusted files cannot run `bci_connect` / `drug_delivery`). See `docs/nwroutine.md`.

### Data Flow
```
BrainGeometry (CPU) → Float32Array → GPUBuffer (Vertex/Index/Storage)
                                     ↓
                               Compute Shader (writes tensorData)
                                     ↓
                          Render Shader (reads tensorData)
                                     ↓
                              WebGPU Canvas
```

### Render Loop (Simplified)
1. CPU: The simulation clock (`src/sim-clock.js`) says how many 16 ms field steps are due (0–8); routine events, stimuli and TMS advance once per step (`src/sim-frame.js`)
2. CPU→GPU: Upload uniforms, and one parameter block per step into a ring, via `writeBuffer`
3. GPU: **Compute pass** — one dispatch per step, ping-ponging the tensor buffers (signal propagation, diffusion)
4. GPU: **Render pass** — Clear, switch pipeline based on style, draw brain/fibers
5. GPU→Canvas: Present frame

## Critical Design Principles & Hotspots

### 1. Column-Major Matrix Multiplication ⚠️
**The Issue:** The codebase uses column-major memory layout (WGSL standard). In `math-utils.js`, `Mat4.multiply(A, B)` computes the mathematical operation **B × A**, not A × B.

**Example from `brain-renderer.js`:**
```javascript
const pv = Mat4.multiply(view, projection);  // result = Projection * View
const mvp = Mat4.multiply(model, pv);        // result = (P * V) * Model
```

**Action:** **DO NOT REFACTOR** the multiplication order to look "standard." It is already correct for this library.

### 2. Compute-Render Synchronization
The tensor animation relies on a Compute Shader modifying `tensorData` that is immediately read by the Vertex Shader in the same frame. WebGPU's command encoder order guarantees this works:
```
beginComputePass() → writes tensorData → end() → beginRenderPass() → reads tensorData
```

**[Sim Clock]** Time is simulated time, one step per `FIELD_DT` (0.016 s), whatever the
display's refresh rate: `docs/tensor-physics.md` §12.

**Action:**
1. Never advance simulated state per animation frame or count frames: use
   `simListeners` or `runSimulationFrame()` (`src/sim-frame.js`), on both backends.
   What stays on wall time on purpose is listed in §12.5.
2. `queue.writeBuffer()` lands before the whole command buffer: per-step parameters go
   into the uniform ring and are selected by dynamic offset, never rewritten in place.
3. `tensorBuffer` / `tensorScratchBuffer` swap after every step. A bind group naming
   either is created with `createFieldBindGroup()` (`src/brain-renderer/field-pass.js`).
4. Canvas pixels come from `src/render-scale.js`; never scale them by a physics param.

Preserve this order. If `tensorData` is moved to a different bind group, verify both `STORAGE` and `VERTEX` (or `READ_ONLY_STORAGE`) flags are set.

### 3. WGSL Struct Alignment & Padding
**The Issue:** WGSL structs require strict alignment (`vec3`/`vec4`/`mat4x4` are
16-byte aligned), so an `f32` followed by a `vec4` gets invisible padding. Getting
this wrong on either side corrupts data silently rather than erroring.

**How it is handled:** `src/shaders/uniform-layout.js` is the single source of
truth and a *generator*. It declares `RENDER_UNIFORM_LAYOUT` and
`COMPUTE_UNIFORM_LAYOUT` once, and emits:

- `UNIFORMS_STRUCT_WGSL` / `TENSOR_PARAMS_STRUCT_WGSL` — the WGSL struct text that
  every shader in `src/shaders/*.js` interpolates
- `RENDER_UNIFORM_OFFSETS` / `COMPUTE_UNIFORM_OFFSETS` — the `Float32Array` /
  `DataView` offsets used by `src/brain-renderer/uniforms.js`
- `RENDER_UNIFORM_FLOAT_COUNT` / `*_BYTE_SIZE` — the GPU buffer sizes used by
  `src/brain-renderer/constants.js`

**Action:**
1. **Never hand-write `struct Uniforms { … }` or `struct TensorParams { … }`** in a
   shader file, and never hand-write an `OFFSET_*` number or a buffer byte count.
   `npm test` fails the build if you do.
2. To add a uniform, add one entry to the relevant layout array. Everything else
   follows automatically.
3. Do not add `padN` filler fields — padding is computed.

### 3a. One Neural Field, Three Consumers ⚠️
**The Issue:** the volumetric field has three implementations — the WGSL compute
shader (`src/shaders/volumetric-compute.js`), the CPU reference
(`src/physics/tensor-field.js`), and the C++/WASM engine
(`wasm/brain_tensor_engine.cpp`). They had drifted into three different feature
sets, and nothing could tell them apart.

**How it is handled:** `docs/tensor-physics.md` is the *specification*. Each
step in the CPU reference and the C++ engine cites its section number, and
`npm run test:golden` compares them against committed 32³ fixtures; `npm run
test:wgsl` holds the compute shader to the same reference (§9.2). The WebGL
fallback no longer has physics of its own — it calls the reference stepper.

**Action:**
1. **Never add a field effect to one implementation only.** Spec first, then
   `src/physics/tensor-field.js` and the C++ engine (`wasm/src/`) together,
   then the WGSL unless §8 documents a divergence.
2. A parameter the field reads has to be in `COMPUTE_UNIFORM_LAYOUT`. The C ABI
   struct is generated from it (`node scripts/gen_wasm_params.mjs`); `npm test`
   fails if the checked-in header is stale.
3. After a deliberate physics change: `node scripts/gen_tensor_fixture.mjs`,
   then `npm run test:all` and `npm run test:wgsl`.
4. **Never upload a parameter the field ignores.** `docs/tensor-physics.md`
   §6.14 lists the few `TensorParams` fields no stepper reads, and why; a
   slider or Live Input Bus sink that drives one must say so in the UI.
   Neuromodulation (`decayRate`, `diffusionRate`, `retentionBias`) is §3.4.
5. **C++ build.** The engine is `wasm/src/`, split by spec section; its TU list
   and all flags (host golden, em++, clangd) live once in
   `scripts/wasm_flags.sh`. `-msimd128` is already on and the §6.2 stencil
   (`wasm/src/stencil.cpp`) is explicit SIMD, bit-identical to its scalar
   fallback — keep it that way (no `-mrelaxed-simd`, `pmax` not `max`); so are
   the §6.3/§6.4 fiber gathers (`wasm/src/gather.cpp`). The engine runs in a
   Worker behind `WasmEngineProxy` (one frame behind; `docs/wasm-engine.md`),
   and `step()` tiles z-slabs over a fixed thread pool: bit-identical at every
   thread count, which `npm run test:golden` checks by hash at 1–4 threads. A
   new cross-voxel statistic must reduce per-slab partials in slab order.
   Pthreads stay off until `npm run verify:isolation` passes on production
   (`deploy/nginx-isolation.conf`); the loader refuses a pthreads build otherwise.

### 3b. One Renderer Facade, Two Backends
**The Issue:** `BrainRenderer` (WebGPU) and `BrainRendererWebGL` each assemble
their public methods from `applyXMethods(Target)` mixins spread across many
files (`src/brain-renderer/*.js`, `src/brain-renderer-webgl/*.js`). There is no
shared interface, so a method can exist on one backend and silently not the
other — `setCameraParams` once shipped as a no-op on one side this way, and a
missing `triggerTMS` on the WebGL side threw mid-routine.

**How it is handled:** `src/renderer-contract.js` is a JSDoc-only
`BrainRendererFacade` typedef listing the app-facing method surface
`main.js`, `RoutinePlayer`, BCI, WebXR, Double Mirror sessions, and SynaptiX
call on either backend. `scripts/check-renderer-facade.mjs` (`npm run
check:facade`, part of `npm test`) statically greps every mixin file for each
facade method name and fails if either backend is missing one — a JSDoc
`@implements` on the classes themselves doesn't work here because TypeScript
can't see prototype methods attached by a mixin in another file (see the
class-level comments in `brain-renderer.js` / `brain-renderer-webgl.js`).
`docs/webgl-fallback.md` has the human-readable capability matrix.

**Action:**
1. A new method that belongs on both backends (i.e. app code should be able
   to call it without a capability check) gets a `@property` entry in
   `BrainRendererFacade` **and** an implementation on both
   `BrainRenderer`/`BrainRendererWebGL` before it ships. `npm run
   check:facade` fails the build otherwise.
2. A backend-specific extension (WebGPU pipeline internals, WebGL debug/XR
   helpers) does not belong in the facade — document it in the "Extensions"
   block at the bottom of `renderer-contract.js` instead, and have callers
   guard it (`renderer.method?.(...)`, a `backendType` check).
3. `checkJs` is on for all of `src/` (`jsconfig.json`); `npm run typecheck`
   runs `tsc -p jsconfig.json --noEmit`. Files not clean yet open with
   `// @ts-nocheck — checkJs backlog` — never add that line to a file that
   passes. The WebGL mixins type their method literals with `@satisfies
   {WebGLMixin}` (`src/brain-renderer-webgl/types.js`), so `this` is the whole
   renderer and facade methods get the contract's signature; a new WebGL-only
   method must be listed in `WebGLRendererInternals` there. This project has
   no `.ts` files and no TypeScript syntax — checking is JSDoc-only, same as
   `RendererParams` in `src/types.js`.
4. `npm run lint` (ESLint, `eslint.config.js`) is a CI step: correctness
   rules only, no formatter.

### 3c. One Field Resolution, Nine Consumers
**The Issue:** the grid size was the literal `32`, retyped independently in both
renderer constructors, in WGSL as `const VOXEL_DIM: u32 = 32u`, in the C++
engine, in SynaptiX, in the BCI resampler, in the NWS1 manifest, in the
coupling model's region index lists, and in the sonification lobe stats. It
could not be changed — only retyped everywhere and hoped for — which blocked
every "more detail" ambition behind it.

**How it is handled:** `src/voxel-dim.js` is the single source of truth
(`DEFAULT_VOXEL_DIM` is still 32, so nothing about the default moved).
`renderer.setVoxelDim(dim)` is on the shared facade and implemented on both
backends; WGSL reads `uniforms.voxelDim` / `params.voxelDim` through
`voxel_dim()`. `docs/field-resolution.md` has the full picture, including what
is still 32³, the clipmap fine brick and the recursive-zoom cortical patch.

**Action:**
1. **Never write a bare `32`, `32 ** 3`, or `32*32*32` for a grid size.** Use
   `DEFAULT_VOXEL_DIM`, `voxelCountFor()`, `tensorByteLengthFor()`,
   `fiberAffinityByteLengthFor()`, or `inferVoxelDim()` for a buffer you were
   handed. `npm test` fails the build if a shader re-declares `VOXEL_DIM`.
2. A new GPU resource whose size is a function of `voxelCount` must be created
   in `createTensorStorageBuffers()` and rebuilt by `setVoxelDim()` — and any
   bind group holding it recreated, or the pipelines read the freed buffer.
3. A dimension arriving from outside the engine (file header, UI, API) goes
   through `assertVoxelDim()` (hard boundary) or `normalizeVoxelDim()` (soft).
4. `SUPPORTED_VOXEL_DIMS` entries must satisfy `dim³ % 64 === 0` (the compute
   workgroup size) and fit the limits `deriveRequiredLimits()` asks for. An
   adapter that grants less drops the dim from `capabilities.supportedVoxelDims`
   (§3e) — the selector disables it and `setVoxelDim()` refuses it.
5. **Clipmap (WebGPU only).** A 64³ fine brick (a window into a 256³ lattice)
   nests one-way in the coarse field when zoomed in; a cortical patch replaces
   the organic mesh below a further zoom. Policy: `src/clipmap/` (pure JS,
   `tests/test_clipmap.js`); GPU: `src/brain-renderer/clipmap.js`. The §6 step
   body lives once in `src/shaders/field-step.js` and both GPU levels emit it —
   never paste a field stage into another shader. The budget governor reads
   `cognitiveLoad` and must never write it (it is a physics input). See
   `docs/field-resolution.md` §7–§8 and `docs/tensor-physics.md` §11.

### 3d. One Handler per Event Type; Phenomena Are Data
**The Issue:** routine handlers were registered in five places, and later
registrations silently replaced earlier ones. Mini-routine hotkeys shadowed
each other. Lerps targeted params the renderer never had, and five uniforms
were uploaded but read by no shader.

**How it is handled:** see `docs/phenomena.md` and AGENTS.md §5.7.
`HandlerRegistry` (`src/routine-registry.js`) throws on a duplicate type, old
names are `EVENT_ALIASES`, and `DEFAULT_RENDERER_PARAMS`
(`src/renderer-params.js`) is the one param set for both backends.
`tests/test_routine_engine.js` checks all of it.

**Action:**
1. **A new phenomenon is a preset file, unless it needs a new shader or field
   effect.** Use `src/phenomena/presets/<id>.json` plus one import line in
   `src/phenomena/index.js`. If it needs a new effect, add the uniform/WGSL
   (§3) or field effect (§3a) first.
2. A handler that needs code goes in a `src/routine-handlers/` module. Never
   call `player.registerHandler()` for a built-in type: it throws.
3. Schedule follow-ups with `player.scheduleEvents()` / `player.after()`. Never
   push into `player.routine`.
4. A mini-routine goes in a `src/mini-routines/` object literal, and the key
   that plays it in `src/keymap.js` (§3h).

### 3e. Capabilities, Async Pipelines and Context Loss
**The Issue:** `deriveRequiredLimits()` used to clamp each requested limit to
the adapter silently, so a GPU that could not hold the 64³ field still offered
it and failed with a validation error on the switch. Every pipeline compiled
synchronously at startup, shader errors surfaced only as opaque validation
messages, and the WebGL2 context had no context-loss handling.

**How it is handled:**
- `src/renderer-capabilities.js` (pure, shared) turns the negotiated limits into
  a frozen `renderer.capabilities`: `tier`, `supportedVoxelDims`,
  `clipmapSupported` / `clipmapReason`, `shortfalls`, `adapter`, `hdrOutput`,
  `notes`. It is on the shared facade (`check:facade` enforces assigned
  *properties* as well as methods). `deriveRequiredLimits()` returns
  `{ limits, shortfalls }`; requirements come from
  `voxelDimLimitRequirements(dim)` and `clipmapLimitRequirements()`, never from a
  hand-written byte count.
- WebGPU pipelines are created with `create*PipelineAsync` in named groups
  (`PIPELINE_GROUP_BUILDERS` in `src/brain-renderer/pipelines.js`). Only `core`
  is awaited by `initialize()`; `connectome`, `synaptix`, `clipmap`, `patch` and `cortex`
  compile on first use via `ensurePipelineGroup()`, which returns `false` (draw
  nothing) until they are ready.
- Every shader module goes through `createCheckedShaderModule()` and every
  pipeline through `createCheckedPipeline()` (`src/brain-renderer/shader-diagnostics.js`):
  `getCompilationInfo()` in dev or `?gpuDebug`, `[shader <file>:<export>] line:col message`,
  a `validation` error scope around creation.
- The WebGL2 backend owns its GL handles through `GL_RESOURCE_KEYS`
  (`src/brain-renderer-webgl/context.js`) and rebuilds them on `webglcontextrestored`.

**Action:**
1. Gate a feature on `renderer.capabilities`, not on `backendType` or a
   try/catch. A new limit-bound feature adds its requirement function to
   `renderer-capabilities.js` and its field to `RendererCapabilities`.
2. A new WebGPU pipeline goes into a builder in `PIPELINE_GROUP_BUILDERS`
   (an existing group or a new lazy one) and is created through
   `createCheckedPipeline()` with a `<file>.js:<export>` shader label. Never call
   `device.createRenderPipeline()` synchronously; draw code checks
   `ensurePipelineGroup(name)` first.
3. A pipeline that draws into the scene render target belongs to a group in
   `SCENE_FORMAT_GROUPS`, so `setHdrOutput()` rebuilds it for the new format.
4. A new WebGL buffer, VAO or program is listed in `GL_RESOURCE_KEYS`, and
   built from `buildGLResources()`, so context restore recreates it.
   `tests/test_gpu_capabilities.js` greps for drift.
5. `docs/webgl-fallback.md` has the capability matrix, the HDR notes and the
   compatibility-mode investigation.

### 3f. Anatomy Is Data — the Region Atlas
**The Issue:** region physics was a set of invented lobe boxes (`regionZone()`)
copied into the WGSL, the CPU reference and the C++ engine, so the anatomy
could not change without editing three steppers in lockstep.

**How it is handled:** the field reads a region atlas — a `voxelDim`³ `Uint8`
label volume plus a ≤256-row table of `(decay, diffusion, flowBias, zone)` —
specified in `docs/tensor-physics.md` §3.1 (`docs/anatomy.md` has the
overview and the phase plan). `src/anatomy/` validates, packs and resamples
atlases; `makeProceduralAtlas()` (`src/anatomy/procedural-atlas.js`) is the
default and reproduces the old boxes. `renderer.setRegionAtlas(atlas | null)`
/ `getRegionAtlas()` are on the shared facade. On the GPU the labels are an
`r8uint` 3D texture and the table a 4 KiB uniform array (compute 5/6, brick
7/8, render vertex 7/8) — not storage buffers, because compatibility mode
allows four storage buffers per stage and none in the vertex stage.

**Action:**
1. **Never write a lobe threshold outside `src/anatomy/procedural-atlas.js`.**
   `tests/test_region_atlas.js` fails the build on a copy in `src/`, `wasm/`
   or `scripts/`. A new region rule is a table row or a generator change.
2. All three steppers read the same atlas: an atlas change is §3a work
   (spec, JS + C++, WGSL, fixtures). The atlas fixture
   (`tests/golden-atlases.js`, `*.nwra`) is held by `npm run test:golden`
   and `npm run test:wgsl` alongside the baseline ones.
3. The label texture is a §3c `voxelDim`-sized resource: created in
   `createTensorStorageBuffers()`, resampled (regenerated, or mode-filtered)
   by `setVoxelDim()`, and every bind group holding it rebuilt.
4. **Read the field through `renderer.getFieldStats()` / `subscribeFieldStats()`**
   (per label, per lobe, whole field; `docs/field-telemetry.md`), never through
   `_lastHumanTensor`, which is private to the renderers and stale on WebGPU. A new
   statistic goes into `src/telemetry/field-stats.js` and
   `src/shaders/field-stats-compute.js` together; `npm run verify:field-stats`
   compares them. Never await a readback in the render loop.
5. Atlas-driven visuals are **illustrative, not diagnostic**
   (`docs/SCIENTIFIC_ACCURACY_REPORT.md`). Never present one as clinical.
6. **Left and right come from `src/anatomy/space.js`**, the one transform from MNI
   millimetres (RAS+) to engine space. The brain faces the viewer, so the subject's
   left is x > 0: use `HEMISPHERE_X`, never a sign of your own.
7. **Loaded anatomy** (the Anatomy tab) is untrusted input: parse it only in
   `src/anatomy/import-worker.js`, check the header before inflating, never
   interpolate labels, and send nothing anywhere. A cortex goes through
   `renderer.setCortexMesh(mesh | null)` (facade, both backends). A derived file is
   committed only with its licence and checksum in `public/anatomy/LICENSES.md`.

### 3g. Small First Load, Designed Failures
**The Issue:** every tab's code, ONNX Runtime (25 MB) and the model loaded before
the first frame, and one throw in a frame loop left a frozen canvas.

**How it is handled:** `docs/performance.md`. `src/main-features.js` loads what the
first frame does not need as separate chunks; `src/frame-guard.js`,
`src/error-boundary.js` and `src/main-gpu-recovery.js` turn failures into a recovery,
a toast or the error card; `src/resolution-governor.js` steps the field down when
frames stay over budget.

**Action:**
1. A feature the first frame does not need gets an entry in `FEATURES`, never a
   static import from `main.js`. `npm run check:bundle` caps the entry chunk at 400 kB.
2. Only `src/onnx-runtime.js` imports ONNX Runtime or the model.
3. A `requestAnimationFrame` loop runs its body through `FrameGuard`. A download or
   a file import ends in `showToast()` / `showErrorCard()` with a designed message.
4. Measure frames drawn (`renderer.framesRendered`), not animation-frame callbacks:
   those keep coming at 60 Hz while the GPU is behind.
5. A script that measures or screenshots a resolution opens `?autoResolution=0`.

### 3h. One Keymap, One Frame Scheduler, No HTML
**The Issue:** three modules listened for keys, so `1` switched the style and
played a routine that set another one; 18 positional arguments wired an untyped
update loop that rewrote the DOM every frame; and imported routine text reached
`innerHTML`.

**Action:**
1. **Every key binding is declared in `src/keymap.js`** and dispatched by its one
   listener; a duplicate throws. Digits `1`–`5` only switch styles, Alt+digit
   plays the routines that used to sit on a digit, `` ` `` toggles synth mode.
   The legend is generated from the bindings.
2. Setup functions take what they need from `AppContext` (`Pick<…>`) and panels
   return `{ dispose() }`. Per-frame UI work is `frameTasks.add(name, run, { hz })`,
   never a second rAF loop or `setInterval`; write the DOM with `src/ui/dom-write.js`.
3. **Never use `innerHTML` / `outerHTML` / `insertAdjacentHTML` in `src/`** (lint
   fails). Routine text goes through `renderRichText()` (`src/ui/rich-text.js`).
4. The Content-Security-Policy lives in `scripts/csp.mjs`; the deploy configs
   repeat it (`tests/test_csp.js`) and `npm run smoke:prod` fails on a violation.
   An injected `<style>` or `<script>`, or `eval`, is blocked.

### 4. Minimal Automated Tests
`npm run test:unit` (part of `npm test`) runs headless Node assertions under
`node --test`, one file per topic (`tests/test_uniform_layout.js`,
`tests/test_shader.js`, `tests/test_tensor_physics.js`, `tests/test_region_atlas.js`,
`tests/test_voxel_dim.js`, `tests/test_clipmap.js`, `tests/test_gpu_capabilities.js`, …) — no WebGPU, no browser — covering uniform-struct
alignment/drift, fiber geometry, WGSL reserved words, the neural-field
contract, and the clipmap's policy, lattice math and affinity bakes, and
`tests/test_wgsl_naga.js` validates every emitted WGSL source with naga (skips
loudly without the binary; `REQUIRE_NAGA=1` in CI). `npm run test:golden` additionally compiles the C++ engine with a host
compiler and checks it against the same fixture. CI runs them before the build.
Everything else is **manual and visual**. Verify:
- Brain renders and animates smoothly (~60 FPS)
- UI controls function correctly
- Shader changes produce expected visuals in real-time

Run `npm run dev` and test in Chrome 113+/Edge 113+ (requires WebGPU support).

### 5. SynaptiX Comparative Path
SynaptiX is enabled by `style >= 4.0` and adds:

- `aiTensorBuffer` as a second `voxelDim`³ storage buffer (32³ by default — see §3c)
- render uniforms `aiInfluence`, `resonanceThreshold`, and `aiLayer`
- built-in phantom activations from `src/synaptix-engine.js`
- default projector mapping:
  - early activations -> occipital
  - lower-mid -> temporal
  - upper-mid -> parietal
  - deep -> frontal

Routine files can drive SynaptiX through the custom `synaptix` event type. First-run demos should prefer code-native phantoms instead of external tensor assets.

## Code Style & Conventions

- **Pure JavaScript.** No TypeScript syntax (types, interfaces, generics) in `.js` files.
- **ES Modules.** Use `import`/`export`; no CommonJS.
- **Naming:** `camelCase` for functions/variables, `PascalCase` for classes (e.g., `Mat4`).
- **No frameworks.** Keep the codebase framework-free (no React, Vue, Angular).
- **Comments:** Use `// [Neuro-Weaver]` or `// [Phase N]` tags for major subsystem changes.

## Browser & Environment

- **WebGPU is the primary/authoritative renderer.** Chrome 113+, Edge 113+. A WebGL2 fallback renderer (`?renderer=webgl`) exists for debugging, automation, and headless CI/verification — it is a simplified debug/reference path, not a full-fidelity alternative. See `docs/webgl-fallback.md`.
- **No TypeScript.** Rely on JSDoc comments for type hints where useful.
- **No node_modules in git.** Run `npm install` after cloning.

## Common Tasks

### Adding a Visualization Style
1. Add shader code to `shaders.js` (vertex, fragment, compute as needed)
2. Add style constant and logic to `brain-renderer.js`
3. Add UI control to `index.html` and wire in `main.js`

### Changing the Field Resolution
1. `renderer.setVoxelDim(48)` — or the "Field Resolution" selector in the
   Activity tab. Both backends implement it; the live field is resampled, not reset.
2. To add a new supported resolution, extend `SUPPORTED_VOXEL_DIMS` in
   `src/voxel-dim.js` and check `deriveRequiredLimits()` still asks for enough
   (`voxelDimLimitRequirements()` in `src/renderer-capabilities.js`).
3. Run `npm test` (`tests/test_voxel_dim.js` exercises every listed dim).

### Adding a Uniform Parameter
1. Add one entry to `RENDER_UNIFORM_LAYOUT` in `src/shaders/uniform-layout.js`
   (or `COMPUTE_UNIFORM_LAYOUT` for a compute/sim param)
2. **Do not** touch the WGSL struct, the JS offsets, or the buffer size — all three
   are generated from that array. Padding is computed; never add `padN` fields.
3. Read it in WGSL as `uniforms.<name>` / `params.<name>`, and write it in
   `src/brain-renderer/uniforms.js` via `R.<name>` / `cOff('<name>')`
4. Add UI slider to `index.html` and wire in `main.js`
5. Run `npm test`

### Adding a Routine Phenomenon
1. Add `src/phenomena/presets/<id>.json` (schema: `docs/phenomena.md`)
2. Import it in `src/phenomena/index.js`
3. Optionally add a mini-routine in `src/mini-routines/part3.js` and bind its key in `src/keymap.js`
4. Run `npm test`

### Adding a Brain Region Stimulus
1. Define region bounds in `brain-renderer.js` `injectStimulus()`
2. Update compute shader logic in `shaders.js` to handle the region
3. Add button to `index.html` and wire in `main.js`

### Testing Shader Changes
```bash
npm run dev
# Open http://localhost:5173 in Chrome 113+/Edge
# Verify visually in real-time
```

## Known Limitations

- **Thin automated coverage.** `npm test` covers uniform-buffer layout, fiber geometry, naga validation of every WGSL source and the neural-field fixtures; `npm run test:golden` covers the C++ engine. Everything visual is manual, plus a Playwright-based `verification/` suite that runs against the WebGL2 fallback.
- **WGSL-vs-CPU is aggregate, not bit-exact, and not a CI gate.** `npm run test:wgsl` runs the production compute shader on SwiftShader and compares it with the CPU reference by lobe means and relative L2 (`docs/tensor-physics.md` §9.2), with the hash and advection divergences (§8) switched off. CI reports it without blocking on it.
- **WebGPU-primary, strict browser requirement for full fidelity.** The WebGL2 fallback trades visual/simulation fidelity for portability and automation.
- **Memory fixed at startup.** Window resize recreates depth texture but not geometry buffers.
- **Routine branching pauses.** `choice` and `wait` events pause the routine player.
- **Large repo.** Historical node_modules and large binaries (WASM, ONNX models) increase clone size. Use `git clone --depth 1` for faster clones.

## Documentation Reference

`AGENTS.md` is the source of truth for architecture and conventions; this file, `.github/copilot-instructions.md`, and `docs/grok-agent-guide.md` are kept in sync with it. For deeper technical details, see:
- **AGENTS.md** — Comprehensive project overview and agent responsibilities (source of truth)
- **docs/ROADMAP.md** — Phase history, open items, and dream backlog
- **CONTRIBUTING.md** — "Where to look" map across all docs
- **docs/DEVELOPER_CONTEXT.md** — Complexity hotspots, dependency flows, inherent limitations
- **docs/ARCHITECTURE.md** — Detailed module breakdown
- **docs/SCIENTIFIC_ACCURACY_REPORT.md** — Physiological models verification (atlas-driven visuals are illustrative, not diagnostic)
- **docs/tensor-physics.md** — The neural-field specification (normative; read before changing any field code)
- **docs/field-resolution.md** — How the field's grid resolution is carried and changed (`voxelDim`), the clipmap fine brick (Phase B) and recursive-zoom cortical patch (Phase C)
- **docs/webgl-fallback.md** / **docs/wasm-engine.md** — WebGL2 fallback and WASM hybrid engine details
- **docs/performance.md** — First-load and bundle budgets, caching policy, frame-time table, soak test, what happens on each kind of failure
- **docs/nwroutine.md** — `.nwroutine` packages, the built-in gallery, the import sandbox and fork lineage
- **docs/field-telemetry.md** — Region statistics of the field: API, GPU pass and CPU twin, tolerance, Scope tab, `field.*` signals
- **docs/anatomy.md** — Anatomy as data: the region atlas (labels + table), the MNI world space, loading a parcellation, cortex or recording, and the phase plan
- **docs/personality.md** — Personality records (Weeks on Fire characters, Jokesters impersonations): schema, adapters, the Persona tab and the seed/sustain loader
- **.github/copilot-instructions.md** — Comprehensive guide for AI agents
