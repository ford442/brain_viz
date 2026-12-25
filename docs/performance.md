# Performance, budgets and failure handling

What the app downloads and when, how fast it draws, what it does when it cannot
keep up, and what a person sees when something breaks. Each section names the
command that checks it.

## First visit

The entry chunk holds only what the first frame needs. Everything else is a
separate chunk:

| When | What | Where |
|---|---|---|
| At once | `index.html`, the entry chunk, the stylesheet, **one** renderer backend | `src/main.js`, `src/brain-renderer-factory.js` |
| As soon as the brain is on screen | The tabs' logic (BCI, Session, XR, Training, Live, Exchange, Persona), the gallery, sonification, the reactivity router | `FEATURES` in `src/main-features.js` |
| On first use | ONNX Runtime and SqueezeNet (AI dreaming: the Live Source switch or the hallucination demo), the timeline editor, the C++ engine and its worker | `src/onnx-runtime.js`, `src/ui-routine-transport.js`, `src/wasm-engine-proxy.js` |

The features load straight after the first frame, not on the first click, so the
app still works if the network goes away after load. A chunk that does not arrive
costs that one feature: a toast says so and opening its tab tries again.
`<html data-nw-features="ready">` (or `failed:<ids>`) and
`visualizerAPI.featuresReady` say when they are in; scripts that use a panel's
logic wait for that.

**Adding a feature that the first frame does not need:** add one entry to
`FEATURES`. Never import it from `src/main.js` or anything `main.js` imports
statically: one static import puts it, and all it imports, back in the entry chunk.

### Budgets (`npm run check:bundle`, gating in CI)

| | Before | Now | Hard limit |
|---|---|---|---|
| Entry chunk | 779 kB | 365 kB (97.5 kB gzipped) | 400 kB |
| First visit, gzipped, without the AI path | — | 234.5 kB in 18 files | 260 kB |
| First visit, ONNX Runtime + model | 25.0 MB + 5.0 MB | not requested | not requested |
| AI dreaming, on first use | 25.0 MB + 5.0 MB | 12.4 MB + 5.0 MB (3.7 MB + about 4.6 MB gzipped) | ±10 % |

Every `.js`, `.mjs`, `.css`, `.wasm` and `.onnx` in `dist/assets/` is held within
10 % of `scripts/bundle-budget.json` (`-- --update` accepts the current sizes). The
two hard limits are not moved by `--update`. `npm run smoke:prod` holds the running
app to the same list: its `first-load-network` step fails if anything in
`scripts/lib/on-demand.mjs` is requested before it is used.

ONNX Runtime is the CPU build (`ort-wasm-simd-threaded.wasm`). The JSEP build it
replaced is twice the size and only adds the WebGPU/WebNN providers, which the app
never asks for. The model is imported from `src/assets/models/`, so its URL carries
a content hash and can be cached for ever.

## Caching (`npm run verify:cache -- <url>`)

| Files | `Cache-Control` | Why |
|---|---|---|
| `assets/<name>-<hash>.*` | `public, max-age=31536000, immutable` | New content gets a new name |
| `index.html`, `version.json`, `routines/*`, `wasm/*` | `no-cache` | Same name across releases: stored, but revalidated (a 304 when unchanged) |

A stale `index.html` is the dangerous case: it names chunks that the next deploy
has removed. The snippets are [`deploy/nginx-cache.conf`](../deploy/nginx-cache.conf)
and [`deploy/apache.htaccess`](../deploy/apache.htaccess); both were run against real
servers (nginx 1.24, Apache 2.4.58) and pass the check, COOP/COEP included.
`test.1ink.us` answers as Apache. `deploy.py` uploads files only, so somebody with
access to the host has to install the snippet once.

Brotli is worth having there: ONNX Runtime's `.wasm` is 12.4 MB raw, 3.7 MB with
gzip, 2.6 MB with Brotli.

## Frame time (`npm run bench:frames`)

The target is 60 FPS (16.7 ms) in the default configuration: 32³, Organic, default
distance.

```bash
npm run build && WGSL_ORACLE_GPU=hardware npm run bench:frames     # the real GPU
npm run bench:frames -- --size 480x300                             # SwiftShader
```

**No GPU was available where this was written**, so the 60 FPS target is *not*
confirmed on hardware. The numbers below are Chromium 159's software adapters
(SwiftShader) on 4 cores of a 2.8 GHz Xeon at 480×300, good only for comparing rows
with each other. Run the first command on the reference machine and add its table
here. WebGPU Connectome has only 2–3 frames per cell and Heatmap with the brick 5–6;
the rest have 10 or more. The 32³ Connectome default cell is from a repeat run: the
first one started before that style's pipelines had compiled.

Milliseconds between drawn frames, p50 / p95. "Close" is zoom 2.4, where the fine
brick comes on; the brick has no work to do at the default distance.

| WebGPU | 32³ | 48³ | 64³ |
|---|---|---|---|
| Organic, default | 167 / 183 | 183 / 217 | 267 / 300 |
| Organic, close | 200 / 217 | 217 / 250 | 267 / 317 |
| Organic, close, clipmap on | 700 / 833 | 883 / 1067 | 833 / 883 |
| Cyber, default | 167 / 167 | 333 / 350 | 383 / 417 |
| Cyber, close | 183 / 200 | 350 / 433 | 400 / 417 |
| Cyber, close, clipmap on | 667 / 783 | 733 / 867 | 817 / 850 |
| Connectome, default | 2817 / 3516 | 3667 / 3667 | 3417 / 3583 |
| Connectome, close | 4033 / 4033 | 3567 / 3567 | 3383 / 3667 |
| Connectome, close, clipmap on | 3933 / 3933 | 3100 / 3117 | 3933 / 3933 |
| Heatmap, default | 433 / 483 | 617 / 667 | 717 / 733 |
| Heatmap, close | 467 / 667 | 883 / 1050 | 1017 / 1050 |
| Heatmap, close, clipmap on | 1717 / 1867 | 1567 / 1617 | 1733 / 1850 |
| SynaptiX, default | 350 / 400 | 383 / 400 | 450 / 483 |
| SynaptiX, close | 483 / 583 | 533 / 617 | 633 / 717 |
| SynaptiX, close, clipmap on | 583 / 600 | 600 / 633 | 567 / 633 |

