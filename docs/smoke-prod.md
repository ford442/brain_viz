# Production smoke test (`npm run smoke:prod`)

`scripts/smoke-prod.mjs` drives the **built** app (`dist/`, not the dev server) in
a real Chromium and fails on anything a user would notice. It runs against any URL.

```bash
npm run build
npm run smoke:prod                                          # serves dist/ under /brain-viz/ with COOP/COEP itself
npm run smoke:prod -- http://localhost:4173/brain-viz/      # an already-running `vite preview`
npm run smoke:prod -- https://test.1ink.us/brain-viz/       # staging
npm run smoke:prod -- <url> --legs static,webgl --out smoke-out
npm run smoke:prod -- <url> --expect-sha "$(git rev-parse HEAD)"
npm run smoke:prod -- --cpu-throttle 4                     # as on a machine 4× slower
```

Options: `--legs static,webgl,webgpu,unsupported,stalled` (default all), `--out <dir>`
(default `smoke-out/`, git-ignored), `--expect-sha <sha>` (fail unless `version.json`
matches; defaults to `HEAD` when it serves `dist/` itself), `--require-webgpu`
(no adapter fails instead of skipping the WebGPU leg), `--cpu-throttle <factor>`
(Chromium's CPU throttling on every page). Exit 0 = pass, 1 = failure.

## Nothing depends on how fast the machine draws

Software rendering draws a handful of frames a second, and how many varies from run
to run. So a step never waits for a length of time: it waits for a condition
(`framesRendered`, `elapsedTime`, a field value), and where the number of frames
matters it takes the app off wall time with `window.__routineDebug.frames`
(`src/frame-stepper.js`):

```js
const { frames } = window.__routineDebug;
frames.hold();                 // no more animation frames or routine ticks
await frames.step(10);         // exactly 10 frames, one field step each, 0.016 s of routine time each
await frames.step(1, 0.05);    // one frame, the routine advanced by 0.05 s
frames.release();              // back to the animation-frame loop and the wall clock
```

Assert on the field as well as on pixels: `renderer.getVoxelDataSnapshot()` says what
was stimulated and where, whatever the camera makes of it.

## What fails the run

Any of these, on any leg, during any step:

- a console `error`, an uncaught `pageerror`, a `requestfailed`, or an HTTP 4xx/5xx
  response (console **warnings** are recorded but never fail);
- ONNX Runtime, the model or another on-demand file requested on first load
  (`scripts/lib/on-demand.mjs`), or a feature chunk that did not load;
- `crossOriginIsolated !== true`, or the `#error` card showing on a supported browser;
- a **blank canvas** (`scripts/lib/pixels.mjs`: fewer than 2 % of pixels differ from the
  frame's modal colour, measured with every overlay hidden) or a renderer whose
  `framesRendered` stops advancing.

The only exceptions are in `scripts/smoke-prod.allowlist.json`: checked in, kept short,
one `reason` each. Do not add an entry to make a failure go away — fix the failure.

## Legs

| Leg | What it checks |
|---|---|
| `static` | `index.html` is UTF-8 (a BOM is allowed, UTF-16 is not) with COOP/COEP headers; the entry script is served as JavaScript (not an SPA fallback); `version.json` parses (prints the SHA); the entry chunk name is written to the report so a deploy can be compared with the local `dist/index.html`. |
| `webgl` | `?renderer=webgl`: the page loads isolated and drawing, then every core flow below. |
| `webgpu` | The primary renderer on SwiftShader, same flows. **SKIP** only when no adapter exists (the app falls back to WebGL2 by design). When an adapter comes up and the canvas is blank or frames stop, it **fails** — it never skips. |
| `stalled` | An init script starves `requestAnimationFrame` after start-up: the renderer stays "running" and reports no error, exactly the blank-canvas failure mode. The render watchdog (`src/render-watchdog.js`) must replace the page with the `Renderer Not Responding` card and a way forward. |
| `unsupported` | An init script deletes `navigator.gpu` and makes `getContext('webgl*')` return `null`: the designed `#error` card must appear, full screen, with a message that names what is missing. |

### Core flows (webgl and webgpu legs)

Each runs on a freshly loaded page, asserts no console/network errors and a drawn canvas:

1. **Styles** — keys `1`–`5`, then the five style tabs (each tab switch must read back
   in `params.style` and visibly change the frame).
2. **Stimulus** — with the loop held, every Stimulus-tab button (two hazards, five
   regions, random pulse, Calm, Reset) must leave its mark on the field (a region
   button at that region; Calm and Reset leave it quiet), and a frontal pulse must
   light the frontal region and change the frame.
3. **Tabs** — all 15 control-panel tabs open.
4. **Field resolution** — 32³ → 48³ → 32³ (skipped with a note when the adapter does not
   offer 48³).
5. **Routines** — every bundled `public/routines/*.json` is served and parses; `deep_thought`
   is loaded from the Exchange tab and stepped to exactly 2.2 s (its occipital stimulus
   is in the field), pauses (60 more steps would have moved it), resumes from where it
   stopped, and then keeps advancing on its own loop; then the first `.nwroutine`
   gallery entry is played.
6. **Anatomy** — the shipped cortex loads through the importer's worker, under the
   production Content-Security-Policy, and the procedural brain comes back.
7. **SynaptiX** — style 4, generate a code-native pattern and run the showcase; phantom
   frames must exist and the partner-energy meter must leave 0 %.

## Artifacts

`smoke-report.json` — per leg: every step with its result, every console message
(errors and warnings), page error, failed request and HTTP error, and the full network
list; plus the build's `version.json` and entry chunk. `screenshots/<leg>/NN-<step>.png`
— the page as a user sees it after each flow, and `FAIL-…` / `blank-…` captures on a
failure. CI uploads `smoke-out/` as the `smoke-gating` artifact (`webgpu-smoke` for
the WebGPU leg).

## Stimulus and frames

The renderers hold one stimulus at a time and apply it in the next field step, so a
second injection before that step replaces the first
([issue 454](https://github.com/ford442/brain_viz/issues/454)). A check that clicks two
stimulus buttons must draw a frame between them.

## CI

`.github/workflows/ci.yml`: the `smoke` job is **gating**
(`--legs static,webgl,unsupported,stalled`), on the `dist/` the `build` job uploads;
the `webgpu-smoke` job runs `--legs webgpu`, **reported, not gating**
(`continue-on-error`), while headless SwiftShader WebGPU is not proven reliable on
the runner.

## Findings this test exists to keep fixed

- **Root-absolute asset URLs** (`'/routines/x.json'`) 404 under `/brain-viz/`. Four call
  sites did (Exchange library, transport play, SynaptiX showcase, the `.nwroutine`
  gallery). Use `assetUrl()` (`src/asset-url.js`).
- **`/favicon.ico` 404** on every page load — the icon is now an inline `data:` link.
- **Silent blank canvas.** `handleDeviceLost()` ignored any `'destroyed'` loss that
  arrived while the loop was not running, so a browser-initiated device teardown left a
  blank canvas and no card. It now ignores only devices `dispose()` retired itself. A
  render-health watchdog (`src/render-watchdog.js`) additionally shows the card, with a
  one-click switch to WebGL2, when `framesRendered` stops advancing while the loop is
  meant to be running and the tab is visible.

### The `GL Driver Message … GPU stall due to ReadPixels` warning

Chromium's own, not the app's. The app makes no `readPixels`, `getBufferSubData`,
`finish` or `toDataURL` call in its render path (checked by wrapping the WebGL2
prototype), and a bare WebGL2 page that only calls `clear()` each frame prints the same
four warnings in this headless SwiftShader Chromium. It is the software compositor
reading the canvas back to present it, so there is nothing to remove. It is a
`console.warning` (recorded in `smoke-report.json`), never an error.

### Keys 1–5

The smoke test presses `5` down to `1` on a fresh page and requires each to leave
`params.style` at its labelled mode, to start no routine, and to draw.

### Content-Security-Policy

`scripts/csp.mjs` is the policy. `vite preview` sends it, and
`deploy/apache.htaccess` and `deploy/nginx-isolation.conf` repeat it
(`tests/test_csp.js` fails when they differ). The smoke test requires the header,
with no `'unsafe-inline'` or `'unsafe-eval'` for scripts, and turns every
`securitypolicyviolation` into a failed step. **A host that does not send the
header yet fails the `static` leg.**

| Directive | Why it is not just `'self'` |
|---|---|
| `script-src` | `'wasm-unsafe-eval'` for ONNX Runtime and the C++ engine; the hash of the inline boot script |
| `worker-src` | `blob:` for thread workers |
| `style-src`, `font-src` | Google Fonts; `style-src-attr 'unsafe-inline'` for the templates' `style=""` |
| `connect-src` | `ws://127.0.0.1:*` and `ws://localhost:*` (BCI and live-input bridges), `wss:` (bridges elsewhere), `https:` (routine `sound` events may name any URL) |

The dev server sends no policy: Vite's hot reload injects `<style>` elements.

On WebGPU, SynaptiX with no partner/phantom data draws a silhouette at under 3/255 per
channel — to a user, a black screen until a pattern is generated. The style-tab step
tolerates that one dark frame (as a warning in the report); the SynaptiX flow then
asserts the canvas is drawn once phantoms are running.

## UI audit (`npm run ui:audit`)

`scripts/ui-audit.mjs` is the smoke test's layout sibling: same browser launcher, same
`dist/` server (`scripts/lib/serve-dist.mjs`), any URL.

```bash
npm run build && npm run ui:audit                               # serves dist/ itself
npm run ui:audit -- https://test.1ink.us/brain-viz/ --out ui-audit-out
npm run ui:audit -- --renderers webgl --sizes 1280x800 --no-states
```

**Matrix.** For each renderer (`webgpu`, `webgl`) × viewport (1920×1080, 1280×800,
768×1024, 390×844) × style (switched with the mode pills), in the default state, it saves `matrix/<renderer>-<size>-<style>.png`
and fails on:

- two visible chrome elements overlapping (`#controls`, the shortcuts panel, the Director
  HUD, the help button, the loading card, toasts, the shader-compile pill);
- under 50 % of the viewport showing the canvas (a 48×48 `elementFromPoint` grid, so a
  translucent panel counts as covering it);
- a blank canvas (`scripts/lib/pixels.mjs`, chrome hidden; best of three captures);
- horizontal scroll.

`KNOWN_DIM` in the script downgrades exactly one blank-canvas case to a WARN, with its
reason: WebGPU SynaptiX is near-black until an AI pattern is generated (the committed
golden shows the same). Layout failures are never listed there.

**States** (`states/*.png`), each forced the way the smoke harness forces them:

| State | How it is forced | Passes when |
|---|---|---|
| loading | Live Source is turned on and the `.onnx` request is held open | the loading card shows the model row |
| touch (phone) | CDP touch events | one-finger drag rotates, pinch zooms, the bottom sheet opens and closes without horizontal scroll |
| keyboard | `Tab` / `Enter` only | the panel toggle, a mode pill and an accordion section all work |
| onnx-blocked | Live Source is turned on and the `.onnx` request is aborted | a "synthetic activations" toast (`data-reason="onnx-fallback"`) |
| no-webgpu | `navigator.gpu` deleted | WebGL2 starts and the header badge says "WebGL2 · debug renderer" |
| unsupported | no WebGPU, no WebGL2 | the designed `#error` card names what is missing |
| malformed-nwroutine | a truncated `.nwroutine` is imported | an error toast with a designed message (no parser text) |
| microphone-denied | `getUserMedia` rejects `NotAllowedError` | an error toast that says how to allow it |

### The responsive chrome it holds in place

| Width | Control panel | Help / shortcuts | Status stack (loading card, toasts, compile pill) |
|---|---|---|---|
| ≥ 1280 | 280 px column, left | `?` bottom-right; the panel opens above it, **closed by default** | bottom-centre of the canvas area |
| 768–1279 | 228 px column; the canvas starts at its edge so the brain centres in the free space | as desktop | as desktop |
| < 768 | bottom sheet, **collapsed to its header by default**; one scrollable tab row | `?` top-right; the panel drops below it | above the sheet header |

Every size has the header toggle (`#controls-toggle`) that hides the panel body. The
Director HUD is hidden until Director Mode is switched on (Cinematic tab, or
`?director=1`), and then sits top-right (top-left on phones). Tokens and breakpoints:
`src/ui/styles/tokens.css`; layout: `src/ui/styles/panels.css`; state:
`src/ui/panel-layout.js`; loading card: `src/ui/loading-status.js`; toasts and the designed
media/file error sentences: `src/ui/toast.js`.
