# Anatomy as data — the region atlas

> **Status:** phase 1 of 5 done (the label-volume spec and the procedural
> atlas). Phases 2–5 are not started. The normative rules are in
> [`docs/tensor-physics.md`](tensor-physics.md) §3.1; this page is the
> overview, the data model and the plan.
>
> **Illustrative, not diagnostic.** Whatever atlas is loaded, the field is a
> stylised model. Atlas-driven visuals make the geography recognisable; they
> say nothing about a real brain. See
> [`SCIENTIFIC_ACCURACY_REPORT.md`](SCIENTIFIC_ACCURACY_REPORT.md) → *Scope*.

## Why

The engine's numerics are pinned three ways (WGSL, the JS reference and the C++
engine agree under test), but its anatomy was invented: four axis-aligned boxes,
`wz > 0.5` frontal, `wz < -0.5` occipital, `|wx| > 0.8` temporal, `wy > 0.6`
parietal, written out in three languages and evaluated per voxel per step. No
real parcellation could be shown without editing physics code in three places.

Phase 1 turns the boxes into **data the steppers read** and removes every copy
of the rules but one. Nothing about the default picture changed: the procedural
atlas reproduces the boxes exactly. The pre-atlas golden fixtures were not
regenerated, they reproduce bit for bit, and the C++ hashes are unchanged.

## Data model

A **region atlas** (`src/anatomy/region-atlas.js`, `RegionAtlas`):

| Field | Type | Meaning |
| --- | --- | --- |
| `id` | string | `'procedural'`, an atlas file's name, … |
| `dim` | number | The field resolution the labels are at (`SUPPORTED_VOXEL_DIMS`). |
| `labels` | `Uint8Array(dim³)` | One label per voxel, index `z·dim² + y·dim + x`. |
| `regions` | 1–256 rows | `{ name, zone, decay, diffusion, flowBias }`. Label `l` selects row `l`. |
| `generator` | `(dim) => RegionAtlas` or `null` | Rebuilds a rule-based atlas at another `dim`; `null` for a fixed label volume, which is mode-filtered instead. |

`zone` (0 none, 1 frontal, 2 occipital, 3 temporal, 4 parietal) is the §3.4
neuromodulation lobe the row belongs to. It is the only anatomical concept the
physics has: a parcellation's many frontal regions are many rows with zone 1,
each with its own physics, all moved together by the frontal retention slider.

Rows are bounded (`decay` ∈ [0.5, 1], `diffusion` ∈ [0, 0.25], `flowBias` ∈
[−1, 1], integer `zone` < 5) because the spec's stability arguments hold only
there; `createRegionAtlas()` and the C ABI refuse anything else, and every label
must have a row.

### Where it goes

| Path | Labels | Table |
| --- | --- | --- |
| JS reference / WebGL2 fallback | `stepTensorField(…, { regionAtlas })` | same object |
| WebGPU | `r8uint` 3D texture (`regionLabelTexture`), recreated by `setVoxelDim()` | uniform `array<vec4<f32>, 256>` (`regionTableBuffer`), 4 KiB |
| C++ / WASM | `bte_set_region_atlas(engine, labels, n, table, rows)` | `rows × 4` floats |

**Why a texture and a uniform on WebGPU,** not two more storage buffers as the
design sketch had it: the coarse compute pass already binds 4 storage buffers,
the most compatibility mode allows per stage, and compat's vertex stage cannot
read storage at all (`docs/webgl-fallback.md` → *Compatibility mode*). An
`r8uint` sampled texture and a uniform array fit every stage on every tier, and
the mesh and fiber vertex shaders read them too.

### Who reads which label

- **The coarse step** (all three implementations): the voxel's own label.
- **The fine brick** (§11): the label of the coarse voxel containing the fine
  voxel, `⌊g · dim / L⌋` in integers. The brick has no finer labels; a boundary
  inside it is as sharp as the coarse grid.
- **The render shaders** (`mesh.js`, `fiber.js` signal flow — not the field):
  the voxel a §4.2 sample at the segment midpoint reads. Before the atlas they
  tested the boxes at the exact midpoint, so a segment within one voxel of a
  boundary can now flow with the neighbouring region's speed. The WebGPU style
  screenshots moved by at most 0.001% of pixels.

## API

```js
import { createRegionAtlas } from './src/anatomy/region-atlas.js';

renderer.getRegionAtlas();            // the atlas in effect, at renderer.voxelDim
renderer.setRegionAtlas(createRegionAtlas({
    id: 'my-atlas', dim: 32, labels, regions: [ /* rows */ ],
}));                                  // validated, resampled to voxelDim, uploaded
renderer.setRegionAtlas(null);        // back to the procedural atlas
renderer.setVoxelDim(64);             // the atlas follows: regenerated or mode-filtered
```

Both are on the shared facade (`src/renderer-contract.js`) and implemented on
both backends through `src/anatomy/atlas-state.js`, so `null` and a resolution
mismatch mean the same thing on either. With WASM mode on, the WebGPU renderer
also sends the atlas to the engine, both when you enable WASM mode
(`enableWasmMode()`) and on every `setRegionAtlas()`.

## The procedural atlas

`src/anatomy/procedural-atlas.js`: `PROCEDURAL_REGIONS` (labels = zones) and
`proceduralRegionLabel(wx, wy, wz)`, the four tests in float32 at the voxel's
§4.1 position. It is the **only** place they are written;
`tests/test_region_atlas.js` scans `src/`, `wasm/` and `scripts/` for a copy and
fails if it finds one. Its generator is itself, so 48³ and 64³ are the rules
evaluated there.

Other lobe classifiers in the codebase are *not* this one and were left alone:
`computeLobeStats()` (`src/tensor-utils.js`, sonification), the SynaptiX
coupling regions (`src/synaptix-coupling.js`) and the BCI resampler use their
own cut-offs for statistics and projection, not for the field's physics.
Folding them into the atlas is a phase-2 question.

## Tests

| Check | What it proves |
| --- | --- |
| `npm test` → `test_tensor_physics.js` | The two pre-atlas fixtures reproduce bit for bit through the lookup; the new `atlas-v1` fixture does too. |
| `npm test` → `test_region_atlas.js` | Validation, packing, resampling (round trips, ties), the committed `.nwra` atlases match their generators, the no-atlas default, the WGSL bindings, and the one-generator guard. |
| `npm run test:golden` | The C++ engine matches all three fixtures, bit-identical at 1–4 threads; baseline/neuromod hashes unchanged. |
| `npm run test:wgsl` | The production compute shader matches the CPU reference over the procedural and the shells atlas. |
| `npm run verify:region-atlas` | In the app: the label texture read back after `setVoxelDim(48/64)` and `setRegionAtlas()`, every bind group rebuilt, the brick stepping with the atlas, and the same on WebGL2. |

## Phases

| Phase | What | Status |
| --- | --- | --- |
| 1 | Label-volume spec (§3.1), the procedural atlas, the lookup in all three steppers and the render shaders, `setRegionAtlas()` | **Done** |
| 2 | NIfTI atlas loader (a published parcellation resampled to `voxelDim`) and a region-table UI to edit rows | Not started |
| 3 | glTF cortex mesh replacing the procedural surface | Not started |
| 4 | Tractography import replacing the procedural fiber affinities (§7) | Not started |
| 5 | NIfTI time-series playback through the existing tensor-playback path | Not started |

Phase 2 already has its seam: a loader produces `{ id, dim, labels, regions }`
and calls `setRegionAtlas()`; `resampleRegionAtlas()` brings any supported
resolution to the field's.
