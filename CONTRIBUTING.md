# Contributing to Neuro-Weaver

This file is a map of "where to look" — the repo has grown a lot of documentation, and this points you at the one canonical doc for each topic.

## Where to look

| Topic | File |
|---|---|
| Getting started, quick start, visualization modes | [`README.md`](README.md) |
| Comprehensive project/architecture guide (for AI agents and humans) | [`AGENTS.md`](AGENTS.md) |
| Claude Code-specific guardrails | [`CLAUDE.md`](CLAUDE.md) |
| GitHub Copilot-specific guardrails | [`.github/copilot-instructions.md`](.github/copilot-instructions.md) |
| Grok-specific guardrails | [`docs/grok-agent-guide.md`](docs/grok-agent-guide.md) |
| Roadmap, phase history, open items, dream backlog | [`docs/ROADMAP.md`](docs/ROADMAP.md) |
| Live Muse/OpenBCI devices, bridge, recording, routine events | [`docs/bci-device.md`](docs/bci-device.md) |
| Immersive VR/AR setup, controls, routine integration | [`docs/webxr.md`](docs/webxr.md) |
| Module-by-module architecture | [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) |
| Complexity hotspots, dependency flows, gotchas | [`docs/DEVELOPER_CONTEXT.md`](docs/DEVELOPER_CONTEXT.md) |
| Load time, caching, frame-time budgets, soak test, failure handling | [`docs/performance.md`](docs/performance.md) |
| Scientific accuracy of physiological models | [`docs/SCIENTIFIC_ACCURACY_REPORT.md`](docs/SCIENTIFIC_ACCURACY_REPORT.md) |
| SynaptiX comparative mode | [`docs/synaptix.md`](docs/synaptix.md), [`docs/SYNAPTIX_SPEC.md`](docs/SYNAPTIX_SPEC.md) |
| Neuro-Script `.nwroutine` packages, gallery, fork lineage | [`docs/nwroutine.md`](docs/nwroutine.md) |
| WebGL2 fallback/debug renderer | [`docs/webgl-fallback.md`](docs/webgl-fallback.md) |
| C++/WASM hybrid simulation engine | [`docs/wasm-engine.md`](docs/wasm-engine.md) |
| Neural-field physics specification (normative) | [`docs/tensor-physics.md`](docs/tensor-physics.md) |
| Anatomy as data: region atlas, MNI world space, loading a parcellation, cortex or recording | [`docs/anatomy.md`](docs/anatomy.md) |
| Personality records: schema, weeks_on_fire / the_jokesters adapters, Persona tab | [`docs/personality.md`](docs/personality.md) |
| Double Mirror `.nwsession` capture/replay format and privacy boundary | [`docs/session-format.md`](docs/session-format.md) |
| Double Mirror implemented V1 and longer-term vision | [`docs/DOUBLE_MIRROR_VISION.md`](docs/DOUBLE_MIRROR_VISION.md) |
| Superseded/historical planning docs | [`docs/archive/`](docs/archive/) |

If two of the above ever disagree, `AGENTS.md` is the tie-breaker; the agent-specific guardrail files (`CLAUDE.md`, `.github/copilot-instructions.md`, `docs/grok-agent-guide.md`) are kept in sync with it, not the other way around.

## Quick commands

```bash
npm install
npm run dev                       # dev server, http://localhost:5173
npm run build                     # web-only production build
npm run smoke:prod                # production-build smoke test (needs npm run build)
npm run ui:audit                  # UI audit: layout matrix + loading/error states (needs npm run build)
python3 verification/verify_suite.py   # full visual verification suite (WebGL fallback)
python3 verification/verify_clipmap_webgpu.py   # optional WebGPU-only clipmap check
DEPLOY_TOKEN=... npm run deploy   # upload dist/ (root deploy.py; no credentials in the repo)
```

## Code style

