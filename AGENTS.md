# AGENTS.md — Neuro-Weaver Brain Visualization

> This file is intended for AI coding agents. It assumes the reader knows nothing about the project.

---

## 1. Project Overview

**Neuro-Weaver** is a high-performance, WebGPU-based 3D volumetric brain visualization engine. It renders a stylized, animated human brain driven by a real-time 32×32×32 tensor field. The application simulates structured neural signal flow, anatomical regions, and reactive stimuli using GPU compute shaders.

Key capabilities:
- **Four visualization styles**: Organic (surface), Cyber (wireframe), Connectome (fibers + instanced somas), and Heatmap (volumetric thermal gradient).
- **SynaptiX comparative mode**: Dual-buffer human vs AI visualization with built-in phantom activations, resonance highlighting, and anatomical projection of non-32³ activations.
- **Interactive stimuli**: Click to inject signals into specific lobes (frontal, occipital, parietal, temporal, deep).
- **Routine engine**: Scripted, timed sequences of parameters, camera moves, audio, and stimuli (`RoutinePlayer`).
- **BCI playback and live devices**: Stream pre-recorded/synthetic tensors or calibrated Muse/OpenBCI EEG through the human 32×32×32 field.
- **WebXR immersive mode**: WebGL2-backed stereo VR walkthrough and tabletop AR with controller/hand tensor stimulation.
- **Double Mirror sessions**: Local-only synchronized tensor (at the session's recorded `voxelDim`, 32³ by default), webcam-thumbnail, microphone-feature, and note capture with strict `.nwsession` replay/scrubbing, descriptive analysis, and CSV export.
- **AI "dreaming" mode**: ONNX Runtime integration that runs SqueezeNet inference to drive stimulus injection (`InferenceEngine`).
- **Audio reactivity**: Web Audio API microphone input that modulates amplitude and flow speed (`AudioReactor`).
- **Altitude/hypoxia simulation**: Physiological modeling of oxygen deprivation effects on neural signaling.
- **[Phase 1] C++ WASM engine**: Optional hybrid simulation mode — `BrainTensorEngine` (C++/Emscripten) replaces the WebGPU compute shader for tensor physics while keeping the full render pipeline intact.

---

## 2. Technology Stack

| Layer | Choice |
|-------|--------|
| **Language** | Vanilla JavaScript (ES Modules). **No TypeScript.** No React/Vue. |
| **Graphics API** | WebGPU |
| **Shading Language** | WGSL (Vertex, Fragment, Compute, Post-Process) |
| **Math** | Custom `Mat4` library (`math-utils.js`), column-major |
| **Build Tool** | Vite 8, Rolldown (minimal config, dev server + bundling) |
| **ML Runtime** | ONNX Runtime Web (`onnxruntime-web`) |
| **[Phase 1] WASM** | Emscripten (C++ → WASM); `BrainTensorEngine` in `wasm/`; JS bridge in `src/wasm-engine.js` |
| **Test/Verify** | `node --test`, Playwright (dev dependency), Python scripts for visual verification |
| **Deployment** | Manual: `npm run build && npm run deploy` (root `deploy.py`, bundle upload to the storage service; token from `DEPLOY_TOKEN`) |

**Dependencies (`package.json`):**
- `onnxruntime-web` — ONNX inference in the browser

Dev dependencies include `vite` (dev server and build) and `playwright` (browser checks).

**Browser Requirements:**
- Chrome 113+ or Edge 113+ with WebGPU enabled for the primary renderer.
- A WebGL2 fallback renderer is available via `?renderer=webgl` for debugging, automation, and porting work.
- COOP/COEP headers are configured in `vite.config.js` for both `server` and `preview` for `crossOriginIsolated` (required for multi-threaded WASM). Production hosts serving `dist/` must send the same headers — see the header note at the top of `deploy.py`.

---

## 3. Project Structure

> The application modules below (`main.js`, `brain-renderer.js`, `shaders.js`, etc.) live under `src/`, which has grown considerably beyond this list as features shipped (additional `src/ui-*.js`, `src/routine-*.js`, `src/main-*.js` modules, and `src/brain-renderer/`, `src/geometry/`, `src/mini-routines/`, `src/routine-handlers/`, `src/shaders/`, `src/ui/` subdirectories). Treat this as a map of the core/original modules, not an exhaustive `src/` listing — use `Glob`/`Grep` or the Explore agent for a live view of everything under `src/`.

```
brain_viz/
├── index.html              # Main HTML with control panel UI
├── src/
│   ├── main.js                 # Application bootstrap: builds the AppContext and wires the parts
│   ├── brain-renderer.js       # Core WebGPU engine: device, pipelines, render loop
│   ├── brain-renderer-webgl.js # WebGL2 fallback/debug renderer
│   ├── brain-renderer-factory.js # Backend selection + fallback bootstrap
│   ├── renderer-contract.js    # JSDoc-only BrainRendererFacade both backends implement (see CLAUDE.md, docs/webgl-fallback.md)
│   ├── brain-geometry.js       # Procedural brain mesh + circuit grid + soma positions
│   ├── shaders.js              # WGSL shader strings (vertex, fragment, compute, post-process)
│   ├── math-utils.js           # Mat4 operations + easing/spline utilities
│   ├── routine-player.js       # Timed sequence engine (extensible event system)
│   ├── tensor-player.js        # BCI tensor frame playback + synthetic pattern generators
│   ├── bci/                     # Live EEG adapters, DSP, tensor projection, recording/replay
│   ├── telemetry/              # Region statistics of the field, field.* signals, Scope data
│   ├── webxr-manager.js        # XR session, stereo rig, navigation, ray stimuli
│   ├── wasm-engine.js          # [Phase 1] JS loader + bridge for C++ BrainTensorEngine WASM module
│   ├── inference-engine.js     # SqueezeNet wrapper for AI mode; loads onnx-runtime.js on first use
│   ├── onnx-runtime.js         # The only module that imports ONNX Runtime and the model
│   ├── main-features.js        # Features loaded as separate chunks after the first frame
│   ├── error-boundary.js       # Uncaught errors end in a toast or the error card (docs/performance.md)
│   ├── main-gpu-recovery.js    # Device/context loss: pause, recover, or the error card
│   ├── resolution-governor.js  # Steps 64³ → 48³ → 32³ down when frames stay over budget
│   ├── tensor-file.js          # .npy/.bin/.csv parsing and validation
│   ├── assets/models/          # squeezenet1.1.onnx, imported with ?url so its name is hashed
│   ├── audio-reactor.js        # Web Audio microphone reactivity
│   ├── session-format.js       # NWS1 binary codec and strict import validation
│   ├── session-recorder.js     # 10 Hz local multimodal capture + IndexedDB spill
│   ├── session-player.js       # Synchronized human-tensor replay and scrubbing
│   ├── session-analysis.js     # Occipital/audio pairing, heatmap, Pearson, CSV
├── vite.config.js          # Vite config (COOP/COEP headers, ONNX exclude, WASM assets)
├── package.json            # npm manifest (includes build:wasm script)
├── CONTRIBUTING.md         # "Where to look" map across all docs
├── wasm/                   # [Phase 1] C++ BrainTensorEngine source
│   ├── brain_tensor_engine.h    # C ABI declarations
│   ├── brain_tensor_engine.cpp  # C ABI implementation (handles, copies)
│   ├── src/                     # The engine, split by docs/tensor-physics.md section (stencil.cpp = SIMD)
│   └── tests/                   # golden_step_test.cpp, bench_step.cpp
├── scripts/                # Build/deploy/test helper scripts
│   ├── build_wasm.sh       # [Phase 1] Emscripten build script (npm run build:wasm)
│   ├── build_wasm_colab.sh # Colab-flavored WASM build variant
│   ├── check_wasm.sh       # Advisory prebuild check (npm run prebuild)
│   ├── smoke-prod.mjs      # Production smoke test in a real browser — any URL (docs/smoke-prod.md; §4, §7)
│   ├── smoke-prod.allowlist.json  # The (short, reasoned) list of console/network noise it tolerates
│   └── lib/pixels.mjs      # Blank-canvas / changed-frame pixel metrics (tests/test_smoke_pixels.js)
├── tests/                  # Headless `node --test` files, one per topic (see §7)
│   ├── test_uniform_layout.js  # Uniform-struct alignment/drift against src/shaders/uniform-layout.js
│   ├── test_shader.js          # Shader/fiber-geometry contract checks
│   ├── test_tensor_physics.js  # Neural-field fixture (see docs/tensor-physics.md, golden-scenario.js)
│   └── patch_render_test.js    # Older render-pipeline patch/test stub, not run by `npm test`
├── routines/               # JSON/CSV routine data
│   ├── deep_thought.json
│   ├── altitude_simulation.json
│   ├── events.csv
│   └── fmri.csv
├── public/                 # Static assets copied as they are (no hash in the name)
│   └── wasm/               # [Phase 1] Built WASM output (generated by npm run build:wasm)
│       ├── brain_tensor_engine.js
│       └── brain_tensor_engine.wasm
├── verification/           # Canonical verification tree: Python/Playwright scripts + generated screenshots
│   ├── verify_suite.py            # Runs all checks below and reports pass/fail
│   ├── verify_clipmap_webgpu.py   # [Clipmap] Optional, WebGPU-only (not in the suite): fine brick + cortical patch
│   ├── verify_routine_webgpu.mjs  # WebGPU (SwiftShader) routine playback — CI, reported not gating
│   ├── verify_styles_webgpu.mjs   # WebGPU (SwiftShader) per-style pixel regression vs goldens/ — CI, reported not gating
│   ├── goldens/                   # Committed style-*.png goldens for verify_styles_webgpu.mjs
│   ├── verify_brain.py            # Style cycling + WebGL debug controls
│   ├── verify_stimulus.py         # Region stimulus injection
│   ├── verify_camera.py           # Camera preset + spline moves
│   ├── verify_routine.py          # Mini-routines (heartbeat, respiration, electrical)
│   ├── verify_synaptix.py         # SynaptiX AI↔Human resonance
│   ├── verify_neuromodulators.py  # Adrenaline/noradrenaline/oxytocin mini-routines
│   ├── verify_timeline_editor.py  # GUI timeline editor (open, add event)
│   ├── verify_ai_inference.py     # ONNX inference engine + live-source toggle
│   ├── verify_cinematic_fx.py     # Camera shake, chromatic aberration, grain, DoF, fog
│   ├── verify_neurochemical_fx.py # Stress/cortisol/heavy-metal, dendritic growth, sparkle
│   ├── verify_branching.py        # Choice/branching routine logic
│   ├── verify_glitch.py           # Glitch storm corruption simulation
│   ├── verify_training.py         # Neurofeedback Training Mode courses + keyboard demo baseline
│   ├── verify_session.py           # Double Mirror round-trip/lifecycle verification
│   ├── verify_live_input_bus.py    # Live tab mapping matrix UI + one mocked-feature bus tick
│   └── *.png                      # Screenshots generated on each run (gitignored)
├── docs/                   # Architecture, roadmap, and mode-specific docs (see docs/ROADMAP.md, docs/archive/)
├── .github/
│   └── copilot-instructions.md  # GitHub Copilot context instructions
└── .jules/
    └── setup.sh               # Emscripten setup script
```

### Key Module Responsibilities

- **`brain-renderer.js`** — Encapsulates the entire WebGPU state machine. Creates the device, configures the canvas, builds render/compute pipelines, manages uniform buffers, and runs `requestAnimationFrame`. Exposes `setParams()`, `injectStimulus()`, `calmState()`, `resetActivity()`, and `setVoxelData()`.
- **`brain-renderer-webgl.js`** — WebGL2 fallback/debug renderer. Reuses the same CPU geometry generation, tensor inputs, camera contract, and style state, but approximates compute/volumetric behavior on the CPU for easier inspection.
- **`brain-renderer-factory.js`** — Chooses `webgpu` or `webgl` from URL params / `localStorage`, initializes the requested backend first, and falls back only when needed.
- **`synaptix-engine.js`** — Owns AI tensor ingestion/projecting, phantom presets, frame-sequence playback, and resonance stats for SynaptiX mode.
- **`multi-brain-layout.js`** — The two-cortex SynaptiX layout (avatar offsets/scale, bridge anchors and geometry) shared by both backends. Multi-brain rendering goes here, not into `synaptix-engine.js`.
- **`nwroutine-format.js`** / **`nwroutine-gallery.js`** / **`ui-nwroutine-gallery.js`** — Neuro-Script Exchange: `.nwroutine` validation and fork lineage, the built-in gallery catalog, sandboxed file import (untrusted files cannot run `bci_connect` / `drug_delivery`), and `.nwroutine` export. See `docs/nwroutine.md`.
- **`brain-geometry.js`** — Generates a deformed UV sphere (gyri/sulci approximation) and an internal Manhattan-style circuit grid. Provides vertex buffers, index buffers, fiber line buffers, and instanced soma positions.
- **`shaders.js`** — Contains all WGSL code as exported JavaScript template strings. Includes vertex/fragment shaders for the brain surface, instanced soma shaders, compute shader for tensor physics, and post-processing shaders (chromatic aberration, grain, DoF).
- **`routine-player.js`** — Orchestrates timed events (stimulus, camera, lerp, audio, text, choice/branching). Supports sub-routines, procedural generation, CSV parsing, and an extensible handler registry.
- **`tensor-player.js`** — Generates synthetic BCI patterns (alpha waves, working memory, visual burst, seizure spread, meditation) and loads `.bin`, `.npy`, and `.csv` tensor series.
- **`bci/`** — Normalizes Muse Classic/Athena and OpenBCI samples, derives alpha/beta/gamma features, projects them into the human tensor, and owns local `.nwbci` recording/replay.
- **`anatomy/`** — Anatomy as data: the region atlas, MNI world space (`space.js`), and the importer for parcellations, cortex meshes and recordings (`import-worker.js`, `loaded-anatomy.js`). See §5.4b.
- **`telemetry/`** — Region statistics of the field on both backends: the CPU twin (`field-stats.js`), when to sample (`field-stats-sampler.js`), the facade methods (`field-telemetry.js`), `field.*` bus signals and the Scope tab's maths. The only definition of a lobe outside the atlas. See `docs/field-telemetry.md`.
- **`webxr-manager.js`** — Owns immersive VR/AR session lifecycle, per-eye WebGL matrices, controller/hand input, lobe viewpoints, and routine-driven XR rig state.
- **`wasm-engine.js`** — [Phase 1] JavaScript loader and bridge for the C++ `BrainTensorEngine` WASM module. Provides `WasmTensorEngine` class with `init()`, `update()`, `injectStimulus()`, `getTensorData()`, `benchmark()`, and `dispose()`. Gracefully falls back when WASM build is absent.
- **`app-context.js`** / **`frame-tasks.js`** / **`keymap.js`** — the composition layer (§5.8): the typed `AppContext` every setup function takes, the one scheduler for per-frame UI work, and every keyboard binding.
- **`ui/rich-text.js`** — the only way routine text gets formatting (§5.8).
- **`main.js`** — Wires the DOM UI to the renderer, builds the keymap and `AppContext`, initializes `RoutinePlayer`, `AudioReactor`, `TensorPlayer`, and `InferenceEngine`, runs the main update loop, then loads the feature chunks (`main-features.js`). Also wires the WASM engine toggle UI.
- **`training-engine.js`** — Neurofeedback Training Mode: `TrainingEngine` class, simulated 0..1 metric samplers (`calm`, `occipitalAlpha`, `flowResonance`), the `BUILTIN_COURSES` catalog (Calm Focus / Panic Recovery / Flow Sustain), streak/drift-penalty/star scoring, and `localStorage` session history. See `docs/training-mode.md`.
- **`live-input-bus.js`** — `LiveInputBus`: registers live sources (mic, BCI band power, training metrics, ...) and a user-editable source/feature -> renderer-param mapping table with per-mapping scale + attack/release smoothing, applied once per frame via `tick(dt)`. `src/main-live-input-integration.js` / `src/ui-live-input-panel.js` wire it to the "Live" tab. See `docs/live-input-bus.md`.
- **`session-recorder.js` / `session-player.js`** — Double Mirror capture and replay ownership. Recording samples the current human tensor without mutating it; playback exclusively owns the human tensor until stopped and never modifies the SynaptiX partner tensor. See `docs/session-format.md`.

---

## 4. Build and Run Commands

```bash
# Install dependencies
npm install

# Start local dev server (http://localhost:5173)
npm run dev

# Build production bundle to dist/
npm run build

# Preview production build locally
npm run preview

# OpenBCI GUI UDP → browser WebSocket bridge
npm run bci:bridge

# [Phase 1] Build C++ WASM simulation engine (requires Emscripten)
npm run build:wasm

# [Phase 1] Build WASM in debug mode (assertions + safe-heap)
npm run build:wasm:debug
```

**Renderer selection:**
```bash
http://localhost:5173/?renderer=webgpu
http://localhost:5173/?renderer=webgl
```

**Smoke test:**
```bash
npm run build && npm run smoke:prod                       # serves dist/ under /brain-viz/ itself
npm run smoke:prod -- https://test.1ink.us/brain-viz/      # any deployed URL
```
Drives the **built** app in Chromium and exits non-zero on any console error, uncaught exception, failed or 4xx/5xx request, non-isolated page or blank canvas, across the static host checks, the WebGL2 backend, WebGPU (SwiftShader) and an unsupported browser (the `#error` card). Full description: `docs/smoke-prod.md`.

**UI audit:** `npm run build && npm run ui:audit` (any URL: `-- <url>`) — the 5 styles × {1920×1080, 1280×800, 768×1024, 390×844} screenshot matrix on both backends, failing on overlapping panels, under 50 % of the viewport showing the brain, a blank canvas or horizontal scroll; plus the loading / error states, touch gestures and keyboard-only operation. The responsive chrome (panel column → bottom sheet, status stack, toasts) lives in `src/ui/` (`docs/smoke-prod.md` § UI audit). User-facing errors go through `showToast()` / `showErrorCard()` with a designed message — never `alert()` and never a raw `error.message`. Never fetch a `public/` file with a root-absolute `'/routines/…'` — it 404s under `/brain-viz/`; use `assetUrl()` (`src/asset-url.js`).

---

## 5. Critical Architecture Details

### 5.1 Matrix Multiplication Order (Column-Major)

The project uses **column-major** memory layout to align with WGSL standards.

In `math-utils.js`, `Mat4.multiply(A, B)` computes a memory layout equivalent to the mathematical operation **B × A**.

In `brain-renderer.js`, the MVP matrix is constructed as:
```javascript
const pv = Mat4.multiply(view, projection); // result = Projection * View
const mvp = Mat4.multiply(model, pv);       // result = (Projection * View) * Model
```

This produces the correct `P * V * M` matrix for column-vector transformation.

**⚠️ Do NOT refactor the multiplication order to look "standard" (e.g., `multiply(P, V)`). It is already correct for the internal library implementation.**

### 5.2 Compute-Render Synchronization

The tensor animation relies on a Compute Shader writing to `tensorBuffer` that is immediately read by the Vertex Shader in the same frame. This is safe because WebGPU orders commands sequentially in the command encoder:

1. `beginComputePass` (writes `tensorBuffer`)
2. `end`
3. `beginRenderPass` (reads `tensorBuffer`)

**[Sim Clock]** A frame takes 0 to 8 field steps, one per 16 ms of simulated time (`src/sim-clock.js`, `src/sim-frame.js`, spec §12), never one per animation frame. Three rules follow:

- Anything that feeds the field advances per step, from `simListeners` or `runSimulationFrame()`, never per `requestAnimationFrame` and never by counting frames.
- Per-step GPU parameters go into the uniform ring and are addressed by dynamic offset. Two `writeBuffer()` calls to one buffer in a frame both land before the first pass runs.
- `tensorBuffer` and `tensorScratchBuffer` swap after every step. A bind group that names the field is created with `createFieldBindGroup()` (`src/brain-renderer/field-pass.js`); do not keep either handle across frames.

**Do not reverse this order.** The `tensorBuffer` usage flags include both `STORAGE` and `COPY_DST`. In WGSL it is bound as `var<storage, read>` in the vertex stage.

When `tensorPlaybackMode` is `true` (driven by `TensorPlayer`), the compute pass is skipped and the buffer is written directly from JavaScript via `setVoxelData()`.

**[Phase 1] WASM hybrid mode**: When `wasmMode` is `true`, the C++ engine runs `bte_update()` once per field step, in its worker, and the newest result is uploaded via `device.queue.writeBuffer(tensorBuffer, …)` before the render pass. The WebGPU compute pass is skipped in this mode.

### 5.3 Buffer Alignment & Padding

WGSL structs require strict memory alignment, so neither the struct nor the
JavaScript offsets are hand-written any more. `src/shaders/uniform-layout.js`
is the **single source of truth**: it declares the field list once and
*generates* everything downstream.

| Generated export | What consumes it |
| --- | --- |
| `UNIFORMS_STRUCT_WGSL` | Interpolated by every render shader in `src/shaders/*.js` in place of a handwritten `struct Uniforms { … }` |
| `TENSOR_PARAMS_STRUCT_WGSL` | Interpolated by `volumetric-compute.js` in place of `struct TensorParams { … }` |
| `RENDER_UNIFORM_OFFSETS` / `COMPUTE_UNIFORM_OFFSETS` | The `Float32Array`/`DataView` offsets in `src/brain-renderer/uniforms.js` |
| `RENDER_UNIFORM_FLOAT_COUNT`, `RENDER_UNIFORM_BYTE_SIZE`, `COMPUTE_UNIFORM_BYTE_SIZE` | The GPU buffer sizes in `src/brain-renderer/constants.js` |

Padding is *computed* from WGSL uniform-address-space AlignOf/SizeOf rules —
do not add `padN` fields to force alignment, and do not write down a byte
count anywhere else. The current render struct happens to be 100 floats
(400 bytes, allocated as 512 after the 256-byte binding alignment) and
`TensorParams` 176 bytes, but treat those as outputs of the layout, not as
constants to maintain: they change the moment a field is added.

**To add a uniform: add one entry to `RENDER_UNIFORM_LAYOUT` (or
`COMPUTE_UNIFORM_LAYOUT`) and nothing else.** The WGSL struct, the JS write
offset, and the buffer size all follow. `tests/test_uniform_layout.js` (run by
`npm test` in CI, no WebGPU or browser needed) fails the build if a shader
re-introduces a handwritten struct, if a struct's field order drifts, or if
any offset violates WGSL alignment.

### 5.3a SynaptiX Uniform / Buffer Notes

- SynaptiX uses a second 32×32×32 storage buffer, `aiTensorBuffer`, alongside the human `tensorBuffer`.
- The render uniform path includes `aiInfluence`, `resonanceThreshold`, and `aiLayer`; they are declared once in `RENDER_UNIFORM_LAYOUT` (`src/shaders/uniform-layout.js`) and reach every WGSL struct through the generated `UNIFORMS_STRUCT_WGSL`.
- SynaptiX rendering is enabled when `style >= 4.0`.
- Non-32³ tensors are projected in `synaptix-engine.js` using the default mapping:
  - early activations → occipital
  - lower-mid → temporal
  - upper-mid → parietal
  - deep → frontal
- Built-in "phantom" presets are code-native and do not require external assets; story routines rely on them for first-run demos.

### 5.4 Stimulus Injection Lifecycle

`injectStimulus(x, y, z, intensity)` in `brain-renderer.js` updates `this.stimulus.pos` and `this.stimulus.active`. These are uploaded to the compute uniform buffer in `updateUniforms()`. After upload, `stimulus.active` is auto-reset to `0.0` so it fires for exactly one frame unless re-triggered.

**WASM mode**: when `wasmMode` is active, `injectStimulus()` also calls `wasmEngine.injectStimulus()` so that the C++ engine applies the same Gaussian pulse immediately — including the paint brush radius and eraser flag, which the old five-argument C entry point could not express.

### 5.4a The Neural Field Contract

The volumetric field has three consumers — the WGSL compute shader
(`src/shaders/volumetric-compute.js`), the CPU reference
(`src/physics/tensor-field.js`), and the C++/WASM engine
(`wasm/brain_tensor_engine.cpp`) — and they had drifted into three different
feature sets, with parameters silently dropped at the C ABI.

[`docs/tensor-physics.md`](docs/tensor-physics.md) is now the **specification**,
not a description of the code. The CPU reference and the C++ engine cite its
section numbers step by step; `npm run test:golden` compares them against a
committed 32³ fixture; §8 records the four places the CPU model deliberately
differs from the shader and why each one has to.

- The WebGL2 fallback no longer has physics of its own — it calls the reference
  stepper. Do not reintroduce a per-renderer field loop.
- A parameter the field reads must be in `COMPUTE_UNIFORM_LAYOUT`. The C ABI
  struct `wasm/brain_tensor_params.h` is generated from it by
  `scripts/gen_wasm_params.mjs`, and `npm test` fails if it is stale.
- Changing the physics: spec first, then both CPU implementations together,
  then the WGSL; regenerate the fixtures and run `npm run test:all` and
  `npm run test:wgsl` (the compute shader vs the CPU reference, §9.2).
- Never upload a parameter the field ignores. §6.14 of the spec lists the few
  `TensorParams` fields no stepper reads; a slider or Live Input Bus sink that
  drives one says so in the UI. Neuromodulation is §3.4.

### 5.4b Anatomy Is Data (the Region Atlas)

Region physics used to be lobe thresholds (`regionZone()`) copied into the
WGSL, the CPU reference and the C++ engine. It is now an input: a `voxelDim`³
label volume plus a ≤256-row table of `(decay, diffusion, flowBias, zone)`
(`docs/tensor-physics.md` §3.1, [`docs/anatomy.md`](docs/anatomy.md)). All
three steppers read the same atlas, and `renderer.setRegionAtlas(atlas | null)`
/ `getRegionAtlas()` are on the shared facade.

- The lobe rules exist only in `src/anatomy/procedural-atlas.js` (the default
  atlas; with it the field steppers are bit-identical to the old thresholds).
  `tests/test_region_atlas.js` fails the build if a threshold copy appears
  anywhere else in `src/`, `wasm/` or `scripts/`.
- On the GPU the labels are an `r8uint` 3D texture and the table a 4 KiB
  uniform array, not storage buffers (compatibility-mode storage limits).
  The label texture is a `voxelDim`-sized resource: created in
  `createTensorStorageBuffers()`, resampled and rebuilt by `setVoxelDim()`.
- `npm run verify:region-atlas` checks it in the running app on both backends.
- **World space** is `src/anatomy/space.js`: MNI millimetres (RAS+) to engine
  space, once. The brain faces the viewer, so the subject's left is x > 0
  (`HEMISPHERE_X`). Never write a hemisphere's sign, or a millimetre scale, anywhere else.
- **Loaded anatomy** (the Anatomy tab: `src/anatomy/loaded-anatomy.js`,
  `src/ui-anatomy-panel.js`): NIfTI parcellations, a glTF cortex
  (`renderer.setCortexMesh(mesh | null)` on both backends) and 4D NIfTI
  recordings. Files are untrusted: parse them only in the import worker, check
  the header before inflating, and never resample labels with interpolation.
  Nothing is sent anywhere.
- A derived anatomical file goes into `public/anatomy/` only with its licence,
  sources and checksum in `public/anatomy/LICENSES.md`.
- `npm run verify:anatomy` checks the tab on both backends.
- Atlas-driven visuals are **illustrative, not diagnostic** — see §11.

### 5.5 WASM Hybrid Architecture

See [`docs/wasm-engine.md`](docs/wasm-engine.md) for the full specification.  Key points:

- `WasmTensorEngine` (`src/wasm-engine.js`) lazily loads
  `public/wasm/brain_tensor_engine.{mjs,wasm}` from a URL built off
  `import.meta.env.BASE_URL`, so it resolves under `base: '/brain-viz/'`.
- If the WASM build is absent, `init()` returns `false` and `wasmMode` stays `false` — **no breakage**.
- Parameters cross the ABI as a `BrainTensorParams` struct generated from
  `COMPUTE_UNIFORM_LAYOUT` — not as a positional argument list. `bte_params_byte_size()`
  and `bte_params_layout_hash()` (a fingerprint of every field's name, type and offset)
  is checked at init so a `.wasm` built from a stale layout is refused rather
  than read at shifted offsets.
- The C++ engine implements the same spec as the CPU reference, and
  `npm run test:golden` proves it (host C++17 compiler only; no Emscripten).
- Sources live in `wasm/src/`, split by spec section; the TU list and every
  flag set (host golden, em++ release/debug, clangd) come from
  `scripts/wasm_flags.sh`. `-msimd128` is **on**, and `wasm/src/stencil.cpp`
  is an explicit SIMD kernel that must stay bit-identical to its scalar
  fallback — never `-mrelaxed-simd`, never `wasm_f32x4_max` for `std::max`.
  So are the §6.3/§6.4 fiber gathers (`wasm/src/gather.cpp`). 64³ is ~50 ms
  single-threaded, 14–21 ms on 4 threads; see `docs/wasm-engine.md` →
  *Performance*.
- [Phase D] The engine runs in a module Worker (`src/wasm-engine-worker.js`);
  the renderer holds `WasmEngineProxy` (same API; the field is one frame
  behind; `getTensorData()` returns `null` when no step finished; `benchmark()`
  is async). `step()` = serial prologue, contiguous z-slabs on a fixed pool
  (`wasm/src/thread_pool.*`, ≤ 4 threads, one barrier, no stealing), serial
  epilogue. Output is bit-identical at every thread count — `test:golden`
  compares hashes at 1–4 threads — so a new cross-voxel statistic must reduce
  per-slab partials in slab order, never accumulate across slabs.
- A `WASM_PTHREADS=1` build is refused at init on a page that is not
  cross-origin isolated (`brain_tensor_engine.build.json` manifest); pthreads
  stay off until `npm run verify:isolation` passes on the production host
  (`deploy/nginx-isolation.conf`).
- clangd: `wasm/compile_flags.txt` for a fresh clone; `npm run
  gen:compile-commands` (host, no emsdk) or `:wasm` (Emscripten graph) writes
  `wasm/compile_commands.json`.
- Heap views are re-derived after every call: `ALLOW_MEMORY_GROWTH=1` detaches
  the old `HEAPF32.buffer` on growth, so a cached view silently becomes empty.

### 5.6 One Field Resolution, Nine Consumers

See [`docs/field-resolution.md`](docs/field-resolution.md) for the full picture.

The grid size used to be the literal `32`, retyped independently in both
renderer constructors, in WGSL (`const VOXEL_DIM: u32 = 32u`), in the C++
engine, in SynaptiX, in the BCI resampler, in the NWS1 manifest, in the
coupling model's region index lists, and in the sonification lobe stats. It was
never a value, so it could never be changed — which blocked every "more detail"
ambition (fractal soma zoom, gyrus-scale resonance, XR walkthrough) behind it.

- `src/voxel-dim.js` is the single source of truth. `DEFAULT_VOXEL_DIM` is still
  32, so nothing about the default behaviour moved.
- **Never write a bare `32`, `32 ** 3` or `32*32*32` for a grid size.** Use
  `voxelCountFor()`, `tensorByteLengthFor()`, `fiberAffinityByteLengthFor()`, or
  `inferVoxelDim()` for a buffer you were handed.
- `setVoxelDim(dim)` is on the shared facade and implemented on both backends.
  It resamples the live field rather than resetting it, and rebuilds every
  dim-sized buffer *and the bind groups that captured them*.
- WGSL reads `uniforms.voxelDim` / `params.voxelDim` through `voxel_dim()`.
  `npm test` fails if a shader re-declares a compile-time `VOXEL_DIM`, or calls
  `voxel_dim()` without defining it from a binding it declares.
- NWS1 sessions carry their dimension in `tensor.shape`; old 32³ files load
  unchanged, and `SessionPlayer` resamples into the renderer's current grid.

**Clipmap (Phases B–C, WebGPU only).** A 64³ fine brick, a window into a 256³
lattice, follows the camera (or a recent stimulus) once you zoom in, and below
a further threshold a cortical patch replaces the organic mesh around it.
Policy is pure JS in `src/clipmap/`; GPU work in `src/brain-renderer/clipmap.js`.

- **The §6 step body exists once**, in `src/shaders/field-step.js`, and both
  the coarse shader and the brick emit it. Never write a second copy of a
  field stage into another shader — `npm test` fails if one appears.
- The nesting is one-way: the brick never writes the coarse field, so NWS1,
  the golden fixture, WASM and the WebGL fallback are unaffected
  (`docs/tensor-physics.md` §8.5, §11).
- `BrickParams` is generated from `BRICK_UNIFORM_LAYOUT`, like the other two
  structs. It is not part of `TensorParams` (that is the physics ABI).
- The budget governor reads `cognitiveLoad` and must never write it — it is a
  physics input. GPU time comes from `GPUTimer`, which now times every pass.
- A new GPU resource the brick binds that captures a coarse buffer must be
  rebuilt in `createBrickBindGroups()`, which `setVoxelDim()` calls.
- WGSL reserved words (`target`, `meta`, …) as identifiers make Chrome reject
  the whole module; `tests/test_shader.js` scans for them.

### 5.6a Capabilities, Async Pipelines and Context Loss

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

### 5.7 One Handler per Event Type; Phenomena Are Data

See [`docs/phenomena.md`](docs/phenomena.md).

The routine engine had 1025 lines in `routine-player.js` and handlers
registered in five places, and later registrations silently replaced earlier
ones. Melatonin, neuroplasticity, eureka_moment and others had two or three
live definitions. 44 mini-routine hotkeys were shadowed. Lerps targeted params
the renderer never had (`synapticDensity`, `pathwayWidth`). Five render
uniforms were uploaded but read by no shader.

- **One handler per type.** `src/routine-handlers.js` builds a
  `HandlerRegistry` (`src/routine-registry.js`) that throws on a duplicate
  type. `player.registerHandler()` throws too. App integrations that register
  at runtime list their types in `INTEGRATION_EVENT_TYPES`. Old names are
  data in `EVENT_ALIASES`, resolved before the "unhandled" warning.
- **A new phenomenon is a preset file, unless it needs a new shader or field
  effect.** "Lerp these params with these envelopes, maybe stimulate a region,
  show a caption" is `src/phenomena/presets/<id>.json` plus one import line in
  `src/phenomena/index.js`, not a handler. If it needs something new, add the
  uniform or field effect first (§5.3, §5.4a); the phenomenon is still a preset.
- **One param set.** `DEFAULT_RENDERER_PARAMS` (`src/renderer-params.js`)
  is used by both backends. Every lerp, preset envelope, and uniform-fed
  param must be a key there. A uniform no shader reads needs a documented
  entry in `UNREAD_RENDER_UNIFORMS` (`tests/test_routine_engine.js`).
- **Routine clock, not the routine.** Handlers schedule follow-ups with
  `player.scheduleEvents(events)` or `player.after(sec, fn)`. Both pause, seek
  and loop with the routine. Never push into `player.routine`. A delayed
  `startLerp` reads its start value when the delay ends.
- **Mini-routines** live only in `src/mini-routines/` object literals, and
  every key is unique. Never assign into `MINI_ROUTINES` from app code. The
  key that plays one is bound in `src/keymap.js` (§5.8).
- `tests/test_routine_engine.js` (in `npm test`) enforces all of the above.
  It runs every handler against a fake renderer and fails on a param it
  drives that the renderer does not have.

### 5.8 One Keymap, One Frame Scheduler, No HTML

- **Keys.** `src/keymap.js` declares every binding (`{ key, modifiers, scope,
  action, label, group }`) and one listener dispatches them. A duplicate throws,
  so `npm test` fails; only `keymap.js` and `ui/panel-layout.js` (focus keys
  inside the panel) may listen for keys. Digits `1`–`5` switch the style and
  nothing else; `6`–`8` start the training demos; routines that used to sit on a
  digit are on Alt+digit; `` ` `` toggles synth mode, where the home row plays
  notes and no routine fires. The legend is generated from the bindings.
- **Wiring.** Setup functions take the parts of `AppContext`
  (`src/app-context.js`) they need, named in a `Pick<…>`, not positional
  arguments. Panels return `{ dispose() }`.
- **Per-frame UI work** is a task: `frameTasks.add(name, run, { hz })`
  (`src/frame-tasks.js`). Do not start another `requestAnimationFrame` loop or
  `setInterval` for the UI, and write the DOM through `src/ui/dom-write.js` so an
  unchanged value costs nothing. `npm run bench:idle` measures it.
- **Text is never markup.** Routine files, imports and bridge messages are
  untrusted. ESLint bans `innerHTML`, `outerHTML` and `insertAdjacentHTML` in
  `src/` (the static shell template is the one exception); formatted routine
  text goes through `renderRichText()` (`src/ui/rich-text.js`). The
  Content-Security-Policy in `scripts/csp.mjs` is the second line of defence.

---

## 6. Code Style Guidelines

- **Pure JavaScript only.** Do not introduce TypeScript syntax (types, interfaces, generics) into `.js` files.
- **ES Modules everywhere.** Use `import`/`export`; no CommonJS.
- **No external frameworks.** Keep the codebase framework-free.
- **Follow existing naming:** `camelCase` for variables/functions, `PascalCase` for classes.
- **Comments:** Inline comments use `// [Neuro-Weaver]` or `// [Phase N]` tags for major subsystem changes.
- **Magic numbers:** Prefer named constants in shader strings (see `CONSTANTS` block in `shaders.js`).

---

## 7. Testing Instructions

Automated coverage is deliberately narrow and headless — no Jest/Vitest, no
browser:

```bash
npm test             # every headless check side by side, each run to the end: test:unit, check:facade, lint, typecheck, knip
npm run test:unit    # node --test, one file per topic: uniform layout, shaders, neural-field fixture, routine clock + engine, …
npm run test:golden  # the C++ engine against the same fixtures (host C++ compiler)
GOLDEN_WASM=1 npm run test:golden  # + the em++ SIMD build under node (needs emsdk)
npm run bench:wasm   # bte_update() ms/step at 32³/48³/64³, SIMD vs scalar (needs emsdk)
npm run test:golden:sanitize  # the host golden test under ASan+UBSan, then TSan
npm run test:all     # npm test + npm run test:golden
npm run test:wgsl    # the WGSL compute shader against the CPU reference (Playwright Chromium, SwiftShader)
npm run typecheck    # tsc --noEmit, checkJs on for src/ minus the @ts-nocheck backlog (see §3 and CLAUDE.md)
npm run lint         # ESLint: eslint:recommended + JSDoc tag validity + bare-32 / routine-clock / no-HTML rules, no formatting rules
npm run knip         # no unused files, exports or dependencies (knip.json lists script entry points)
npm run check:bundle # after `npm run build`: entry chunk ≤ 400 kB, first-visit budget, dist/assets/* within 10% of scripts/bundle-budget.json
npm run verify:hardening # after `npm run build`: device loss, context loss, uncaught errors, bad files, offline, … each end in a recovery or a designed message (docs/performance.md)
npm run verify:cache -- <url>  # a deployed host's Cache-Control against docs/performance.md § Caching
npm run bench:frames # after `npm run build`: frame-time p50/p95 per style × field resolution × clipmap (WGSL_ORACLE_GPU=hardware for the real GPU)
npm run bench:idle   # after `npm run build`: main-thread time per frame with the app idle (docs/performance.md)
npm run soak         # after `npm run build`: 30-minute leak check, both backends; writes soak-out/soak.svg
npm run verify:webgpu-routine  # WebGPU (SwiftShader) routine playback keeps running and advancing
npm run verify:webgpu-styles   # WebGPU (SwiftShader) per-style screenshots vs verification/goldens/ (--update to rewrite)
npm run verify:gpu-context     # WebGPU (SwiftShader) + WebGL: capabilities, reduced-limits adapter, lazy pipelines, shader diagnostics, HDR, WebGL context loss/restore
npm run verify:region-atlas    # WebGPU (SwiftShader) + WebGL: region atlas upload, setVoxelDim(48|64) resamples the labels and rebuilds the bind groups, clipmap brick
npm run verify:field-stats     # WebGPU (SwiftShader) + WebGL: GPU region statistics vs the CPU twin, readback ring, highlight, Scope tab
npm run verify:anatomy         # WebGPU (SwiftShader) + WebGL: the Anatomy tab — cortex in every style and after GPU loss, parcellation at every resolution, recording, refused files
npm run verify:sim-clock       # WebGPU (SwiftShader) + WebGL: same field at any frame rate, two stimuli in one frame, hidden tab, canvas at DPR 2
npm run check:facade # standalone: both backends implement src/renderer-contract.js
```

Everything else is manual and visual:

1. Run `npm run dev` and open the provided localhost URL in a modern browser.
2. Verify the brain renders and animates smoothly (~60 FPS).
3. Use the control panel to switch styles, adjust sliders, and click stimulus buttons.
4. Press `1`–`5` to switch styles, letter keys (`d`, `e`, `j`, `a`, `m`, `n`, …) or Alt+digit to trigger mini-routines, and click the `?` button for the full list (the `?` key plays a routine).
5. Enable "Audio Reactivity" and make noise to see parameters react.
6. Enable the SynaptiX tab's Live Source (AI dreaming) to verify ONNX model loading and inference.
7. Load a BCI pattern from the "BCI Tensor Playback" panel and press Play.
8. **[Phase 1]** After running `npm run build:wasm`, click the "Simulation Engine" toggle in the Activity tab to enable WASM mode and verify the brain continues to render correctly.
9. For automation/debug passes, switch to `?renderer=webgl` and use the WebGL debug controls for wireframe, tensor-point visibility, and layer isolation.

**Production smoke test:** `npm run smoke:prod` (see §4 and `docs/smoke-prod.md`).

**Automated verification via WebGL fallback (recommended for CI):**
All Playwright-based verification scripts force `?renderer=webgl` for reliable headless execution. The WebGL path provides deterministic screenshots and stable console behavior.

Headless WebGPU *is* usable, with the right flags: `--enable-unsafe-webgpu --enable-features=Vulkan --use-vulkan=swiftshader --use-webgpu-adapter=swiftshader --use-angle=swiftshader` (`scripts/lib/chromium.mjs`, shared by `test:wgsl`, the smoke test, the hardening checks and the two `verification/verify_*_webgpu.mjs` scripts). With `--use-angle=vulkan` instead, stock Chrome for Testing 145, 159 and 161 lose the device one to three frames after a WebGPU canvas first presents, with no app code involved; compute-only work such as the WGSL oracle is unaffected. Some containers ship Chrome behind a wrapper that adds switches and hides the difference, so test a change to these flags with `CHROME_PATH` pointing at an unmodified build. `verification/verify_clipmap_webgpu.py` still passes `--use-angle=vulkan`; it is not part of `verify_suite.py`. SwiftShader runs at roughly one frame per second, so use small viewports and wait on simulation time, not wall-clock time.

```bash
# Run the full suite
python verification/verify_suite.py

# Or run individual checks
python verification/verify_brain.py             # Style cycling + WebGL debug controls
python verification/verify_stimulus.py          # Region stimulus injection
python verification/verify_camera.py            # Camera preset + spline moves
python verification/verify_routine.py           # Mini-routines (heartbeat, respiration, electrical)
python verification/verify_synaptix.py          # SynaptiX AI↔Human resonance
python verification/verify_neuromodulators.py   # Adrenaline/noradrenaline/oxytocin mini-routines
python verification/verify_timeline_editor.py   # GUI timeline editor (open, add event)
python verification/verify_ai_inference.py      # ONNX inference engine + live-source toggle
python verification/verify_cinematic_fx.py      # Camera shake, chromatic aberration, grain, DoF, fog
python verification/verify_neurochemical_fx.py  # Stress/cortisol/heavy-metal, dendritic growth, sparkle
python verification/verify_branching.py         # Choice/branching routine logic
python verification/verify_glitch.py            # Glitch storm corruption simulation
python verification/verify_bci_device.py        # Mocked Muse GATT + OpenBCI UDP/WebSocket bridge
python verification/verify_webxr.py             # Mocked stereo XR + routine rig/raycast/fallback
python verification/verify_session.py           # NWS1 capture/replay/analysis/lifecycle checks
python verification/verify_live_input_bus.py    # Live tab mapping matrix UI + one mocked-feature bus tick
```

`verification/` is the single canonical verification tree (tracked in git; only generated screenshots/`__pycache__` are gitignored). There is no separate `tests/verification/` tree — it was removed as part of consolidating the two parallel suites that used to exist.

### 7.1 CI Contract

`.github/workflows/ci.yml` runs on every push/PR to `main`, one job per kind of check,
so a failure in one never skips the others. `.github/actions/setup` does `npm ci` and,
for browser jobs, installs Python Playwright's Chromium.

**Gating:**

1. `static` — a matrix of `npm run lint`, `typecheck` (`tsc -p jsconfig.json --noEmit`, `checkJs` on for `src/` minus files marked `// @ts-nocheck — checkJs backlog`), `check:facade` and `knip`.
2. `unit` — `npm run test:unit` (`node --test`) with `REQUIRE_NAGA=1`, after a cached `cargo install naga-cli`: uniform layout, shaders (WGSL reserved words and naga validation of every WGSL source), the neural-field golden fixtures, field resolution, the clipmap.
3. `golden` — the C++ engine (`BTE_SRCS` in `scripts/wasm_flags.sh`) built with clang, no Emscripten, against the same fixtures; `BTE_WERROR=1`.
4. `sanitize` — `npm run test:golden:sanitize` (ASan+UBSan, then TSan) with g++ and `BTE_WERROR=1`.
5. `build` — `npm run build` and `npm run check:bundle` (entry chunk, first visit and per-file budgets); uploads `dist/`.
6. `smoke` — `npm run smoke:prod -- --legs static,webgl,unsupported,stalled` on that `dist/` (`docs/smoke-prod.md`).
7. `hardening` — `npm run verify:hardening`.
8. `ui-audit` — `npm run ui:audit -- --renderers webgl`.
9. `verification` — `python3 verification/verify_suite.py`, the WebGL-fallback (`?renderer=webgl`) Playwright suite described above.

**Reported, not gating** (step-level `continue-on-error`, because headless SwiftShader
WebGPU is not reliable enough to block on):

- `webgpu-smoke` — the WebGPU smoke leg (it fails, never skips, when an adapter comes up and the canvas is blank) and the WebGPU UI audit matrix.
- `webgpu-checks` — `npm run test:wgsl` (the WGSL oracle, `docs/tensor-physics.md` §9.2), `verify:webgpu-routine`, `verify:webgpu-styles` (pixelmatch vs `verification/goldens/`, diffs uploaded as `style-diffs`), `verify:region-atlas` (§5.4b), `verify:sim-clock` (§5.2), `verify:field-stats` (`docs/field-telemetry.md`) and `verify:anatomy` (§5.4b).

The WASM build (`npm run build:wasm`) stays a local/manual step and is **not** a CI gate unless an Emscripten toolchain is added to the workflow later.

A browser check never depends on frame rate: it waits for a condition, or holds the loop and steps frames (`window.__routineDebug.frames`, `docs/smoke-prod.md`).

---

## 8. Deployment Process

1. Build the production bundle:
   ```bash
   npm run build
   ```
2. Run the deployment script:
   ```bash
   DEPLOY_TOKEN=... npm run deploy   # = python deploy.py
   ```
   The root `deploy.py` zips `dist/` (skipping files whose remote size already matches) and uploads the bundle to the storage service's API, which publishes it under `TARGET_FOLDER` (default `brain-viz`). **No credentials are stored in the repo** — the upload token comes from the `DEPLOY_TOKEN` environment variable. There is exactly one deploy script (the old `scripts/deploy.py` shim was removed). It refuses a dirty tree, a `dist/` not built from `HEAD` (checked via `dist/version.json`), or a non-UTF-8 / wrong-base `index.html`, and verifies the live `version.json` SHA afterwards. The old SFTP path is gone; `docs/archive/deploy-contabo-template.py` is historical reference only.
3. Response headers (COOP/COEP) and redirects (`deploy/nginx-redirects.conf`) are serving-host configuration that the script cannot ship — see the docstring at the top of `deploy.py`.

**Do not edit files in `dist/` directly.** Always edit source files and re-run `npm run build`.

---

## 9. Security Considerations

- **Deploy credentials:** none are in the tree — `deploy.py` reads `DEPLOY_TOKEN` from the environment. Never hardcode a token or password in a script. (Earlier SFTP versions of the deploy script in git history contained a plaintext password; treat that credential as compromised.)
- **Cross-Origin Isolation:** `vite.config.js` sets `Cross-Origin-Opener-Policy: same-origin` and `Cross-Origin-Embedder-Policy: require-corp` on both the dev server and `vite preview`; the production host must set them too (see `deploy.py`). This is required for `SharedArrayBuffer` and multi-threaded ONNX WASM, but it blocks certain cross-origin resources (e.g., external images/audio) unless they send appropriate CORS headers.
- **Content-Security-Policy:** `scripts/csp.mjs` is the policy; `vite preview` sends it and `deploy/apache.htaccess` / `deploy/nginx-isolation.conf` repeat it (`tests/test_csp.js`). No inline script except the hashed boot script, and no `'unsafe-eval'`. `npm run smoke:prod` fails on a violation.
- **Imported text:** routine captions, choices and narrative are rendered by `src/ui/rich-text.js`, never parsed as HTML (§5.8, `docs/nwroutine.md`).
- **Microphone access:** `audio-reactor.js` requests `getUserMedia({ audio: true })`. This triggers a browser permission prompt.
- **External audio URLs:** Some routines fetch audio from external URLs (`cdn.freesound.org`). Ensure these URLs are HTTPS and CORS-enabled.
- **Tensor files are untrusted:** `src/tensor-file.js` validates every user-supplied `.bin`, `.npy` and `.csv` (header, dtype, shape, length, finite values, size) before anything reaches a GPU buffer. Parse a new import format there.

---

## 10. Inherent Limitations & "Here be Dragons"

- **Repository size:** The `.git` pack is large (~32 MB) because `node_modules` was accidentally committed early in history, and large binaries (WASM, ONNX, verification media) are stored directly in the repo. **Use shallow clones:** `git clone --depth 1`. Future large binaries are tracked via Git LFS (see `.gitattributes`).
- **Backend split:** WebGPU remains the authoritative renderer. The WebGL2 fallback is a debug/reference path with simplified CPU-side simulation and shading, so visual parity is approximate rather than exact.
- **Memory management:** Geometry buffers are allocated once at startup. Window resize destroys and recreates the depth texture and render target, but **not** the geometry buffers. If mesh parameters change, buffers must be explicitly destroyed and recreated in `brain-renderer.js`.
- **Routine branching pauses the engine:** `choice` and `wait` events pause `RoutinePlayer` until user interaction or an external signal is received. Ensure UI handlers correctly call `player.resume()` or `player.triggerSignal()`.
- **ONNX WASM path fragility:** `onnx-runtime.js` uses Vite-specific `?url` imports for WASM files. Changing the build tool would break this.

---

## 11. Scientific Accuracy Notes

The project includes a `docs/SCIENTIFIC_ACCURACY_REPORT.md` that evaluates the physiological models (barometric formulas, brain anatomy mapping, hypoxia vulnerability, cortisol effects, etc.). Key verified facts:
- Barometric formula and oxygen saturation calculations are correct.
- Anatomical region mappings (frontal, occipital, temporal, parietal) point the right way, but the default atlas is a set of hand-placed boxes, not a parcellation; a loaded region atlas (§5.4b) changes what the field does, not what it means. **Atlas-driven visuals are illustrative, not diagnostic** — no clinical claim of any kind.
- The serotonin color shift is **metaphorical**, not literal color perception.
- Cortisol-induced structural decay is grounded in research on dendritic atrophy.

When adding new physiological simulations, consult or update `docs/SCIENTIFIC_ACCURACY_REPORT.md`.

---

## 12. Quick Reference: Adding a New Feature

1. **New shader effect?** Add WGSL code to `shaders.js`, update uniform structs, and mirror the JavaScript offset layout in `brain-renderer.js` `updateUniforms()`.
2. **New routine phenomenon or event type?** If it only animates existing params (plus an optional stimulus and caption), add a preset in `src/phenomena/presets/` (see [`docs/phenomena.md`](docs/phenomena.md)). Otherwise add one handler to a module in `src/routine-handlers/` (duplicates throw), and, for a hotkey, add the routine to `src/mini-routines/` and bind it in `src/keymap.js`.
3. **New BCI pattern?** Add a generator method to `tensor-player.js` and register it in `BUILTIN_PATTERNS`.
4. **New UI control?** Add the HTML input to `index.html`, map it in `main.js` `initUIControls()`, and ensure `routine-player.js` can lerp it if needed.
5. **New post-processing effect?** Modify `postFragmentShader` in `shaders.js` and add the corresponding parameter to `renderer.params`.
6. **New neural-field behaviour?** Edit [`docs/tensor-physics.md`](docs/tensor-physics.md) first, then `src/physics/tensor-field.js` and the C++ engine (`wasm/src/`) together, then the WGSL compute shader; regenerate the fixtures (`node scripts/gen_tensor_fixture.mjs`) and run `npm run test:all` and `npm run test:wgsl`.
7. **New region or anatomy rule?** It is data, not code: a row in a region atlas, or a change to `src/anatomy/procedural-atlas.js` for the default (see [`docs/anatomy.md`](docs/anatomy.md)). Never write a lobe threshold into a shader, the C++ engine or the CPU reference.
8. **New character / personality brain?** It is a record, not code: a JSON file in `src/personality/presets/` plus one import line in `src/personality/library.js`, or a `personality` object on a weeks_on_fire character (see [`docs/personality.md`](docs/personality.md)). Records only choose the initial field, the §3.4 neuromodulator params and stimulus targets — never add a field effect for one.
9. **New panel or feature the first frame does not need?** One entry in `FEATURES` (`src/main-features.js`), never a static import from `main.js`: the entry chunk is capped at 400 kB. A new download, file import or `requestAnimationFrame` loop also needs its failure path; see [`docs/performance.md`](docs/performance.md).

---

## 13. Related Documentation

This file is the source of truth other agent-guardrail files sync from — `CLAUDE.md`, `.github/copilot-instructions.md`, and `docs/grok-agent-guide.md` should not contradict it. See [`CONTRIBUTING.md`](CONTRIBUTING.md) for the full "where to look" map, and [`docs/ROADMAP.md`](docs/ROADMAP.md) for phase history, open items, and the dream backlog. Superseded planning documents live in [`docs/archive/`](docs/archive/) and should not be treated as current.

---

## Cursor Cloud specific instructions

Dependencies are refreshed automatically on startup by the update script (`npm install`, plus the Python Playwright + Chromium install used by the verification suite). The notes below are non-obvious caveats; standard commands live in §4 and §7 and `package.json`.

- **Use the WebGL renderer for all headless/automated/manual testing in this VM.** WebGPU is not available in the automation browser, so open `http://localhost:5173/?renderer=webgl`. The default `?renderer=webgpu` will show an error overlay or blank canvas here.
- **The verification suite uses Python Playwright, not the npm `playwright` dependency.** It needs `pip install playwright` and `python3 -m playwright install chromium` (both handled by the update script). Run it with `python3 verification/verify_suite.py`. Each script spawns its *own* dev server (`--strictPort`, ports 5180–5196), running Vite's bin directly (so `terminate()` stops it) with `--bypass-lock` (Vite 8 otherwise refuses a second dev server in one project), so it is independent of any `npm run dev` you have running on `5173`.
- **`npm run build` is runnable as-is** — it is `vite build` plus an advisory `prebuild` check (`scripts/check_wasm.sh`) that only warns, never fails, when no WASM build is present. It does **not** run `npm run build:wasm` or need Emscripten. Only `npm run build:full` (or `npm run build:wasm` directly) sources Emscripten from `/root/emsdk/emsdk_env.sh` (not installed here) — the WASM engine is optional with a graceful runtime fallback, so only install/activate emsdk if you specifically need WASM hybrid mode.
- **`verification/` and `dist/` are gitignored**, so screenshots produced by the verify scripts and the Vite build output never dirty the working tree.
