# Changelog

## 1.0.0 (not yet released; candidate `1.0.0-rc.1`)

The first tagged release of Neuro-Weaver. It replaces the December 2025 build that
<https://go.1ink.us/brain-viz/> has served since then.

### Highlights

- **Five visualization styles** (keys `1`–`5`): Organic cortex, Cyber wireframe, Connectome fibre tracts,
  thermal Heatmap and SynaptiX.
- **SynaptiX** compares a human tensor with an AI one, with built-in phantom activations, so it needs no
  external files. Live Source can drive it from SqueezeNet, downloaded only when first used.
- **Routines.** A timeline engine for stimuli, camera moves, audio, text and branching, with built-in
  routines, hotkey mini-routines, phenomenon presets and a timeline editor.
- **`.nwroutine` exchange.** Validated import and export, a built-in gallery and fork lineage. Imported
  files are sandboxed.
- **One neural field, specified** (`docs/tensor-physics.md`), at 32³, 48³ or 64³, with a data-driven region
  atlas. On a slow GPU the resolution steps down by itself and says so.
- **Simulated time is real time** at any refresh rate: a routine plays the same on a 60 Hz, a 144 Hz and a
  slow display (`docs/tensor-physics.md` §12), and stimuli injected together all act.
- **Sharp on high-density screens** (up to 2×), with a Render Quality setting that gives up pixels first when
  frames are slow.
- **Scope tab:** traces, spectrum and correlation of every region of the simulated field, with CSV export; pointing at a
  region lights it up. Routines can branch on the same numbers (`live.field.frontal.mean > 0.05`; press `;`).
- **One definition of a region.** SynaptiX, sonification and BCI projection read the region atlas, so some of their
  numbers differ from earlier builds (`docs/anatomy.md`). SynaptiX's human energy no longer reads 0 on WebGPU.
- **Real anatomy** (Anatomy tab, `docs/anatomy.md`): load a NIfTI parcellation, a glTF cortex or a 4D NIfTI recording,
  or the average brain that ships with the app (100 regions). A region table edits the physics of each region. Files
  are read in the browser and never leave it. Illustrative, not diagnostic.
- **Left is the subject's left.** The brain faces you, so its left is on the right of the screen. The left and right BCI
  electrodes, dopamine-pathway targets and audio-panned stimuli changed sides to agree with that.
- **Clipmap zoom** (WebGPU): a 64³ fine brick in a 256³ lattice, and a cortical patch when zoomed further.
- **Inputs and extras:** Muse and OpenBCI headsets, microphone, webcam, MIDI, heart rate, WebXR,
  neurofeedback training, sessions and personality records.
- **WASM engine:** in the source tree (C++, SIMD, worker), **not shipped** in this release build.
  `npm run build:full` includes it (needs emsdk).
- **Smaller first load:** the entry chunk is 375 kB; ONNX Runtime and the model are not requested until used.
- **Designed failures:** a lost GPU device or WebGL context, uncaught errors, bad files and refused
  permissions end in a recovery, a message or an error card (`docs/performance.md`).

### Browser requirements

- **Chrome or Edge 113+ with WebGPU** for the full renderer.
- A **WebGL2 fallback** (`?renderer=webgl`) for debugging, automation and browsers without WebGPU. It is a
  simplified renderer, not a full-fidelity alternative (`docs/webgl-fallback.md`).

### Coming from the 2025 build

- Same address. The old control panel (frequency, amplitude, spike threshold, smoothing and visual style
  sliders) is replaced by the tabbed Neuro-Weaver interface; there is no one-to-one mapping of its settings.
- There is no saved data to migrate: the old build stored nothing in the browser.
- A browser without WebGPU now falls back to WebGL2 or shows an explanation.

### Known limitations

- **Thin automated coverage.** `npm test` covers uniform-buffer layout, fiber geometry, naga validation of every WGSL source and the neural-field fixtures; `npm run test:golden` covers the C++ engine. Everything visual is manual, plus a Playwright-based `verification/` suite that runs against the WebGL2 fallback.
- **WGSL-vs-CPU is aggregate, not bit-exact, and not a CI gate.** `npm run test:wgsl` runs the production compute shader on SwiftShader and compares it with the CPU reference by lobe means and relative L2 (`docs/tensor-physics.md` §9.2), with the hash and advection divergences (§8) switched off. CI reports it without blocking on it.
- **WebGPU-primary, strict browser requirement for full fidelity.** The WebGL2 fallback trades visual/simulation fidelity for portability and automation.
- **Memory fixed at startup.** Window resize recreates depth texture but not geometry buffers.
- **Routine branching pauses.** `choice` and `wait` events pause the routine player.
- **Large repo.** Historical node_modules and large binaries (WASM, ONNX models) increase clone size. Use `git clone --depth 1` for faster clones.

Also in this release:

- 60 FPS is **not confirmed on hardware**; measured numbers are from software adapters only
  (`docs/performance.md`). Connectome is by far the slowest style.
- High-DPR rendering is not addressed yet ([#454](https://github.com/ford442/brain_viz/issues/454)).
- The cache policy in `docs/performance.md` needs `deploy/apache.htaccess` installed on the host by hand.
