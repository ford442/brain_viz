# Field telemetry

What the simulated field is doing, region by region, for anything that wants to
show it, react to it or export it. One set of numbers, one definition of a
region, on both backends.

These are statistics of a **simulation**. They say what this app's neural field
holds; they are not measurements of a brain, and nothing here is diagnostic
([`SCIENTIFIC_ACCURACY_REPORT.md`](SCIENTIFIC_ACCURACY_REPORT.md)).

## API

```js
renderer.getFieldStats();                       // the newest sample, or null
const stop = renderer.subscribeFieldStats((stats) => { … }, { hz: 20 });
renderer.setRegionHighlight({ region: 'frontal' });   // or { label: 3 }, or null
```

All three are on the shared facade (`src/renderer-contract.js`). A sample:

| Field | What |
|---|---|
| `time` | The **simulated** time the sample describes, which on WebGPU is a frame or two back |
| `sequence` | Rises by one per sample |
| `dim`, `atlasId` | The grid and the region atlas it was taken over |
| `labels[]` | One entry per row of the atlas (up to 256) |
| `regions` | The five lobes: `frontal`, `occipital`, `parietal`, `temporal`, `deep` — each the sum of the labels in that zone |
| `field` | The whole volume |

Each entry has `name`, `zone`, `count` (voxels) and, for the `human` and the `ai`
field, `mean`, `variance`, `peak`, `active` (fraction of voxels above 0.1) and
`centroid` (world space; `null` while the mean is below 1e-4). `cross` is the mean
of human × AI and `correlation` the spatial Pearson correlation of the two fields
within the region.

**Sampling is on demand.** With nobody asking there is no pass and no readback.
`getFieldStats()` never blocks and keeps 10 samples per simulated second coming for
as long as it is called; a subscriber gets the rate it names, up to 60. A paused
field is sampled again only when something changed it.

## How it is computed

- **WebGPU** (`src/shaders/field-stats-compute.js`, `src/brain-renderer/field-stats.js`):
  one compute pass after the frame's field steps, one workgroup per 16³ block. WGSL has no float
  atomics, so values are added in fixed point (units of 2⁻¹⁹) into 64-bit totals
  kept as two `u32`. It binds four storage buffers, the compatibility-mode limit.
- **Readback**: a ring of three mappable buffers. The render loop never awaits a
  map; when all three are in flight the sample is skipped. A resolution change, a new
  atlas or a lost device drops what is in flight.
- **CPU twin** (`src/telemetry/field-stats.js`): the same sums in JavaScript. WebGL2
  always uses it; WebGPU does when the CPU copy is the newest (tensor playback, WASM
  mode). It is also the reference the pass is tested against.

### Tolerance

`npm run verify:field-stats` takes a sample on WebGPU, reads the same field back, and
compares every number of every label, lobe and the whole field with the CPU twin, at
32³, 48³ and 64³ over the procedural and the shells atlas. **Largest allowed
difference: 2e-5**, absolute. The largest seen is 6.7e-6, in a centroid; the cause is
the fixed-point rounding.

### Cost

The Activity tab's GPU HUD shows the last pass (`getFrameTimings().statsMs`).
On a software adapter (SwiftShader, 4 CPU cores) the pass takes about 23% of
one coarse field step at the same resolution: 7.6 ms against 32.8 ms at 48³, 17.3 ms
against 75.1 ms at 64³. The target is below 0.3 ms at 64³ on a real GPU; **that has not been
measured**, since no GPU was available. It runs at the sampling rate, not every frame.

## Who reads it

| Reader | Uses |
|---|---|
| SynaptiX energies, resonance, coupling (`src/synaptix-coupling.js`) | `regions.*.human.mean`, `regions.*.ai.mean` |
| Training Mode's Flow / Resonance | SynaptiX's resonance |
| Sonification | `regions.*.human` mean and variance |
| Live Input Bus | `field.<region>.<stat>` ([`live-input-bus.md`](live-input-bus.md)) |
| Scope tab | everything |

The renderer's CPU copy of the field is private to `src/brain-renderer*`: on WebGPU it
is stale. `tests/test_field_stats.js` fails on a use elsewhere. For the voxels
themselves, `await renderer.getVoxelDataSnapshot()`.

## The Scope tab

`src/ui-scope-panel.js` draws the last ten simulated seconds of each region (human
and AI), or the trace's amplitude spectrum, and the region × region correlation of the
human traces. Rows are the five lobes or the atlas's labels (the 12 most active, when
there are more). Pointing at a row or a matrix cell lights that region up in the 3D view.
**Export CSV** writes every sample held, for every region, with its simulated time. The
frequencies are those of the simulation; they are not EEG bands.

## Routines

```json
{ "time": 2, "if": "live.field.frontal.mean > 0.05", "type": "gaba", "intensity": 1 }
```

`;` plays **Field Feedback**, a bundled routine that does this: it calms the frontal
lobe when its activity is up and stimulates it when it is low. Left alone, the frontal
mean of the default field rises and falls between 0 and about 0.14 every 3.3 s, so both
branches come up. Nothing has been sampled at `time: 0`; test a signal from about 0.2 s on.