| WebGL2 (field stepped on the CPU) | 32³ | 48³ | 64³ |
|---|---|---|---|
| Organic | 133 / 183 | 200 / 233 | 250 / 317 |
| Cyber | 117 / 183 | 183 / 233 | 183 / 267 |
| Connectome | 250 / 367 | 333 / 433 | 367 / 533 |
| Heatmap | 300 / 350 | 250 / 417 | 417 / 517 |
| SynaptiX | 367 / 450 | 400 / 483 | 500 / 617 |
| CPU field step alone, all styles | 11–17 | 29–50 | 69–105 |

What it shows: Connectome (725,000 fiber vertices) is the slowest WebGPU style by
far, 13 to 20 times Organic without the brick, at every resolution. The brick adds
380 to 670 ms to Organic and Cyber here, more than going from 32³ to 64³ does.
Differences of 20 % or less are noise.

### When it cannot keep up

Three things give way, cheapest to lose first. None of them writes
`cognitiveLoad`, which is a physics input.

1. **The fine brick** (`src/clipmap/frame-budget.js`): fewer steps, then off, within
   a fraction of a second. See [`field-resolution.md`](field-resolution.md) §7.
2. **The field resolution** (`src/resolution-governor.js`): 64³ → 48³ → 32³ when the
   mean frame time stays over 20.8 ms for eight seconds, unless the GPU is mostly
   idle. The live field is carried over and a toast says what happened. It never
   goes back up by itself, and never overrides the same choice twice: picking 64³
   again keeps it. Off: the checkbox under Activity → Field Resolution, or
   `?autoResolution=0` (every measuring or screenshot script uses that).
3. **The frame rate.** At most `MAX_FRAMES_IN_FLIGHT` (2) frames are queued on the
   GPU. WebGPU's queue has no limit of its own: a GPU that needed 500 ms per frame
   was handed 60 a second, so lag and queued memory grew for as long as the tab was
   open, while `requestAnimationFrame` timing still looked like a smooth 60 FPS.

So measure frames **drawn** (`renderer.framesRendered`), never animation-frame
callbacks.

## Memory (`npm run soak`)

A looping routine runs while styles, resolutions, stimuli and AI patterns keep
changing; once per cycle, in the same state, the heap (after garbage collection), the
DOM and the number of live GPU objects are sampled. The heap may grow by at most 8 MB
per hour and the counts must level off.

![Heap, GPU objects and DOM nodes over 30 minutes](assets/soak-30min.svg)

| 30 minutes, SwiftShader | WebGPU | WebGL2 |
|---|---|---|
| Style switches / resolution switches | 612 / 204 | 945 / 315 |
| Heap at the end, trend | 7.6 MB, +0.9 MB per hour | 6.2 MB, +0.1 MB per hour |
| Live GPU objects, start to end | 40 | 27 |
| Left after `destroy()` | 0 | 0 |

`renderer.destroy()` on both backends must bring the count of live GPU objects to
zero; the soak checks that too.

## When something goes wrong (`npm run verify:hardening`)

Nothing may end in a blank or silently frozen page. Every row is a case in
`scripts/verify_hardening.mjs`, run against the production build.

| What happens | What the person sees | Owner |
|---|---|---|
| The entry chunk does not load | Error card | inline script in `index.html` |
| Start-up throws | Error card | `src/main.js`, `src/error-boundary.js` |
| No WebGPU and no WebGL2 | Error card naming what is missing | `src/main.js` |
| An uncaught error while the view still draws | Toast; the view keeps running | `src/error-boundary.js` |
| An uncaught error and no frame for 4 s | Error card | `src/error-boundary.js` |
| A frame throws | One lost frame. After 30 in a row: error card with **Try Again** | `src/frame-guard.js` |
| WebGPU device lost | Reconnects, the routine resumes, toast. A third loss within a minute, or a failed reconnect: error card | `src/main-gpu-recovery.js` |
| WebGL context lost | Comes back by itself, toast. Not back after 5 s: error card (a later restore still recovers) | `src/main-gpu-recovery.js`, `src/brain-renderer-webgl/context.js` |
| A routine event handler throws | The routine stops, toast; the view keeps running | `src/routine-player.js` |
| Offline after load | Everything already loaded works; downloads end in a toast and work again once online | the caller of each download |
| A malformed `.npy`, `.bin`, `.csv`, `.nwroutine` or `.json` | Toast saying what is wrong with the file; nothing of it is loaded | `src/tensor-file.js`, `src/nwroutine-format.js` |
| Microphone or camera refused | Toast | `src/ui/toast.js` |
| The tab was hidden for ten minutes | Nothing: the clocks cap the gap | `src/routine-player.js` |
| A resize storm, or a canvas larger than the GPU allows | Nothing: the drawing buffer is scaled down to the limit | `src/canvas-size.js` |
| `?renderer=<garbage>` | Starts on the default backend, with a console warning | `src/brain-renderer-factory.js` |

A new failure gets a designed message through `showToast()` or `showErrorCard()`,
never a raw `error.message`, and a case in `verify_hardening.mjs`. A new
`requestAnimationFrame` loop runs its body through `FrameGuard`: a loop that
reschedules itself on its last line dies on the first throw.
