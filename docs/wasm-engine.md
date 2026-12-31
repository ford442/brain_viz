# WASM Engine — Technical Documentation

> **Status**: the C++ engine implements the full neural-field contract in
> [`docs/tensor-physics.md`](./tensor-physics.md) and is held to it by
> `npm run test:golden`.
>
> **History note.** This page used to claim the C++ engine mirrored the WGSL
> compute shader "step for step". That was untrue from Phase 1 onwards: the
> engine implemented a subset (no `cognitiveLoad`, no `stress`, no paint radius
> or eraser, no fiber coupling, no criticality cascade, no SynaptiX), and the
> 13-float C ABI silently discarded every parameter beyond those it named.
> The physics is now specified in one document, implemented twice, and the two
> are compared by a test.

---

## Overview

Neuro-Weaver uses a **hybrid simulation architecture** introduced in Phase 1:

| Mode | Physics runs on | Description |
|------|----------------|-------------|
| **WebGPU Compute** (default) | GPU | WGSL compute shader parallelises all 32 768 voxels simultaneously. |
| **C++ WASM** (hybrid) | CPU, in a dedicated Worker | Emscripten-compiled `BrainTensorEngine` steps the field off the main thread (Phase D, *Off the main thread* below); the render loop uploads the newest finished field to the GPU storage buffer, one frame behind. |

Both modes write identical data into the same `tensorBuffer` WebGPU storage buffer, so the render pipeline, visualization styles, and all downstream effects are completely unchanged.

---

## Directory Layout

```
wasm/
├── brain_tensor_engine.h      C ABI — the only thing JavaScript sees
├── brain_tensor_engine.cpp    C ABI implementation (handles, copies, introspection)
├── brain_tensor_params.h      GENERATED from COMPUTE_UNIFORM_LAYOUT (gen_wasm_params.mjs)
├── compile_flags.txt          clangd fallback for a fresh clone (host golden flags)
├── compile_commands.json      GENERATED, gitignored (gen_compile_commands.mjs)
├── src/                       the engine, split by docs/tensor-physics.md section
│   ├── engine.h               engine state, §4 samplers, internal entry points
│   ├── field_math.h           §1 constants, §2 helpers, §4.1, §8.1 hash (inline)
│   ├── region.h               §3 region rows / hypoxia / criticality / neuromodulation (inline)
│   ├── atlas.cpp              §3.1 region atlas upload (bte_set_region_atlas validation)
│   ├── stencil.cpp            §6.2 neighbourhood — explicit wasm SIMD + scalar fallback
│   ├── gather.cpp             §6.3/§6.4 fiber taps per row — explicit wasm SIMD + scalar fallback
│   ├── step.cpp               §6 the step: serial prologue, z-slabs, serial epilogue
│   ├── thread_pool.h/.cpp     fixed slab pool (std::thread), one barrier per step
│   ├── stimulus.cpp           §6.9 one-shot stimulus
│   └── affinity.cpp           §7 fiber affinities
└── tests/
    ├── golden_step_test.cpp   C++ vs the JS reference's fixtures (npm run test:golden)
    └── bench_step.cpp         per-step cost at 32³/48³/64³ (npm run bench:wasm)

scripts/
├── wasm_flags.sh              THE flags and source list — everything below reads it
├── build_wasm.sh              Emscripten build (build_wasm_colab.sh: same, Colab emsdk)
├── test_golden.sh             host golden test at 1–4 threads (+ GOLDEN_WASM=1: SIMD, scalar, pthreads wasm)
├── bench_wasm.sh              SIMD vs scalar vs pthreads wasm (+ BENCH_HOST=1) timing
└── gen_compile_commands.mjs   host or Emscripten compile graph for clangd

src/
├── wasm-engine.js             JS loader + bridge (WasmTensorEngine) — runs inside the worker
├── wasm-engine-worker.js      the module Worker: binds the host to the worker scope
├── wasm-engine-host.js        the worker's message handler + SharedArrayBuffer layout (pure, tested)
└── wasm-engine-proxy.js       main-thread WasmEngineProxy — what the renderer holds

deploy/nginx-isolation.conf    COOP/COEP for the production host (threads, shared handoff)
verification/
├── verify_wasm_worker.mjs     no main-thread long tasks from the step (npm run verify:wasm-worker)
└── verify_isolation.mjs       is a deployed page cross-origin isolated (npm run verify:isolation)

public/wasm/                        Build output (generated — do not edit)
├── brain_tensor_engine.mjs         Emscripten glue, an ES module (EXPORT_ES6)
├── brain_tensor_engine.wasm        Compiled binary
└── brain_tensor_engine.build.json  Build manifest {simd128, pthreads, debug}
```

