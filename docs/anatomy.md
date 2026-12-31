# Anatomy as data — atlases, surfaces and recordings

> **Status:** phases 1, 2, 3 and 5 of 5 are done: the region atlas, and loading a
> parcellation, a cortex and a recording. Phase 4 (tractography) is not started.
> The normative rules of the field are in
> [`docs/tensor-physics.md`](tensor-physics.md) §3.1; this page is the overview,
> the data model, the world space and the importer.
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

## World space

`src/anatomy/space.js` holds the one transform between MNI millimetres and engine
space. MNI (and NIfTI) coordinates are RAS+: +R towards the subject's right, +A
to the front, +S up. Engine space is what the camera sees at rotation (0, 0):
+x right on screen, +y up, +z towards the viewer.

```
x = −R / 60        y = (S − 8) / 60        z = (A + 18) / 60
```

- **The brain faces the viewer, so the subject's left is on the right of the
  screen: x > 0.** Code that needs a side uses `HEMISPHERE_X.left` / `.right`,
  the only place the sign is written.
- The linear part is a rotation, never a mirror (its determinant is +1/60³).
  These are also glTF's axes (+Y up, +Z forward), so a mesh exported in MNI space
  needs a scale and a shift only.
- 60 mm is one engine unit. The MNI cerebrum is 2.9 units long and lies inside
  the field's ±1.6 cube.
- Field voxel `z·dim² + y·dim + x` covers a cell of that cube (§4.1);
  `engineToVoxel()` is the lookup.

A mirrored brain looks as plausible as the right one. So the tests put a marker in
the left hemisphere of sform, qform and flipped-axis files and find it on the left
in the field, the mesh, the BCI projection and the orientation preview.
`npm run verify:anatomy` repeats it in the running app with a file stored right to
left.

**What moved when this was settled.** "Left" used to be x < 0 in some places,
which put it on the wrong side of a brain seen from the front. The left BCI
electrodes, `nacLeft` / `pfcLeft` of the dopamine pathway and the hemisphere that
panned audio stimulates are now at x > 0, and their right-hand twins at x < 0.
Routines that give coordinates are unaffected.

## Loading real anatomy

The **Anatomy** tab (`src/ui-anatomy-panel.js`) takes files by picker or drag and
drop, or loads the cortex that ships with the app. **Files are read in the browser
and never leave it.** The procedural brain is the default, and with it nothing of
this is downloaded.

| File | Becomes | How |
| --- | --- | --- |
| 3D `.nii`, `.nii.gz` | Region atlas | `parcellation.js` → `setRegionAtlas()` |
| 4D `.nii`, `.nii.gz` | Recording | `recording.js` → `TensorPlayer.loadRecording()` |
| `.glb` | Surface, and its regions if it has any | `cortex-glb.js` → `setCortexMesh()` |
| `.tsv`, `.csv`, `.txt`, `.lut`, `.json` | Names for the parcellation's numbers | `label-table.js` |
| `.json` from *Export JSON* | Rows of the region table | `loaded-atlas.js` |

Everything is expected in **MNI152 space**. There is no registration: a file in
scanner space is placed where its header says, with a warning when that is not
where a brain would be.

An import runs in a worker of its own (`import-worker.js`), which ends with the
import; a recording's worker lives as long as the recording. A failed or
cancelled import changes nothing.

### Files are untrusted

| Check | Where |
| --- | --- |
| At most 544 bytes are inflated before the header is checked: dimensions, data type, declared size, affine | `nifti.js` |
| The image is inflated as a stream and never past the size the header declared, so a gzip bomb ends there | `nifti.js` |
| 256 MB for a volume, 64 MB for one time point, 8 GB streamed for a recording (`NIFTI_LIMITS`) | `nifti.js` |
| An orientation that is missing, not numbers, or flat is refused: left and right could not be told apart | `nifti.js` |
| GLB chunk lengths, accessor sizes and node graphs are checked before anything is decoded; files that refer to other files are refused | `cortex-glb.js` |

When both transforms are set, the sform wins, as in nibabel and ITK. `scl_slope`
and `scl_inter` are applied.

### Loading a parcellation

- Label values become rows 1–255 of the table; row 0 is *Unlabelled*. With more
  regions than that, the smallest are joined to the nearest of the same lobe and
  side, and the tab says how many.