Pure vanilla JavaScript (ES Modules, no TypeScript), no frameworks, `camelCase`/`PascalCase` naming, `// [Neuro-Weaver]` or `// [Phase N]` tags on subsystem-level comments. See `AGENTS.md` §6 for the full style guide.

## Tests and checks

Run these before opening a PR; CI (`.github/workflows/ci.yml`) runs all of them.

| Command | What it checks |
|---|---|
| `npm test` | Everything headless, side by side, each run to the end: `test:unit`, `check:facade`, `lint`, `typecheck`, `knip` |
| `npm run test:unit` | `node --test`, one file per topic, no browser: uniform-layout drift, WGSL reserved words, naga validation of every WGSL source, the neural-field contract against committed fixtures (`tests/test_tensor_physics.js`), the region atlas and its one-generator threshold guard (`tests/test_region_atlas.js`), every supported `voxelDim`, the Live Input Bus, clipmap policy/lattice math and the WASM loader |
| `npm run check:facade` | Both renderer backends implement every method in `src/renderer-contract.js` (a cross-file grep — tsc cannot see mixin methods) |
| `npm run lint` | ESLint (`eslint.config.js`): `eslint:recommended` + JSDoc tag validity, bare `32` grid sizes, and no `setTimeout` in `src/routine-handlers/` (use `player.after()`). No formatting rules. Part of `npm test` |
| `npm run knip` | No unused files, exports or dependencies, no unlisted imports (`knip.json`). Part of `npm test` |
| `npm run typecheck` | `tsc --noEmit` with `checkJs` on for all of `src/`, minus files still marked `// @ts-nocheck — checkJs backlog` (see `jsconfig.json`). JSDoc only — no `.ts` files. Part of `npm test` |
| `npm run test:golden` | The C++ engine against the same fixtures as the JS reference (needs a host C++ compiler) |
| `npm run test:golden:sanitize` | The same under ASan+UBSan, then TSan |
| `npm run test:wgsl` | The WGSL compute shader against the CPU reference on SwiftShader (reported in CI, not gating) |
| `npm run check:bundle` | After `npm run build`: entry chunk ≤ 400 kB, the first-visit budget, and every `.js`/`.css`/`.wasm`/`.onnx` in `dist/assets/` within 10% of `scripts/bundle-budget.json` (`--update` to accept) |
| `npm run verify:hardening` | After `npm run build`: breaks the app 15 ways in a browser (device loss, context loss, uncaught errors, bad files, offline, …); each must end in a recovery or a designed message |
| `npm run verify:webgpu-routine` | WebGPU on SwiftShader: a routine keeps playing and its clock advances (reported in CI, not gating) |
| `npm run verify:webgpu-styles` | WebGPU on SwiftShader: each style vs `verification/goldens/` with pixelmatch; `-- --update` rewrites goldens (reported in CI, not gating) |
| `npm run verify:gpu-context` | WebGPU on SwiftShader + WebGL2: `renderer.capabilities`, a reduced-limits adapter (64³ disabled and refused), lazy pipeline groups, a broken WGSL edit naming itself, HDR output, WebGL context loss → restore |
| `npm run verify:region-atlas` | WebGPU on SwiftShader + WebGL2: the region atlas in the running app — label texture contents read back, `setVoxelDim(48\|64)` resamples it and rebuilds the bind groups, the clipmap brick reads it (reported in CI, not gating) |
| `npm run verify:anatomy` | WebGPU on SwiftShader + WebGL2, through the Anatomy tab: a cortex in every style and after GPU loss, a parcellation at every resolution, the region table, a recording, refused files (reported in CI, not gating) |
| `python3 verification/verify_suite.py` | Playwright visual suite against the WebGL2 fallback |

Rendering changes still need a manual look in a WebGPU browser (`npm run dev`) — nothing above can tell you a frame looks right. See `AGENTS.md` §7.

Removing a `// @ts-nocheck — checkJs backlog` line and fixing what tsc then reports is a welcome small PR. Fix the real error (narrow, guard, add a JSDoc type); don't paper over it with `@type {any}`.