`.h` files under `src/` are inline on purpose: `region_physics()`, `clampf()`
and the hash run per voxel, and the host golden build has no LTO to inline them
across translation units. The engine has no region *rules*: the per-voxel
region is a lookup into the atlas the caller uploads (`docs/tensor-physics.md`
§3.1), and the procedural lobes are generated in JavaScript only.

---

## Build

### Prerequisites

Install the [Emscripten SDK](https://emscripten.org/docs/getting_started/downloads.html):

```bash
git clone https://github.com/emscripten-core/emsdk.git
cd emsdk
./emsdk install latest
./emsdk activate latest
source ./emsdk_env.sh   # (or emsdk_env.bat on Windows)
```

`.jules/setup.sh` automates these steps for agent/sandbox environments that opt into the WASM tier.

`scripts/build_wasm.sh` locates `em++` in this order, so no hardcoded path is required:

1. `em++` already on `PATH` (SDK activated in the current shell).
2. `$EMSDK` env var pointing at an emsdk checkout (`$EMSDK/emsdk_env.sh`).
3. An `emsdk/` checkout in the repo root or `$HOME` (matches `.jules/setup.sh`'s clone location).

If none of these resolve, the script exits with an error explaining how to install Emscripten — it never silently no-ops.

### Compile

```bash
# Release build (-O3 -flto -msimd128) — WASM engine only
npm run build:wasm

# Debug build (-O0 -g, ASSERTIONS=2, SAFE_HEAP; still -msimd128, so it runs
# the same §6.2 kernel the release does)
npm run build:wasm:debug

# Full production build: Vite bundle + WASM engine
npm run build:full
```

Output is `public/wasm/brain_tensor_engine.{mjs,wasm,build.json}`, served as
static assets by Vite. The flags and the translation-unit list come from
`scripts/wasm_flags.sh` (`BTE_SRCS`); `em++` still links one `.mjs`/`.wasm`
pair however many TUs there are. Plain `npm run build` (used by CI) is web-only and skips this entirely; see the README's "Build tiers" section for the full breakdown.

### Vite Configuration

`vite.config.js` sets `assetsInlineLimit: 0` so the `.wasm` binary is never inlined and `assetsInclude: ['**/*.wasm']` so Vite treats it as a static asset.

---

## C++ API (`brain_tensor_engine.h`)

Parameters travel as a **struct**, not a positional argument list. Growing the
old `bte_update(...)` by one float per feature is what let the renderer send
parameters the engine never received.

```c
void*    bte_create(uint32_t voxelDim);
void     bte_destroy(void* engine);

// Parameters — BrainTensorParams is generated from COMPUTE_UNIFORM_LAYOUT.
uint32_t bte_params_byte_size(void);
uint32_t bte_params_layout_hash(void);   // BTE_PARAMS_LAYOUT_HASH
uint32_t bte_build_features(void);       // BTE_FEATURE_SIMD128 | BTE_FEATURE_PTHREADS
void     bte_set_params(void* engine, const BrainTensorParams* params);
BrainTensorParams* bte_get_params(void* engine);

// Field inputs
void     bte_set_fiber_affinities(void* engine, const float* data, uint32_t len);
void     bte_fill_reference_fiber_affinities(void* engine);
void     bte_set_ai_tensor(void* engine, const float* data, uint32_t len);
// §3.1 region atlas: labelCount = voxelDim³ labels, rows × 4 floats of
// (decay, diffusion, flowBias, zone). Returns 1, or 0 and keeps the previous
// atlas if any row is out of bounds or a label has no row. 0/0 clears it.
uint32_t bte_set_region_atlas(void* engine, const uint8_t* labels, uint32_t labelCount,
                              const float* table, uint32_t rows);

// Simulation
void     bte_update(void* engine);
void     bte_inject_stimulus(void* engine, float x, float y, float z,
                             float intensity, float radius, float erase,
                             float mitochondrialFn);

// Data transfer / introspection
void     bte_get_tensor_data(void* engine, float* outBuffer, uint32_t bufferLen);
void     bte_set_tensor_data(void* engine, const float* data, uint32_t len);
void     bte_reset(void* engine);
uint32_t bte_get_voxel_count(void* engine);
uint32_t bte_get_voxel_dim(void* engine);
uint32_t bte_get_frame(void* engine);
void     bte_set_frame(void* engine, uint32_t frame);
double   bte_benchmark(void* engine, uint32_t steps, float dt);

// Threads (Phase D) — 0 = auto; returns the count the engine will use
uint32_t bte_set_thread_count(void* engine, uint32_t threads);
uint32_t bte_get_thread_count(void* engine);
```

`bte_set_thread_count()` clamps to `[1, 4]` and returns 1 in a build without
threads (a default `em++` build); `0` means `min(hardwareConcurrency − 1, 4)`.
The output is bit-identical at every count (*Threads*, below), so the count is
a speed setting, never a physics one.

### `wasm/brain_tensor_params.h` is generated

`scripts/gen_wasm_params.mjs` emits it from `COMPUTE_UNIFORM_LAYOUT` — the same
declaration that generates the WGSL `TensorParams` struct and the JS offsets —
with explicit `_padN` filler reproducing the WGSL alignment. It is checked in,
and `npm test` fails if it is stale.

`bte_params_byte_size()` and `bte_params_layout_hash()` are the runtime guard:
`src/wasm-engine.js` compares them against `COMPUTE_UNIFORM_BYTE_SIZE` and
`COMPUTE_UNIFORM_LAYOUT_HASH` at init and refuses a `.wasm` built from an older
layout, instead of reading every field at a shifted offset. The size alone is
not enough: removing `cognitiveDissonance` shifted every later field by 4 bytes
and left the struct at 176, because `retentionBias`'s 16-byte alignment absorbed
the difference. A `.wasm` built before the fingerprint existed has no
`bte_params_layout_hash` export and is refused too — rebuild with
`npm run build:wasm`.

### Editor support

The engine has two compilers, so clangd can be given either graph. Both are
derived from `scripts/wasm_flags.sh`, never retyped:

| Graph | How | Flags | What the editor sees |
|---|---|---|---|
| Fresh clone | nothing — `wasm/compile_flags.txt` is checked in | `-std=c++17 -ffp-contract=off -Wall -Wextra -Wshadow -Wconversion` | host build; SIMD branch inactive |
| Host | `npm run gen:compile-commands` (no emsdk needed) | `BTE_HOST_FLAGS` — exactly `test_golden.sh`'s, `-O2 -ffp-contract=off` | host build; SIMD branch inactive |
| Emscripten | `npm run gen:compile-commands:wasm`, or any `build_wasm.sh` run | `em++ --cflags` (wasm32 target, sysroot) + `BTE_CLANG_FLAGS` + `-msimd128` | `__EMSCRIPTEN__`, `__wasm_simd128__`, `<wasm_simd128.h>` — the shipped code path |

The generated file is `wasm/compile_commands.json` (gitignored — absolute
paths). It lives in `wasm/` rather than the repo root because clangd uses the
*nearest* directory holding either a `compile_commands.json` or a
`compile_flags.txt`: a root-level database is shadowed by
`wasm/compile_flags.txt`, while one next to it takes precedence. The
Emscripten graph needs `em++` on `PATH` or `$EMSDK` set, and exits non-zero
otherwise; the host graph needs only `node` and `bash`.

---

## JavaScript API

The renderer holds a **`WasmEngineProxy`** (`src/wasm-engine-proxy.js`). It
has the API `WasmTensorEngine` always had, and runs the engine in a Worker —
see *Off the main thread* for what that changes. Four differences callers see:

| Method | `WasmTensorEngine` (in the worker) | `WasmEngineProxy` (main thread) |
|---|---|---|
| `update(time, params, stimulus)` | steps synchronously | snapshots params, requests a step, returns at once |
| `getTensorData()` | the field after the last step | the field of the newest step **finished since the last call**, else `null` |
| `benchmark(steps)` | returns the result | returns a `Promise` (runs on the worker) — `renderer.runWasmBenchmark()` is async on both backends |
| `setThreadCount(n)` | returns the effective count | returns a `Promise` of it; `threadCount` holds the current one |

The proxy also reports `handoff` (`'shared'` or `'transfer'`), `lastStepMs`
(worker-side ms of the last step) and `stepsCompleted`; the Activity tab's
*Simulation Backend* status shows the first two and the thread count.

### `WasmTensorEngine` (`src/wasm-engine.js`)

```js
const wasmEngine = new WasmTensorEngine(DEFAULT_VOXEL_DIM);

// Load and initialise (safe to call multiple times)
const ok = await wasmEngine.init();   // → true if WASM available

// Give the engine the same tract geometry the compute shader reads.
// Without it the field diffuses isotropically — a different simulation.
wasmEngine.setFiberAffinities(geometry.getFiberAffinityData());

// …and the same region atlas (docs/tensor-physics.md §3.1). Without it every
// voxel steps with the Default row. The renderer does this in enableWasmMode()
// and on every setRegionAtlas(); a .wasm without bte_set_region_atlas is refused.
wasmEngine.setRegionAtlas(regionAtlasPayload(renderer.getRegionAtlas()));

// Advance simulation. The stimulus block travels separately from the sliders;
// both are written into one TensorParams image laid out by the shared offsets.
wasmEngine.update(time, renderer.params, renderer.stimulus);

// Inject stimulus pulse — radius and eraser mode included
wasmEngine.injectStimulus(x, y, z, intensity, { radius, erase, mitochondrialFunction });

// Read tensor data. The view is taken fresh from the module's current heap:
// ALLOW_MEMORY_GROWTH detaches the old buffer on growth, and a view cached at
// init would read as an empty array for the rest of the session.
const data = wasmEngine.getTensorData();
renderer.setVoxelData(data);

// Benchmark
const result = wasmEngine.benchmark(100);
// → { steps: 100, elapsedMs: …, stepsPerSec: … }   (threads: wasmEngine.threadCount)

// Cleanup
wasmEngine.dispose();
```

The worker uses three lower-level methods the proxy needs: `setParamsImage(u8)`
copies a ready `TensorParams` image (built on the main thread by the exported
`writeTensorParams()`, the same bytes the WebGPU compute shader gets) into the
heap; `step()` advances one frame; `copyTensorInto(out)` copies the field into a
caller's array (a slot of the shared double buffer, or the transfer buffer).

---

## Integration with BrainRenderer

`brain-renderer.js` exposes:

```js
await renderer.enableWasmMode();         // start the worker, load WASM, activate hybrid mode
renderer.disableWasmMode();              // revert to WebGPU compute (terminates the worker)
await renderer.runWasmBenchmark(steps);  // benchmark on the worker, log to console
```

### Render Loop Logic

```
if (tensorPlaybackMode)          → skip simulation (TensorPlayer drives buffer)
else if (wasmMode && available)  → wasmEngine.update(…)            (request the next step)
                                   data = wasmEngine.getTensorData()
                                   if (data) writeBuffer(tensorBuffer, data)   (newest finished step)
else                             → WebGPU compute dispatch
```

A frame with no finished step uploads nothing: the GPU keeps the last field,
which is exactly what the field was.

The WASM stimulus path is wired into `injectStimulus()`: when `wasmMode` is active the same call that updates the compute-shader uniforms also calls `wasmEngine.injectStimulus()`.

---

## Off the main thread: the engine worker (Phase D)

Before Phase D, `bte_update()` ran on the main thread, so every frame at 48³
or 64³ carried a 25–98 ms long task, and the render loop, input and the
routine player waited for it (measured in Chromium at 64³: 45 ms of engine
time per frame, 15 long tasks in 6 s, the worst 84 ms). Now:

```
main thread                                  engine worker (src/wasm-engine-worker.js)
───────────                                  ─────────────
WasmEngineProxy.update(t, params, stim)
  writeTensorParams → params image    ──step──▶  setParamsImage, step(),
  (returns at once)                              copyTensorInto(back slot)
WasmEngineProxy.getTensorData()      ◀─stepped─  publish (shared) / transfer back
  → newest finished field, or null
```

The params image is the `TensorParams` struct's bytes
(`COMPUTE_UNIFORM_BYTE_SIZE`), copied into each request. The worker is created as
`new Worker(new URL('./wasm-engine-worker.js', import.meta.url), { type: 'module' })`
— the literal form Vite bundles as a worker chunk (`vite.config.js` sets
`worker.format: 'es'`) — and loads the engine exactly as the main thread used
to (`WasmTensorEngine.init()`, the build manifest check, the layout hash).

### Latency: one frame behind

**The field the renderer draws lags the parameters by at least one frame.**
Frame *N*'s `requestSteps()` sends the steps frame *N* is worth
(`docs/tensor-physics.md` §12), one parameter image each, as one batch; they run
while frame *N* renders an earlier field; frame *N + 1* (or later) uploads the
result of the last one. Specifically:

- **At most one batch is in flight, and one waiting.** Steps requested while a
  batch runs leave together when it finishes; none is merged or skipped.
  `stepCapacity` tells the simulation clock how many it may ask for: what fits
  32 ms of stepping, less what waits. An engine slower than real time therefore
  makes the clock drop simulated time instead of growing a queue: a 50 ms step
  means ~20 field steps a second and every frame still renders. The field is at
  most two batches behind.
- **Inputs keep their order.** `injectStimulus()`, `setFiberAffinities()`,
  `setAiTensor()` and `reset()` are messages on the same channel as step
  requests (the renderer's own stimuli travel in the parameter images, §12.3), so an input sent before frame *N*'s `requestSteps()` is in frame
  *N*'s steps, and shows up one frame later than it did when the step was
  synchronous.
- **`setTensorData()` and `reset()` discard the steps in flight and waiting** (an
  epoch counter): their result was computed from the field being replaced and is never
  uploaded. The renderer's resolution change (`setVoxelDim()`) creates a new
  proxy and disposes the old one.
- **Time** is each step's `time` as sent with the request, not the time the
  worker gets to it, so §6 sees the same clock the shader would.

None of this changes what one step computes: the worker runs the same
`bte_update()` on the same parameter bytes; `npm run test:golden` is
unaffected.

### Handoff: shared vs transfer

The proxy picks by `chooseTensorHandoff(crossOriginIsolated, typeof SharedArrayBuffer)`:

| | `'shared'` (cross-origin isolated) | `'transfer'` (any page — production today) |
|---|---|---|
| Buffers | one `SharedArrayBuffer`: a 16-byte `Int32` header `[FRONT, SEQ, EPOCH]` + two field slots | two `ArrayBuffer`s |
| Worker → main | writes the slot that is not `FRONT`, then `Atomics.store`s `EPOCH`, `FRONT`, `SEQ` (in that order) | posts the filled buffer back as a transferable |
| `getTensorData()` | `Atomics.load(SEQ)`; if newer than the last read and the epoch matches, a view of slot `FRONT` — no copy, no message | the buffer that arrived, if any; the other one goes out with the next request |
| Copies per step | one (`copyTensorInto` into the slot) | one (`copyTensorInto` into the buffer); the transfer moves it |

Either way **the array `getTensorData()` returns is valid until the next
`requestSteps()`/`getTensorData()` call** — use it synchronously
(`queue.writeBuffer` and `TypedArray.set` copy at call time), never keep it.
The render loop copies it into its own `_lastHumanTensor` (private to the
renderer; `docs/field-telemetry.md`) and uploads that, never the view. Why a shared read never races the worker's write is spelled out at
the top of `src/wasm-engine-proxy.js`; `tests/test_wasm_engine_worker.js`
runs both handoffs through an in-process worker (one frame behind, coalescing,
epoch discard, input order, zero-copy detach, alternating slots).

### Failure

If the worker cannot be created (no `Worker`), its script fails to load (e.g.
a host serving the worker chunk without COEP to an isolated page — see
`deploy/nginx-isolation.conf`), or the engine does not load inside it within
30 s, `init()` resolves `false` with `unavailableReason` set, the worker is
terminated, and the renderer stays on WebGPU compute — the same fallback as a
missing build.

### Checking it

```bash
npm run verify:wasm-worker   # dev server (isolated); needs a WASM build
VERIFY_URL=http://127.0.0.1:4173/brain-viz/ npm run verify:wasm-worker   # any server, e.g. non-isolated
```

`verification/verify_wasm_worker.mjs` loads `?renderer=webgpu` on SwiftShader
and, at 48³ and 64³, times every `requestSteps()`/`getTensorData()` call on the main
thread and counts long tasks, beside a WebGPU-compute baseline window. It fails
if any engine call blocks for ≥ 50 ms, if the field stops stepping, or if the
handoff does not match the page's isolation. Measured (4-vCPU VM, Chromium,
6 s windows): 0.3–0.8 ms of engine time per frame, the worst single call
6–9 ms, no long tasks from the engine — on the isolated dev server, on a non-isolated
static server (transfer handoff) and with the pthreads build. The same check
against the pre-worker code fails: 45 ms per frame at 64³.

---

## Simulation physics

The engine implements [`docs/tensor-physics.md`](./tensor-physics.md), which is
the specification, not a summary of the code. The sources under `wasm/src/`
are split by spec section, each step carries the section it implements, and
`src/physics/tensor-field.js` carries the same markers on the same steps.

Do not describe the physics here — it would become a third account of it, which
is how this page came to claim something untrue. The short version:

- §6.1–6.2 region physics (the §3.1 atlas row), hypoxia modulation, clamped 6-neighbourhood
- §6.3–6.4 fiber-coupled anisotropic diffusion and tract highway bias
- §6.5 criticality cascades
- §6.6–6.8 traveling phase wave, frontal flow bias, semi-Lagrangian fluid advection
- §6.9–6.10 stimulus (paint radius and eraser) and the hazard paths
- §6.11–6.13 ambient drive, SynaptiX mirror, decay and clamp

§8 lists the four places the CPU model deliberately differs from the shader, and
why each one has to.

### Verifying the engine

```bash
npm run test:golden                  # C++ engine (host build) vs the JS reference's fixtures
GOLDEN_WASM=1 npm run test:golden    # + the em++ -O3 -flto -msimd128 build, under node
npm run test:golden:sanitize         # the host build under ASan+UBSan, then TSan
npm run test:all                     # npm test + npm run test:golden
```

`wasm/tests/golden_step_test.cpp` needs only a host C++17 compiler — not
Emscripten — so the contract is checkable in ordinary CI. The host build can
only run the scalar path of `src/stencil.cpp`; that still pins the SIMD path
because the two are **bit-identical** by construction (same operations in the
same order per lane, correctly-rounded `f32x4` arithmetic, no FMA in baseline
simd128, and `wasm_f32x4_pmax` — not `wasm_f32x4_max` — matching `std::max`).
The golden test uploads each scenario's region atlas from
`tests/fixtures/region-atlas-<id>-<dim>.nwra` (the engine cannot generate one),
and checks `bte_set_region_atlas()` refuses invalid uploads.
`GOLDEN_WASM=1` checks it directly against the fixtures; when this was written
it measured `maxAbsDiff` 8.7e-05 / 5.1e-04 against the unchanged `GOLDEN_EPSILON`
of 2e-3 (host: 7.7e-05 / 5.0e-04 — the gap is Emscripten's libm, spec §8.3).
If a kernel change moves those numbers, that is a bug in the kernel, not a
reason to widen the epsilon.

---

## Performance

Measured with `BENCH_HOST=1 npm run bench:wasm` (`wasm/tests/bench_step.cpp`):
the golden scenario's parameters — fiber coupling, fluid advection, hazards and
a live stimulus all on, i.e. every expensive branch taken — median ms per
`bte_update()`, V8 in Node 24, on a **4-vCPU** x86-64 Linux VM (so 4 threads is
every core, sharing with the OS). Between runs the fibers columns moved by
±10–20% on this machine: a range spans several runs, a single number is one.
A browser tab will be somewhat slower.

| Build | threads | 32³ fibers | 48³ fibers | 64³ fibers | 64³ isotropic |
|---|---|---|---|---|---|
| Before Phase D, release (same VM) | 1 | — | 25 | 65 | — |
| Release flags minus `-msimd128` (scalar fallbacks) | 1 | 11 | 26 | 82 | 36 |
| **Release `-O3 -flto -msimd128`** | **1** | **6.6** | **22** | **50–56** | **29–39** |
| `WASM_PTHREADS=1` (release + `-pthread`) | 2 | 4.1 | 12 | 26–37 | 21 |
| `WASM_PTHREADS=1` | **4** | **2.6** | **8–12** | **14–21** | **11** |
| Host `-O2` (for scale) | 1 / 4 | 5.2 / 2.1 | 17 / 6.7 | 41–54 / 15–18 | 20 / 7.9 |

**64³ hybrid mode gets near a 16 ms step only with threads.** Single-threaded,
64³ is ~50 ms a step; with 4 threads it is 14–21 ms, inside Phase D's 30 ms
target. Off the main thread (the worker, above) a step that misses a frame
costs field updates, not rendered frames, so both are usable; threads decide
how many field steps a second the user sees at 64³ (~20 single-threaded, ~50
on 4 threads). 48³ is within a frame on 4 threads. What moved the numbers, in order:

1. **Hoisting per-axis transcendentals** (`step.cpp`, `AxisTables`): the six
   fluid `sin`/`cos` factors are each a function of one axis, the no-tract
   phase wave of `y`, and the §3.4 retention `exp2` of the zone. Computing them
   per step instead of per voxel was most of the pre-Phase D win — wasm's libm
   is software, ~20–50 ns a call. Each table entry is the exact expression the
   per-voxel code evaluated on the same inputs, so the output is bit-identical.
   Phase D added the voxel-centre world coordinate (`AxisTables::world`).
2. **The explicit SIMD stencil** (`stencil.cpp`): ~17% at 64³ isotropic.
3. **SIMD fiber gathers** (`gather.cpp`, Phase D): 65 → 50–56 ms at 64³
   single-threaded. Per row, each active tract slot's forward and backward
   §4.2 taps are computed four voxels at a time — the 4×4 fiber-direction
   transpose, the tap position, `u32x4.trunc_sat` to an index, the in-cube
   mask — then loaded lane by lane (wasm has no gather instruction) and zeroed
   outside the cube with `andnot`. §6.4's `upVal`/`downVal` are the *same* two
   reads as §6.3's backward/forward taps (same position, same rounding), so
   they are gathered once: five §4.2 reads per slot became two, plus one centre
   read per voxel. Bit-identical to the scalar path: every lane does the
   scalar's operations in the scalar's order, f32x4 arithmetic is correctly
   rounded, there is no FMA, `trunc_sat` equals `static_cast<uint32_t>` on
   `[0, dim]`, and an out-of-cube lane reads +0.0f exactly as `sample()` did.
4. **z-slab threads** (`step.cpp`, `thread_pool.cpp`, Phase D): ~2.5–3.5× on 4
   threads at 64³. Not 4×: four cores shared with the OS and the browser, the
   serial prologue/epilogue, and memory bandwidth at 64³.

(Phase D's plan called these "trilinear gathers"; they are
§4.2 *nearest-voxel* samples. §6.8's advection is the one trilinear read, and
it is still scalar.)

Where the remaining single-threaded 64³ time goes is still fiber taps plus
advection; the pre-Phase D ablation (release build, then ~85 ms total) was:

| Turned off | 64³ fibers | Saves |
|---|---|---|
| fiber gathers (`fiberCoupling = 0` disables §6.4; §6.3 still runs) | 70 | ~15 ms |
| fluid advection (§6.8 trilinear read) | 71 | ~15 ms |
| fluid + stimulus + all hazards | 58 | ~28 ms |
| isotropic, fluid + stimulus + hazards off | 17 | per-voxel floor (§6.1/6.5/6.11) |

Next levers, if 64³ single-threaded ever matters (non-isolated hosts): SIMD
over §6.8's trilinear address arithmetic, and fusing the per-slot branches.
Not relaxed SIMD (*Build flags*). **Clipmap Phase B must not assume a 64³
coarse WASM field fits a frame without threads.** Re-run `npm run bench:wasm`
before relying on any of these numbers.

The WebGPU compute shader does the same 64³ step in well under a millisecond on
a discrete GPU. WASM mode is for platforms without WebGPU compute, for
inspecting the physics with conventional tools, and for server-side stepping —
not for speed.

---

## Threads and cross-origin isolation

### The threaded step (Phase D)

`step()` is a serial prologue (per-step parameters, the axis tables), the z
range split into contiguous slabs, and a serial epilogue (swap the field
buffers, `frame += 1`). `step_slab(eng, f, z0, z1, scratch)` is the per-voxel
§6 body for `z0 ≤ z < z1`; the serial step is `step_slab(…, 0, dim, …)`. A slab
reads the previous field and writes only its own z range of the next one, and
every per-row scratch row (`StencilRow`, `FiberRow`) is per slab, so slabs
share nothing writable.

`wasm/src/thread_pool.cpp` is a fixed pool: `kMaxSlabThreads = 4` (the caller
plus up to three helpers), created on first use and never torn down; **one
barrier per step, no work stealing**, slab *i* always on the same thread. The
thread count is `bte_set_thread_count()` (default `BTE_THREADS`: `0` = auto,
`min(hardwareConcurrency − 1, 4)`, on a pthreads build; `1` elsewhere).

**The output is bit-identical at every thread count, by construction:** the
partition is a fixed function of `(dim, slabs)`, each voxel is computed by
exactly the same operations whichever slab owns it, and nothing is reduced
across voxels. `npm run test:golden` builds the host test at
`-DBTE_THREADS=1,2,3,4` (`GOLDEN_THREADS`) and requires the same FNV-1a hash of
the 32³ fixtures *and* of a 48³ SynaptiX + fibers + stimulus scenario at every
count; `GOLDEN_WASM=1` adds the SIMD, scalar and pthreads (1/2/4 threads) wasm
builds to the same comparison. It is also clean under ThreadSanitizer (`g++
-fsanitize=thread`, 2–4 threads).

**A future global statistic** (a field mean for a governor, a max for
normalisation) must not accumulate across slabs in completion order — that is
the one way threads could change the output. Compute per-slab partials into
`SlabScratch`, then reduce them in slab order in the epilogue.

`PTHREAD_POOL_SIZE=4` in `BTE_PTHREAD_FLAGS` pre-spawns the helpers' Web
Workers at startup: the slab barrier blocks with `Atomics.wait` and never
yields to the event loop, so a helper spawned on demand would never start.
`npm test` fails if the pool is smaller than `kMaxSlabThreads − 1`.

### Cross-origin isolation

`WASM_PTHREADS=1 npm run build:wasm` builds with `-pthread`. It is **off by
default** — the one Phase D item not flipped — because production is not yet
confirmed to be cross-origin isolated. A `-pthread` module needs
`SharedArrayBuffer`, which browsers only expose when the page is served with

```
Cross-Origin-Opener-Policy: same-origin
Cross-Origin-Embedder-Policy: require-corp
```

`vite.config.js` sends both for `npm run dev` and `npm run preview`.
`deploy.py` cannot: it uploads `dist/` files to the storage service's API, and
response headers are the serving host's configuration.
**`deploy/nginx-isolation.conf`** is that configuration for an nginx host (next
to `nginx-redirects.conf`): both headers on every response including errors,
`.mjs`/`.wasm` MIME types without replacing nginx's type map, and the include
goes in a `location ^~ /brain-viz/` — without `^~` a server-level regex
location such as a `\.js$` caching rule serves the worker chunk without COEP,
and Chrome refuses to start the worker (tested on nginx 1.24). Netlify /
Cloudflare Pages would read the same headers from a `public/_headers` file; the
current host is neither.

Then check the deployed page:

```bash
npm run verify:isolation -- https://test.1ink.us/brain-viz/
```

`verification/verify_isolation.mjs` asserts, in Chromium, that the document
sends both headers, `crossOriginIsolated === true`, every same-origin script
(worker chunk, Emscripten glue, ONNX Runtime's `.mjs`) carries COEP, nothing
was blocked by COEP/CORP, and — on WebGPU with a WASM build deployed — the
engine starts with the shared handoff. **Flip the default (make
`WASM_PTHREADS=1` the `build:wasm` behaviour in `scripts/wasm_flags.sh`) only
after it passes against production.** At the time of writing it could not
reach `test.1ink.us` / `go.1ink.us` from the sandbox it was written in; it
passes against the config above on a local nginx and fails, as it should, on a
plain static server.

**Cross-origin asset audit** (what `require-corp` would block): Google Fonts
(`fonts.googleapis.com` CSS, `fonts.gstatic.com` files) send CORS and
`Cross-Origin-Resource-Policy: cross-origin` — fine. The ONNX model and ONNX
Runtime's wasm are same-origin (`BASE_URL`). The one CDN asset, a
`cdn.freesound.org` mp3 in `src/mini-routines/part2.js`, is `fetch()`ed and
sends `Access-Control-Allow-Origin: *` — allowed — but currently 404s,
independently of isolation. No `window.open` relies on an opener.

What happens if a pthreads build reaches a non-isolated page: the build writes
`brain_tensor_engine.build.json` next to the glue, and `WasmTensorEngine.init()`
(in the worker) reads it **before** importing the module (a pthreads module
cannot be instantiated to ask). If `pthreads` is true and `crossOriginIsolated`
is false, init resolves `false` with `unavailableReason` naming the missing
headers, the Activity tab's *Simulation Backend* status shows that reason, and
the renderer stays on WebGPU compute. A default build has `"pthreads": false`
and loads on any host — in the worker, with the transfer handoff — and a build
from before the manifest existed is treated the same way.

---

## Fallback Behaviour

If the WASM build has not been run, the engine worker cannot start, the browser fails to load the module, the `.wasm` was built from a stale params layout, or a pthreads build meets a page that is not cross-origin isolated, `WasmEngineProxy.init()` catches the error, logs a warning, records it in `unavailableReason` (shown in the Activity tab), and returns `false`. The renderer silently falls back to the WebGPU compute shader. **The visualisation is never broken by a missing WASM build.**

---

## Phase 2+ Roadmap

- **Phase 2**: Multi-compartment neuron models; region-specific fibre dynamics; connectome graph simulation.
- **Phase 3**: Real EEG/BCI tensor input pipelines; ONNX model hooks inside the C++ engine.
- **Phase 4**: WebAssembly SIMD (`-msimd128`, the §6.2 stencil and the
  §6.3/§6.4 fiber gathers) and worker-hosted, z-slab-threaded stepping are
  done (Phase D). Open: making the pthreads build the default once
  `npm run verify:isolation` passes on production; SIMD for §6.8 advection;
  GPU ↔ WASM zero-copy interop via `GPUBuffer.mapAsync`.

### Build flags

`scripts/wasm_flags.sh` is the single definition, sourced by
`build_wasm.sh`, `build_wasm_colab.sh`, `test_golden.sh`, `bench_wasm.sh` and
(through bash) `gen_compile_commands.mjs`. Release builds use `-O3 -flto
-msimd128`, and every graph, host and wasm alike, has `-ffp-contract=off`; `FILESYSTEM=0` and `MALLOC=emmalloc` trim the glue; `EXPORT_ES6=1`
makes the glue a real ES module (`brain_tensor_engine.mjs`) that
`src/wasm-engine.js` imports from a URL built off `import.meta.env.BASE_URL`, so
it resolves under `base: '/brain-viz/'` instead of 404ing at the host root.

Every graph warns on `-Wall -Wextra -Wshadow -Wconversion`; `BTE_WERROR=1`
(set in CI) turns a warning into an error. Clang's `-Wconversion` includes
`-Wsign-conversion` and GCC's C++ one does not, so CI compiles with both.
`BTE_SANITIZE=address,undefined` or `thread` instruments the host build and
nothing else. A sanitizer report aborts the test; the hashes are the same as
the plain build's.

Two flags are deliberately **off**:

- `-mrelaxed-simd` would permit fused multiply-add (`relaxed_madd`), changing
  rounding and breaking `src/stencil.cpp`'s bit-identity with its scalar
  fallback, and with it the golden fixture's epsilon. `npm test` fails if it
  is switched on.
- `-pthread` (`WASM_PTHREADS=1`, which also sets `PTHREAD_POOL_SIZE=4`) —
  off until production is verified isolated; see *Threads and cross-origin
  isolation*. The host golden and bench builds always link `-pthread`
  (`BTE_HOST_FLAGS`), since the slab pool is plain `std::thread` there.

If the production host does not map `.mjs` to a JavaScript MIME type, the module
import will be rejected by the browser; `src/wasm-engine.js` falls back to
`brain_tensor_engine.js` from an older build, but the real fix is the server
mapping. Stock nginx 1.24's `mime.types` has `.wasm` but not `.mjs`;
`deploy/nginx-isolation.conf` sets both without a `types {}` block, which
would replace the whole map for the location.