- Each of 32³, 48³ and 64³ is filtered from the file itself, so 64³ is not an
  enlarged 32³. The filter is a **mode filter**: labels are never interpolated. A
  cell takes the commonest region in it when at least a quarter of the cell is
  labelled, since a cortex is thinner than a cell.
- The zone (§3.4) comes from the region's name when it says one ("Left Occipital
  Pole", `7Networks_LH_Vis_3`), otherwise from which procedural lobe most of it
  lies in. Decay and diffusion start as that zone's.

### The region table

Decay, diffusion, flow and lobe of each region, live. Limits are `REGION_ROW_LIMITS`,
which the spec's stability arguments need. *Export JSON* writes
`neuro-weaver-region-table` version 1; importing it matches rows by name, then by
number if it is the same atlas. Only a flow below −0.1 has an effect (§6.7), and
the editor says so.

### Loading a cortex

`renderer.setCortexMesh(createCortexMesh({ id, positions, normals, indices, sulcalDepth }) | null)`,
on both backends. The mesh replaces the procedural surface in all five styles, and
device loss and context restore bring it back.

The folds overlap, so both backends draw a loaded cortex twice: depth alone, then
colour on the nearest layer only (`drawSurface()`, `drawMesh()`). Blended in file
order, the layers show through each other as jagged patches. The procedural surface
is drawn once, as before.

- Attributes: `POSITION`, optionally `NORMAL`, sulcal depth (`_SULCAL_DEPTH`,
  `_SULC`, `_CURVATURE`) and a region per vertex (`_REGION`, `_LABEL`, `_PARCEL`).
  `EXT_meshopt_compression` and `KHR_mesh_quantization` are decoded.
- A file from our build script says which axes it uses. For any other, the shape
  decides between glTF and RAS axes, which cannot reveal a mirrored file: check L
  and R in the preview, and pick the axes there if they are wrong.
- `capabilities.maxCortexTriangles` is 300,000 on WebGPU and 40,000 on WebGL2,
  which colours every vertex on the CPU. A larger mesh is simplified on import.
- Regions reach the field through a layer under the surface about as deep as the
  cortex (`labelVolumeFromSurface()`).
- **The cortical patch is off** while a cortex is loaded, because it is generated
  from the procedural surface's own function;
  `capabilities.corticalPatchReason` says so. The fine brick keeps running.
- Tracts and cells are still procedural. Those that lie inside the surface are
  drawn; the field keeps all of them.
- GIFTI (`.gii`) and FreeSurfer surfaces are not read. Convert them to `.glb`.

### Playing a recording

- One pass over the file finds the brain (a mask), each voxel's average and the
  2nd and 98th percentile inside the mask, which become 0 and 1 for every frame.
- *Level* shows the value itself. *Change* shows the rise above the voxel's own
  average, which is what is visible in raw BOLD. The file suggests one; the tab
  switches.
- Frames are read and resampled one at a time as the playhead needs them. At most
  eight are held on the page, and the field is blended between the two nearest.
- The playhead runs in real time and loops. While a routine plays, it **follows the
  routine's clock**: pausing the routine or seeking in it moves the recording too.
- A recording replaces the simulated field, like any tensor playback; the region
  table has no effect on it until it is stopped.

### The shipped cortex

`public/anatomy/mni152-cortex.glb` (0.5 MB): the ICBM 152 2009c average brain,
99,920 triangles, with 100 regions of the Schaefer 2018 parcellation. Its sources,
licences and rebuild command are in
[`public/anatomy/LICENSES.md`](../public/anatomy/LICENSES.md).
**No derived file is committed before its licence is settled there**;
`tests/test_anatomy_assets.js` fails on an unlisted file or another checksum.
fsaverage was considered and is not shipped.

`npm run build:anatomy` (`scripts/build_anatomy_assets.mjs`, options at its top)
makes such a file from probability volumes and a parcellation you supply. The same
inputs give the same bytes.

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

### One definition of a region

"Frontal" used to mean something different to the physics, to SynaptiX, to
sonification and to the BCI resampler. All of them read the atlas now, by zone, through
`src/telemetry/` ([`field-telemetry.md`](field-telemetry.md)), and the guard fails on
any other cut-off on a voxel position. **Some numbers changed**:

| What | Before | Now |
| --- | --- | --- |
| SynaptiX energies, coupling, resonance | cut-offs at ±0.3 and 0.4: share of the volume frontal 34%, occipital 34%, temporal 13%, parietal 11%, deep 8% | the atlas: frontal 31%, occipital 34%, temporal 16%, parietal 5%, deep 13% |
| Sonification lobe means and variances | nearest axis: temporal 36%, frontal 23%, occipital 21%, parietal 19%, deep 2% | the same atlas shares as SynaptiX |
| SynaptiX phantoms and the layer projector | placed by the ±0.3 / 0.4 cut-offs | phantoms fill the atlas's own voxels; projected layers follow each region's extent and centre |
| BCI projection | fixed electrode centres, on a grid spaced by `dim − 1` | same smooth falloff, around the atlas's centroid per hemisphere, on the field's own grid (§4.1). `deep` now covers the zone-0 rest, so its centre moved from y −0.1 to y −0.31 |
| "Working memory" pattern | frontal from z 0.3, parietal from y 0.25 | from the edge of each lobe in the atlas |

(Shares are of the procedural atlas at 32³.) A recording or a threshold tuned to the old
numbers needs checking.

## Tests

| Check | What it proves |
| --- | --- |
| `npm test` → `test_tensor_physics.js` | The two pre-atlas fixtures reproduce bit for bit through the lookup; the new `atlas-v1` fixture does too. |
| `npm test` → `test_region_atlas.js` | Validation, packing, resampling (round trips, ties), the committed `.nwra` atlases match their generators, the no-atlas default, the WGSL bindings, and the one-generator guard (which also refuses any other lobe cut-off on a voxel position). |
| `npm test` → `test_field_stats.js`, `npm run verify:field-stats` | Statistics, coupling, sonification and BCI projection over the atlas; the GPU pass against the CPU twin. |
| `npm run test:golden` | The C++ engine matches all three fixtures, bit-identical at 1–4 threads; baseline/neuromod hashes unchanged. |
| `npm run test:wgsl` | The production compute shader matches the CPU reference over the procedural and the shells atlas. |
| `npm test` → `test_anatomy_space.js` | The world transform, and the left–right marker through sform, qform and flipped-axis files into the field, the mesh and the BCI projection. |
| `npm test` → `test_anatomy_import.js`, `test_anatomy_recording.js`, `test_anatomy_cortex.js`, `test_anatomy_worker.js` | Reading, mode filtering, normalisation and playback; truncated, oversized and malformed files; the worker's protocol. |
| `npm test` → `test_anatomy_panel.js` | What the tab does with each file, the region-table editor, and L and R in the orientation views. |
| `npm test` → `test_anatomy_assets.js` | Licences and checksums of shipped files, their sides, and that the build script is reproducible. |
| `npm run test:golden`, `npm run test:wgsl` | Also step the shipped parcellation at 32³, 48³ and 64³: C++ and WGSL against the CPU reference. |
| `npm run verify:anatomy` | The Anatomy tab on both backends: every style draws the cortex, it survives device loss and context restore, a parcellation at every resolution, the editor, a recording, refused files, and no request while files load. |
| `npm run verify:region-atlas` | In the app: the label texture read back after `setVoxelDim(48/64)` and `setRegionAtlas()`, every bind group rebuilt, the brick stepping with the atlas, and the same on WebGL2. |

## Phases

| Phase | What | Status |
| --- | --- | --- |
| 1 | Label-volume spec (§3.1), the procedural atlas, the lookup in all three steppers and the render shaders, `setRegionAtlas()` | **Done** |
| 2 | NIfTI atlas loader (a published parcellation resampled to `voxelDim`) and a region-table UI to edit rows | **Done** |
| 3 | glTF cortex mesh replacing the procedural surface | **Done** |
| 4 | Tractography import replacing the procedural fiber affinities (§7) | Not started |
| 5 | NIfTI time-series playback through the existing tensor-playback path | **Done** |

Phase 4 places streamlines with the transform above (`.trk` and `.tck` are in
RAS+ millimetres too) and replaces the affinities the field reads.
