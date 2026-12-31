# Tensor Physics — the neural field contract

> **Status**: normative. This document is the specification the volumetric
> neural field is implemented from. Three pieces of code cite it by section
> number, and two of them are held to it by a test.

| Implementation | File | Role |
| --- | --- | --- |
| WGSL compute | `src/shaders/volumetric-compute.js` | Authoritative **visual** path. Runs on the GPU for every WebGPU session. Validated by naga in `npm test`, and against the CPU reference by `npm run test:wgsl` (§9.2). |
| CPU reference (JS) | `src/physics/tensor-field.js` | Drives the WebGL2 fallback renderer, and produces the golden fixtures. |
| C++ / WASM | `wasm/brain_tensor_engine.{h,cpp}` | Hybrid CPU path. Validated against the fixtures by `npm run test:golden`. |

The WGSL step body itself lives in one place, `src/shaders/field-step.js`, and
is emitted into both GPU levels of the field: the coarse compute shader above
and the fine clipmap brick (§11), each with its own addressing.

## Why this document exists

The field used to be three hand-written simulations with three different
feature sets. `docs/wasm-engine.md` claimed the C++ engine mirrored the WGSL
shader "step for step"; in fact the C++ engine implemented a Phase 1 subset — no
`cognitiveLoad`, no `stress`, no paint radius, no fiber coupling, no criticality
cascade — and the WebGL stepper implemented a third thing that was never a port
of either. Parameters the renderer uploaded were silently dropped at the C ABI.
Nothing in CI could tell the three apart.

The rule now is: **the field is specified here, implemented twice (WGSL and the
CPU reference), and the C++ engine is a transliteration of the CPU reference
that a test keeps honest.** A change to the physics is a change to this
document first.

---

## 1. Grid and constants

| Symbol | Value | Meaning |
| --- | --- | --- |
| `BRAIN_RANGE` | `1.6` (as float32) | World-space half-extent of the cube the field occupies. |
| `dim` | `32` (`params.voxelDim`) | Side length of the cubic grid. |
| `FIBER_SLOTS` | `3` | Tract affinity slots per voxel. |
| `FIBER_STRIDE` | `12` floats | Per-voxel affinity record: 3 × `(dir.xyz, weight)`. |
| `CASCADE_GATE_WIDTH` | `0.01` | Width of the soft cascade gate (§6.5). |

Voxel `index` is `z * dim² + y * dim + x`. The field is a flat `Float32Array`
(or `std::vector<float>`) of `dim³` activity values, each clamped to `[0, 1]`.

---

## 2. Scalar helpers

- `mix(a, b, t) = a + (b - a) * t`
- `clamp01(v)` clamps to `[0, 1]`
- `smoothstep(e0, e1, x)` is the standard Hermite ramp (`t² (3 - 2t)` over the
  clamped, normalised `x`)
- `gaussianPulse(d, w) = exp(-(4 / w²) · d²)`

---

## 3. Region and hypoxia physics

### 3.1 The region atlas — `regionPhysics(row, style) -> (decay, diffusion, flowBias)`

A voxel's regional physics is **data**, not code: a *region atlas* of

- **labels** — `dim³` unsigned bytes, one per voxel, in §1's index order;
- **table** — 1 to 256 rows of `(decay, diffusion, flowBias, zone)`. Label `l`
  selects row `l`.

`zone` is the §3.4 lobe a row is modulated as: 0 none, 1 frontal, 2 occipital,
3 temporal, 4 parietal. It is the only thing the field knows about anatomy, and
two rows may share a zone while differing in physics (a parcellation has many
frontal regions; §3.4 has one frontal retention slider).

`regionPhysics(row, style)` is the row's `(decay, diffusion, flowBias)`, except
that cyber style (`abs(style - 1) < 0.1`) overrides every row with
`decay = 0.92`, `diffusion = 0.05`, `flowBias = 0`. It does not change the
row's zone: §3.4 still modulates a cyber-style voxel by its anatomical zone.

**Row bounds.** Every implementation refuses a row outside them
(`createRegionAtlas()`, `bte_set_region_atlas()`), because the arguments
elsewhere in this document hold only inside them:

| Field | Bound | Why |
| --- | --- | --- |
| `decay` | `[0.5, 1]` | `1 - (1 - decay)` is exact there (§6.1's identity); above 1 it is gain. |
| `diffusion` | `[0, 0.25]` | §6.7 mixes toward upstream by `diffusion · 0.4`, scaled by at most 4 (§3.4) and 1.32 (§6.5): ≤ 0.53, never an overshoot. |
| `flowBias` | `[−1, 1]` | Only `flowBias < −0.1` is read (§6.7). |
| `zone` | integer in `[0, 5)` | It indexes `retentionBias` (§3.4). |

Every label must have a row; a refused atlas changes nothing.

**Which label a consumer reads.**

| Consumer | Label |
| --- | --- |
| The coarse step (§6), in all three implementations | `labels[index]` — the voxel itself. |
| The fine brick (§11.1) | The coarse voxel containing lattice voxel `g`: `⌊g · dim / L⌋` per axis, in integer arithmetic. |
| The render shaders (mesh and fiber signal flow, not the field) | The voxel a §4.2 sample at the segment midpoint reads, clamped to the grid. |

**No atlas.** The JS stepper given `regionAtlas: null`, and the C++ engine
before `bte_set_region_atlas()` (or after it is cleared), step every voxel with
the **Default row** `(0.96, 0.10, 0.0, zone 0)` — `DEFAULT_REGION`, whose decay
and diffusion are §3.4's baselines. The renderers always carry an atlas; the
procedural one (§3.1.1) until `setRegionAtlas()` replaces it.

**Precision.** The JS reference reads a row's values as given (JS numbers); the
GPU and the C++ engine read them as float32. That is the same split the field
had when the procedural values were literals in each language, and it is what
keeps the pre-atlas fixtures bit-identical (§9).

**Resampling.** `setVoxelDim()` takes the atlas to the new resolution with the
field. A rule-based atlas (one with a `generator`, like §3.1.1) is
**regenerated** at the new `dim` — the procedural lobes at 64³ are the rules
evaluated at 64³, not a 32³ volume blown up. A fixed label volume is
**mode-filtered**: each target cell takes the label covering most of its
volume, with overlaps computed as exact integers; a tie goes to the label of
the source voxel holding the cell's centre when it is among the tied, else to
the lowest tied label. Labels are never interpolated. Integer ratios are exact
(upsampling replicates; 32 → 64 → 32 is the identity).

**Transport.** The atlas is not part of `TensorParams` (§5): it is data, like
the fiber affinities (§7). JS: `stepTensorField(…, { regionAtlas })`. WebGPU:
an `r8uint` 3D texture of labels and a uniform `array<vec4<f32>, 256>` table
(rows past the atlas's repeat row 0). C: `bte_set_region_atlas(engine, labels,
labelCount, table, rows)`, `rows × 4` floats. Data model and phasing:
`docs/anatomy.md`.

#### 3.1.1 The procedural atlas

The default atlas reproduces the stylised lobes the field has always had. Its
labels are its zones. Each voxel takes the first test its float32 §4.1
position `voxelToWorld(i, dim) = fr(fr(fr(i / dim) · 2 − 1) · BRAIN_RANGE)`
passes — **compared in float32**, see §8.3:

| Label = zone | Test | decay | diffusion | flowBias |
| --- | --- | --- | --- | --- |
| 1 Frontal | `wz > 0.5` | 0.998 | 0.15 | −1.0 |
| 2 Occipital | `wz < -0.5` | 0.92 | 0.04 | 0.0 |
| 3 Temporal | `abs(wx) > 0.8` | 0.95 | 0.10 | 0.0 |
| 4 Parietal | `wy > 0.6` | 0.94 | 0.12 | 0.0 |
| 0 Default | — | 0.96 | 0.10 | 0.0 |

These four tests are written in exactly one place,
`src/anatomy/procedural-atlas.js`, and evaluated once per resolution — not per
voxel per step in three languages, as they were. The C++ engine and WGSL have
no copy and no generator: they receive the labels. `tests/test_region_atlas.js`
fails if a copy appears anywhere in `src/`, `wasm/` or `scripts/`.

There is exactly one region lookup, and it reads the atlas. The four-argument
neuromodulator variant that once lived in a parallel `src/shaders/shared.js`
has been deleted; do not reintroduce a fork of it anywhere, in any language —
§3.4 is where neuromodulation lives, applied *on top of* the row.

### 3.2 `hypoxiaPhysics(hypoxiaStress, metabolicRate, mitochondrialFunction)`

```
decayMod     = 0.96 - hypoxiaStress * 0.08 * metabolicRate * (1 - mitochondrialFunction)
diffusionMod = max(0.01, 1 - hypoxiaStress * 0.5)
freqBoost    = hypoxiaStress * 2 * (1 - hypoxiaStress * 0.5)      // declared; unused by the field
```

### 3.3 `avalancheCriticality(cognitiveLoad, stress, fluidActive)`

```
clamp01(cognitiveLoad * 0.75 + stress * 0.9 + fluidActive * 0.35)
```

### 3.4 `neuromodulation(zone, decayRate, diffusionRate, retentionBias)`

The neuromodulator profile (`src/neuromodulators.js`, the Neuromodulator panel,
Live Input Bus sinks, routine `neuromodulator` events) acts on the §3.1 table
as three dimensionless scales. Each one is **exactly 1 at the renderer's
defaults**, so a session that never touches a neuromodulator steps the same
field, bit for bit, as before these parameters were read.

| Baseline | Value | Meaning |
| --- | --- | --- |
| `DECAY_RATE_BASELINE` | `0.96` | `decayRate` default; the Default zone's §3.1 decay. |
| `DIFFUSION_RATE_BASELINE` | `0.1` | `diffusionRate` default; the Default zone's §3.1 diffusion. |
| `RETENTION_BASELINE` | `(0.5, 0.0, 0.2, 0.2)` | `retentionBias` default: frontal, occipital, temporal, parietal. |

```
lossScale      = clamp((1 - decayRate) / (1 - DECAY_RATE_BASELINE), 0, 8)
diffusionScale = clamp(diffusionRate / DIFFUSION_RATE_BASELINE, 0, 4)
retention      = zone == 0 ? 0 : clamp(retentionBias[zone - 1] - RETENTION_BASELINE[zone - 1], -2, 2)
regionalLoss   = exp2(-retention)
```

- **`decayRate` scales loss, not retention.** It is a per-step retention
  factor in the UI (0.98 keeps trails longer than 0.96), so it acts on each
  zone's *loss* `1 - decay`: every zone keeps its §3.1 character, and the
  frontal lobe stays the most retentive. Multiplying `decay` directly would push
  the 0.998 frontal zone above 1 and turn decay into gain.
- **`retentionBias` is a per-lobe exponent on that loss.** One unit above the
  baseline halves the lobe's loss; one below doubles it. The Default zone (no
  lobe) is untouched.
- **`diffusionScale`** multiplies the zone's `diffusion` and sets how far the
  §6.3 neighbourhood mix moves toward the neighbours (`spread`, below).
- **The clamps are what keep the field from inverting.** `lossScale` and
  `regionalLoss` can only shrink a zone's decay toward 0 (§6.1 clamps it to
  `[0, 1]`), never raise it above 1; `spread` stays in `[0, 1)`; and with
  `diffusionScale ≤ 4` §6.7's `diffusion * 0.4` stays below 0.35.

The three scales are computed in **float32** in all three implementations
(§8.3). In double, a `decayRate` that arrived already rounded to float32 — from
a recording, say — would not equal the double baseline, and the identity would
come out as `1.0000005`.

`spread(m, s) = m·s / (1 + m·(s − 1))` scales the *odds* of a mix factor `m` by
`s`. It is exactly `m` at `s = 1` (`s − 1` is exactly 0, so the denominator is
exactly 1), 0 at `s = 0`, and approaches but never reaches 1 as `s` grows, so
no setting can overshoot the neighbourhood average.

The Neuromodulator panel's first profile, **Baseline (unmodulated)**, holds
exactly these values, and is what the panel applies on load; `npm test` fails
if the first profile stops being the identity. (Before §3.4 the panel opened on
Dopamine, which was harmless only because nothing read it.)

A defensible reading (see `docs/SCIENTIFIC_ACCURACY_REPORT.md`): neuromodulators
change how long activity persists and how far it spreads, and do so unevenly
across cortex. The profiles' numbers are stylised, not measured; this is a
visualisation, not a pharmacological model.

---

## 4. Addressing and sampling

- **4.1 `indexToWorld`** — `world = ((coord / dim) * 2 - 1) * BRAIN_RANGE`.
  Note the divisor is `dim`, not `dim - 1`: voxel centres sit on the lower edge
  of each cell, and the `+BRAIN_RANGE` face is not represented.
- **4.2 Nearest-voxel sample** — normalise to `[0, 1]`, reject positions outside
  that cube by returning `0` (the field does *not* clamp to the border), then
  index `floor(n * dim)` capped at `dim - 1`.
- **4.3 `sampleDirectionalActivity(center, forward, backward)`** —
  `center * 0.34 + max(f, b) * 0.46 + min(f, b) * 0.20`, where `forward` and
  `backward` are §4.2 samples at `world ± axis * voxelStep`, `axis` a unit
  vector and `voxelStep = (BRAIN_RANGE / dim) * 0.9`.
- **4.4 Trilinear sample** — used by fluid advection only, for the reason in
  §8.3.

---

## 5. Parameter contract

Every parameter the field consumes travels in the `TensorParams` block declared
once in `src/shaders/uniform-layout.js` (`COMPUTE_UNIFORM_LAYOUT`). That one
declaration generates:

- the WGSL `struct TensorParams` the compute shader interpolates,
- the `DataView` offsets `writeTensorParams()` (`src/wasm-engine.js`) writes at,
  for the compute shader and the WASM engine alike,
- the C `BrainTensorParams` struct in `wasm/brain_tensor_params.h`, via
  `scripts/gen_wasm_params.mjs`.

The C struct carries explicit `_padN` filler because C has no
16-byte-alignment rule for `vec3`/`vec4`; the padding is computed from the WGSL
rules, never hand-written. `npm test` fails if the checked-in header is stale,
and the JS bridge refuses a `.wasm` built from an older layout at runtime rather
than reading every field at a shifted offset. It checks two things:
`bte_params_byte_size()`, and `bte_params_layout_hash()` — an FNV-1a hash of
every field's name, type and byte offset (`COMPUTE_UNIFORM_LAYOUT_HASH`). The
size alone cannot see a field removed ahead of a `vec4`, whose alignment
padding absorbs the difference; that is exactly what removing
`cognitiveDissonance` did (§6.14).

**Adding a parameter the field reads** therefore means: one entry in
`COMPUTE_UNIFORM_LAYOUT`, `node scripts/gen_wasm_params.mjs`, then read it in
all three implementations and update §6 below. There is no path by which one
implementation gains a parameter the others cannot see.

---

## 6. The step

One step reads the whole field and writes a new one; the source and destination
never alias. Stages run in this order for every voxel.

When steps happen, and which stimuli each one takes, is §12.

On the GPU that means two buffers: a step reads `tensorBuffer`, writes
`tensorScratchBuffer`, and swaps the two names (§12.4). (Until the WGSL oracle,
§9.2, was built, the shader stepped `tensorBuffer` in place, so a voxel's
neighbour reads raced with the neighbour's own write and the result depended
on dispatch order.)

### 6.1 Region physics
With `row` this voxel's row of the region atlas (§3.1),
`region = regionPhysics(row, style)` and `nm` the §3.4 scales for `row.zone`:

```
decay     = clamp01(1 - (1 - region.decay) * (nm.lossScale * nm.regionalLoss)) * hypoxia.decayMod
diffusion = region.diffusion * nm.diffusionScale * hypoxia.diffusionMod
```

At the defaults every scale is exactly 1, so `1 - (1 - region.decay)` is
`region.decay` exactly (both subtractions are exact in binary floating point
for a decay in `[0.5, 1]`), and this is the pre-neuromodulation
`region.decay * hypoxia.decayMod` to the last bit.

### 6.2 Neighbourhood
Six-neighbour reads with **clamped** (not wrapped) indices. Gradient is the
central difference `(v₊ - v₋) / 2` per axis; `avg` is the plain mean of the six.

### 6.3 Fiber-coupled anisotropic diffusion
For each tract slot with `weight >= 0.01`:

```
alongSample          = sampleDirectionalActivity along the unit tract direction
along                = abs(dot(normalize(gradient + 1e-4), tractDir))
directionalTransport += alongSample * weight * mix(0.75, 1.35, along)
isotropicLeak        -= abs(dot(gradient, tractDir)) * diffusion * weight * 0.08
crossingMix           = max(crossingMix, weight * (1 - along))
totalFiberWeight     += weight
```

Then, if any tract was present:

```
directionalTransport /= totalFiberWeight
tractBias = clamp01(totalFiberWeight * (0.7 + crossingMix * 0.55))
val  = mix(val, mix(avg, directionalTransport, tractBias),
           min(spread(clamp(0.45 + fiberCoupling * 0.35, 0, 0.92), nm.diffusionScale), 0.92))
val -= (avg - isotropicLeak) * clamp01(fiberCoupling) * 0.16
```

and otherwise `val = mix(val, avg, spread(0.7, nm.diffusionScale))`.

The mix factor is still derived from `fiberCoupling` (that is why `smoothing`
is unread, §6.14); `diffusionRate` only stretches it, through §3.4's `spread`.

### 6.4 Highway bias
With `fiberCoupling > 0`, each tract slot pulls `val` toward the brighter of the
two samples §6.3 already read:

```
lead = max(up, down)
val += max(0, lead - val) * weight * fiberCoupling * 0.46
```

The pull is *relaxation*, not injection: each slot closes a fraction of the gap
to the lead sample and does nothing when `val` is already ahead of it, so a tract
carries a signal along without creating any. The earlier form added `max(up, down) * 0.34` and
`max(val, up, down) * 0.12` unconditionally — a per-step gain above the §3.1
decay, so a field with tracts and no stimulus at all climbed to a mean of ~0.55
(44% of voxels above 0.9) and stayed there. That pinned the whole brain at full
brightness in every style; with `fiberCoupling = 0` the same field idled near
zero. `0.46` is the old `0.34 + 0.12`, so the strength of a tract pulling toward
an active neighbour is unchanged.

Under SynaptiX, the term below is added as before: `max(aiUp, aiDown) * weight * aiInfluence * fiberCoupling * 0.18`.

### 6.5 Criticality cascade

```
localPeak          = max(val, the six neighbours)
avalancheThreshold = spikeThreshold * mix(1.08, 0.72, criticality)
seeded             = smoothstep(threshold, threshold + CASCADE_GATE_WIDTH, localPeak)
cascadeNoise       = 0.72 + 0.28 * hash(x, y, z, frame)
branchBias         = primary tract present ? clamp01(0.5 + 0.5 * dot(ĝ, tract₀)) : 0.5
cascade            = seeded * cascadeNoise * mix(0.18, 1, branchBias) * (0.35 + criticality * 0.85)

val        = mix(val, max(val, localPeak * 0.84 + cascade * (0.42 + localPeak * 0.5)), clamp01(cascade))
             + cascade * branchBias * 0.48
diffusion *= mix(1, 1.32, cascade)
decay     *= mix(1, mix(0.94, 0.82, criticality), cascade)
```

The cascade is **blended by `cascade`, not gated on `cascade > 0`**. The old
gate made a continuous term discontinuous: the instant `cascade` left zero,
`val` jumped to `0.84 * localPeak`. That is a visible popping artefact on the
GPU, and it is why two CPU implementations of the same algorithm could disagree
by tenths of a unit.

### 6.6 Traveling phase wave
`phase = dot(normalisedPos, tract₀) * 6.2832` (or the +Y axis with no tract);
`val += val * (sin(phase - time * 4) * 0.5 + 0.5 - 0.5) * 0.08`.

### 6.7 Directional flow bias
Where `flowBias < -0.1` (frontal lobe) and `z < dim - 1`:
`val = mix(val, field[z + 1], diffusion * 0.4)`.

### 6.8 Fluid advection
Semi-Lagrangian, with a procedural divergence-free-ish velocity field:

```
ts = time * 2,  scale = 0.5 * fluidActive
v  = (sin(wy*3 + ts)·cos(wz*2 - ts), cos(wx*3 - ts)·sin(wz*2 + ts), sin(wx*2 + ts)·cos(wy*3 - ts)) * scale
val = mix(val, sample(world - v), min(1, fluidActive * 0.5))
```

The upstream read is **trilinear** in the CPU model and nearest-voxel in WGSL
(§8.3).

### 6.9 Stimulus injection
`sigma = stimulusRadius > 1e-4 ? stimulusRadius : 0.5` (the legacy fixed brush),
`signal = gaussianPulse(distance, sigma) * mitochondrialFunction`. Then

- **paint**: `val += stimulusActive * signal`
- **erase** (`stimulusErase > 0.5`): `val *= clamp01(1 - stimulusActive * signal)`

Then the same for each of the first `stimulusExtraCount` entries (at most
`STIMULUS_EXTRA_MAX = 7`) of `stimulusExtra`, in order, each acting on the value
the previous one left. An entry is two `vec4`: `(x, y, z, active)`,
`(radius, erase, 0, 0)`. A step with none is the step as it was before the field
existed: no fixture or hash moved. Which stimuli a step gets is §12.3.

### 6.10 Environmental hazards
- **Electrical**: where `hash(x, y, z, frame) > 0.95`, `val += electricalActive * 5`.
- **Mercury**: posterior-biased deposit around world `(0, 0, -1.2)`,
  `val += mercuryActive * gaussianPulse(d, 1.2) * 0.5`; `decay = min(decay, 0.999)`.
- **Heavy metal**: `val = min(val, 1 - heavyMetal * 0.8)`;
  `decay = min(decay, 0.999 - heavyMetal * 0.05)`.

### 6.11 Ambient drive
The low-amplitude heartbeat that keeps the field alive between stimuli, and the
*only* consumer of `amplitude` and `frequency`:

```
radial       = |world| / BRAIN_RANGE
corticalBias = 1 - smoothstep(0.1, 0.95, radial)
val         += (sin(time * frequency) * 0.5 + 0.5 - 0.5) * amplitude * (0.02 + corticalBias * 0.04)
```

Before the contract, this term existed only in the two CPU paths — in two
different forms — while `amplitude` reached the compute shader and was read by
nothing. It is now one term in all three.

### 6.12 SynaptiX AI mirror
Active when `synaptiXActive > 0.5` and an AI tensor is present. The AI value is
re-shaped by the region's diffusion — `regionPhysics(row, 1.0)`, the same row
read in cyber style — (`aiGeometricDecay = mix(1.18, 0.86, …)`),
sparsified, spiked by the voxel hash, blended into `val` by `aiInfluence`, given
a resonance burst when `|val - processedAI| < resonanceThreshold`, and damped by
a divergence term above it. See the code for the exact coefficients.

### 6.13 Decay and clamp
`next[index] = clamp01(val * decay)`.

### 6.14 Declared but not consumed

These fields are in `COMPUTE_UNIFORM_LAYOUT` and are uploaded by the renderer,
but **no implementation of the field reads them**. They are listed here so the
absence is a recorded decision rather than a discovery. None of them is a
physics parameter waiting to be wired: each is either render-side state
that shares the upload, or filler.

| Field | Note |
| --- | --- |
| `smoothing` | The field's mix factor is derived from `fiberCoupling` (§6.3). |
| `pulseSaturation` | Neuromodulator profile field. **Read by nothing** — not the field, not a render shader. The panel shows it as "not wired". |
| `trailLength` | Neuromodulator profile field. Read by the Connectome fiber shader (render uniforms), not the field. The panel shows it as "visual only". |
| `lesionCenter`, `lesionActive`, `lesionRadius` | Consumed by the render path; the field does not lesion. |
| `decimation` | Render-side. |
| `pad2`, `pad3` | Alignment filler with names. |

Wiring any of these up is a change to this document, to all three
implementations, and to the golden fixtures.

`decayRate`, `diffusionRate` and `retentionBias` used to be in this table —
uploaded on every path, driven by the Neuromodulator panel and the Live Input
Bus, and read by nothing. They are §3.4 now.

`cognitiveDissonance` was in it too, and has been **removed from the layout**
rather than specified. Nothing in the literature the app leans on gives it a
field-level meaning that would not be invented for the occasion, and the
`cognitive_dissonance` routine event already acts on the field honestly through
`stress` (§3.3 criticality); the extra parameter was a value the routine lerped
and every stepper ignored. Removing it moved every later field 4 bytes down
while leaving the struct size at 176, which is why the C ABI now carries a
layout fingerprint as well as a size (§5).

---

## 7. Fiber affinities

Each voxel carries three `(dir.xyz, weight)` records. Live renderers pass
`BrainGeometry.getFiberAffinityData()`. Slots with `weight < 0.01` are skipped.

### 7.1 Normalisation happens once, at upload

`normalizeFiberAffinities()` (JS) and `normalize_fiber_affinities()` (C++) turn
the directions into unit vectors when the buffer is uploaded, not on every
frame. This is both cheaper — the tracts are static — and necessary: sample
coordinates derived from these directions are quantised to voxel indices, so the
two implementations have to arrive at bit-identical directions.

### 7.2 The reference tract field

`makeReferenceFiberAffinities(dim)` / `bte_fill_reference_fiber_affinities()`
build a deterministic procedural tract field from the integer voxel hash alone,
so the golden test needs no binary geometry fixture. Slot 0 is the dominant
tract where one exists; slots 1 and 2 are sparse crossings. Weights are kept
clear of the `0.01` cutoff so a 1-ulp difference cannot include a tract in one
implementation and exclude it in the other.

---

## 8. Deliberate divergences from WGSL

The CPU model is not a bit-for-bit transcription of the shader. The places
they differ are listed here with the reason for each — mostly that the
GPU-convenient form cannot be reproduced consistently on two CPUs. §8.2 and
§8.4 record differences that have since been removed from all three; §8.6 is
one the WGSL oracle measured and that is still open.

### 8.1 The voxel hash
WGSL uses `fract(sin(dot(p, k)) * 43758.5453)`. That is catastrophically
ill-conditioned — a 1-ulp difference in `sin` gives a completely different
result after the multiply-and-fract — so it can never agree between two
implementations. The CPU model uses a 32-bit integer mix (`hashVoxel` /
`hash_voxel`), seeded by integer voxel coordinates and a frame counter, which is
exact in JavaScript (`Math.imul`, `>>>`) and in C++ (`uint32_t`).

Consequence: cascade noise and electrical spike placement differ between the GPU
and CPU paths. Both are noise; neither is a physical quantity.

### 8.2 The cascade gate
WGSL used `step(threshold, localPeak)`. See §6.5 — all three now use the soft
band, because a hard threshold flips on a 1-ulp difference.

(This section claimed that before it was true: the CPU paths had moved to the
soft band, and `field-step.js` still emitted `step()`. It turned up while the
WGSL oracle, §9.2, was being built — the drift that oracle exists to catch.)

### 8.3 Float32 discipline
The CPU reference computes in double, which is fine for smooth arithmetic — the
field is stored in a `Float32Array` either way, so every step re-rounds. It is
*not* fine anywhere a value feeds a discontinuous operation. Two classes of bug
came out of this and are fixed by construction:

1. **Literals.** `a * 1.6` (double) and `a * 1.6f` (C++/WGSL) scale a world
   coordinate differently in the last bits, which through `floor()` picks a
   different voxel. `BRAIN_RANGE`, the directional step scale and every
   comparison threshold in this file are held as their float32 values.
2. **Zone boundaries.** A voxel centre frequently lands exactly on a region
   boundary — `wy = 0.6` at `y = 22`, `dim = 32`. Float32 `0.6` is
   `0.6000000238…`, so `wy > 0.6` is true in double and false in float: a whole
   plane of voxels changes lobe. §3.1.1's comparisons are float32. Since the
   atlas (§3.1) this is a property of one generator, evaluated once into
   labels every implementation then reads — so the three can no longer
   disagree about a boundary voxel at all, whatever their arithmetic.

The one remaining sensitivity is the advection sample, whose coordinate comes
out of `sin`/`cos`, and no two libm implementations agree on those to the last
bit (V8 ships its own fdlibm port; Emscripten another). Through a nearest-voxel
read a 1-ulp coordinate difference becomes a whole-voxel difference in the
value; through a **trilinear** read it stays a 1-ulp difference. Hence §4.4.

### 8.4 The stimulus early-out
WGSL's `if (signal > 0.01)` was an optimisation that saved nothing measurable
and placed a hard step on the ring where the brush fades out. All three now
apply the whole Gaussian.

### 8.5 The fine level (§11) is WGSL-only
The clipmap brick runs only on the GPU. It is not a second field: it is a
one-way nested refinement of the coarse one, and nothing it computes is read
back into the coarse buffer, so the coarse field — the thing this document
specifies, the golden fixture pins, NWS1 records, and WASM and the WebGL
fallback compute — is the same whether or not a brick exists. The CPU
reference and the C++ engine therefore do not implement §11, and the fixture
stays a 32³ coarse-field fixture. (Running the brick on scalar WASM is
explicitly out of scope; see `docs/field-resolution.md` §9.)

What keeps the brick honest is that it is not a third implementation of §6:
`src/shaders/field-step.js` emits the *same* step text into both GPU levels,
and `tests/test_clipmap.js` fails if a §6 stage appears in any other shader
source.

### 8.6 Tract directions are re-normalised every step on the GPU
§7.1 normalises each tract direction once, at upload. The WebGPU renderer
uploads `BrainGeometry`'s raw affinities instead, so the WGSL step normalises
`aff.xyz + 0.0001` per slot per step (and `sampleDirectionalActivity` does it
again). On an already-unit direction that is not a no-op: it rotates it by
~1e-4, which now and then moves a §4.2 sample across a cell boundary. The WGSL
oracle (§9.2) measured this as the bulk of its worst-voxel difference
(7e-4 → 7e-5 with the re-normalisation removed) and as nothing at the lobe
scale. Closing it means the GPU uploading `normalizeFiberAffinities()` output
and the clipmap's affinity bake emitting unit directions, then dropping the
per-step `normalize` — a follow-up, not done with §3.4.

---

## 9. The golden fixture

`tests/golden-scenario.js` defines four scenarios, each 24 steps at
`dt = 0.016`, with a live paint-radius stimulus, partial hypoxia, fluid
advection, criticality drive and both hazard paths switched on, so a step that
an implementation skips shows up in the diff instead of hiding behind a zero
parameter.

| Scenario | Fixture | What it pins |
| --- | --- | --- |
| `baseline-v1` | `tensor-field-golden.{bin,json}` | Neuromodulators at their defaults. **This fixture predates §3.4 and was not regenerated**: it is the proof that the defaults are an identity. |
| `neuromod-v1` | `tensor-field-golden-neuromod.{bin,json}` | The same run with `decayRate`, `diffusionRate` and all four `retentionBias` lobes off their baselines, so §3.4 is compared between implementations rather than multiplied by 1. |
| `atlas-v1` | `tensor-field-golden-atlas.{bin,json}` | `neuromod-v1`'s parameters over `shells-v1`, a synthetic non-box atlas (`tests/golden-atlases.js`): two labels in one zone with different physics, a flow bias outside the frontal zone, an inert positive one, and a zone-0 row that is not the Default. Proves the lookup, not just the procedural table. |
| `stimuli-v1` | `tensor-field-golden-stimuli.{bin,json}` | `baseline-v1` with four more stimuli per step (§6.9): paint over paint, an erase between two paints, default and explicit radii. `spikeThreshold` is out of reach, because the overlaps put voxels on the §6.5 gate. |

The C++ test also steps `neuromod-v1`'s parameters over the parcellation the app
ships (`docs/anatomy.md`: 100 regions) at 32³, 48³ and 64³
(`tests/parcellation-scenario.js`). Those fields are made for the run by
`scripts/gen_parcellation_fixture.mjs`, not committed.

Both pre-atlas fixtures step with the procedural atlas (§3.1.1). **Neither was
regenerated when the region tests became an atlas lookup**: they reproduce
bit for bit in JS, and the C++ hashes are unchanged — the proof that the
lookup is the old physics. The atlases themselves are committed as
`tests/fixtures/region-atlas-<id>-<dim>.nwra` (`NWRA` v1: magic, version, dim,
rows, `rows × 4` float32, `dim³` labels, little-endian), because the C++ test
has no generator to build them with; `tests/test_region_atlas.js` checks each
file against its generator.

```
node scripts/gen_tensor_fixture.mjs   # regenerate (only when the spec changed)
npm test                              # JS stepper must reproduce each exactly
npm run test:golden                   # C++ engine must match each within epsilon
```

- `tests/fixtures/*.bin` — 32³ float32, little-endian.
- `tests/fixtures/*.json` — scenario, epsilon, sha256, stats.

`GOLDEN_EPSILON` is `2e-3` per voxel. The two implementations differ only in
intermediate precision and libm's last ulp, so the measured figures sit far
inside it — at the time of writing, `baseline-v1` mean `2.0e-7` and max
`4.9e-4`, `neuromod-v1` mean `2.1e-7` and max `5.6e-4`, `atlas-v1` mean
`1.2e-7` and max `1.9e-4`, `stimuli-v1` max `4.2e-7`, stable across `-O0`, `-O2` and `-O3`. A sudden jump
toward the tolerance means an algorithm changed, not that rounding got worse —
with one known exception: a voxel crossing the §6.5 gate (slope ~150) in the
last steps turns a ~1e-5 difference into a few 1e-3. The first `shells-v1`
table did exactly that at one voxel (2.9e-3; the next worst was 4.9e-4); its
values were adjusted, and a fixture scenario is chosen so that no voxel sits on
the gate at the end.

`neuromod-v1`'s larger max is one voxel, not a trend: the two agree to `9e-8`
after one step and to `9e-6` after eight, and the gap reaches `1e-4` in a single
voxel only in the last steps, where the cascade (below) amplifies rounding.

The scenario stops at 24 steps deliberately. Run long enough with criticality
drive and the field saturates into a regime where the cascade's positive
feedback is genuinely sensitive to initial conditions; pinning two
implementations there would measure chaos, not agreement.

`wasm/tests/golden_step_test.cpp` needs only a host C++17 compiler, not
Emscripten, so the contract is checkable in CI on an ordinary machine.

### 9.1 WGSL validation (naga) — in `npm test`

`tests/test_wgsl_naga.js` collects every WGSL entry-point source the modules in
`src/shaders/` export — exactly what the renderer hands
`createShaderModule()` — and runs each through the `naga` CLI, which parses and
validates it (types, uniformity, address spaces, reserved words). This catches,
in Node and without a GPU, the class of error that used to surface only as a
pipeline that failed to build in the browser.

The binary is a dev tool, not a dependency: `cargo install naga-cli` (any
recent version), or point `$NAGA` at one. When it is absent the test prints a
banner saying WGSL was **not validated** and exits 0 — the same posture as
`test:golden` without a compiler — unless `REQUIRE_NAGA=1`, which turns the
skip into a failure for CI jobs that are meant to have it.

### 9.2 WGSL vs the CPU reference — `npm run test:wgsl`

`scripts/wgsl_oracle.mjs` runs the **production** coarse compute shader
(`computeShader`, unmodified) in headless Chromium on SwiftShader's software
WebGPU adapter — Dawn, the same WebGPU implementation as Chrome — through the
Playwright dependency the verification suite already uses. It binds the
buffers exactly as `src/brain-renderer/pipelines.js` does, uploads the same
reference tract field the fixtures use (§7.2) and the scenario's region atlas
(§3.1; label texture + table uniform), steps, reads the field back and
compares it with `stepTensorField` over the same parameters and atlas.
The first four scenarios follow the golden ones: `structured-baseline`,
`structured-neuromod` and `structured-stimuli` over the procedural atlas,
`structured-atlas` over `shells-v1`. Three more step the parcellation the app
ships at 32³, 48³ and 64³, without tracts: above 32³ the nearest-voxel tract
sample (§4.2) lands on the other side of a cell boundary in single precision at an
isolated voxel, whatever the atlas, which would hide what they are there to show.
The 24 steps go in five submits of 3, 8, 5, 1
and 7, through the uniform ring and the ping-pong of §12.4: writing one uniform
buffer per step instead would fail here.

A bit-identical match is not the goal and is not possible (§8.1, §8.3). The
oracle therefore runs scenarios in which the deliberate divergences are inert:

- **no hash-driven term** — criticality inputs at zero and `spikeThreshold`
  above any reachable `localPeak`, so §6.5's cascade is exactly 0 and its
  noise is never read; `electricalActive = 0`;
- **no advection** — `fluidActive = 0`, so §4.4's trilinear-vs-nearest
  difference never arises.

Everything else runs: tracts, highway bias, the phase wave, flow bias, the
paint stimulus, hypoxia, mercury, heavy metal, ambient drive, and §3.4 off its
defaults. What is left between the two paths is float32-with-possible-FMA
against double, so the oracle asserts a per-voxel bound and, separately, that
the per-region means agree (one mean per atlas label — the lobes, for the
procedural atlas) — a region mean is what a missing or misapplied stage moves,
and noise does not. Feeding the GPU the procedural atlas while the CPU steps
`shells-v1` fails every bound (relative L2 `0.30`), so the atlas scenario
does see the lookup.

On SwiftShader the production shader sits at relative L2 `6.8e-5` and worst
lobe-mean difference `1.2e-6`, against bounds of `3e-4` and `1e-5`
(`structured-atlas`: `7.3e-5`, worst region `1.0e-6`). The bounds
were calibrated by breaking the shader on purpose: changing one §6.3 mix
coefficient by 1% (0.70 → 0.69) fails both (L2 `7.7e-4`, lobe `6.2e-5`), and so
does dropping §3.4 (L2 `0.46`) or stepping in place (L2 `0.12` — the race §6
describes, as it shipped). The calibration table is in
`scripts/wgsl_oracle.mjs`. The worst single voxel (`7e-4`) is a nearest-voxel
flip, mostly §8.6, and has only a loose `5e-3` ceiling.

It is a separate command, not part of `npm test`, because it needs a Chromium
build: if Playwright's browser (or `$CHROME_PATH`) is missing, or no WebGPU
adapter comes up, it prints **SKIP** with the reason and exits 0, unless
`REQUIRE_WGSL_ORACLE=1`. It never reports a pass it did not run.

---

## 10. Changing the physics

1. Edit this document.
2. Edit `src/physics/tensor-field.js` and the C++ engine in `wasm/src/`
   together — they carry the same section markers on the same steps.
3. Edit the WGSL step body in `src/shaders/field-step.js` (it reaches both the
   coarse shader and the fine brick, §11) unless §8 says the paths diverge
   there, and say so here if a new divergence is unavoidable.
4. If a new parameter is involved, add it to `COMPUTE_UNIFORM_LAYOUT` and run
   `node scripts/gen_wasm_params.mjs`. A new per-region quantity is a new
   column of the §3.1 table instead — the row layout, `packRegionTable()`, the
   C `RegionRow` and the WGSL reads change together.
5. `node scripts/gen_tensor_fixture.mjs`, then `npm run test:all` (which
   includes naga validation, §9.1) and `npm run test:wgsl` (§9.2).
6. Check the result visually in both renderers (`npm run dev`,
   `?renderer=webgl`). The fixture proves the implementations agree; it does not
   prove the physics is good.

---

## 11. The nested fine level (clipmap brick)

> WebGPU only (§8.5). Implementation: `src/shaders/brick-compute.js`; policy
> and placement: `src/clipmap/`; overview: `docs/field-resolution.md` §7.

The fine level is a `B³` window (`B = 64`) into a virtual `L³` lattice
(`L = 256`) over the same field cube. Voxel `g` of the lattice sits at §4.1's
position with `dim = L`. The window's lowest voxel is `o` (a multiple of 16 on
every axis, `0 ≤ o ≤ L − B`), and lattice voxel `g` is stored in texel
`g mod B`.

### 11.1 Step and boundary condition

Each step runs §6 — the identical body, `field-step.js` — for every voxel of
the window, with:

- **centre and neighbours** — the fine state for voxels inside the window;
  for a neighbour outside it, the coarse field at that neighbour's world
  position, **trilinear** over §4.1 coarse voxel positions. Neighbour indices
  clamp at the lattice edge, as §6.2's clamp at the grid edge.
- **§4.2 samples** (§4.3 directional, §6.4 highway) — the fine state inside the
  window, the coarse field trilinear outside it, 0 outside the cube.
- **§6.8 advection** — the same, clamped to the cube.
- **voxel step** — `(BRAIN_RANGE / L) · 0.9`.
- **tract affinities** — baked for the fine lattice by the same rasteriser as
  the coarse map (§7), per 16³ chunk.
- **region (§3.1)** — the coarse atlas's label of the coarse voxel containing
  `g` (`⌊g · dim / L⌋`, integers). The brick has no labels of its own, so a
  region boundary is as sharp as the coarse grid inside the brick too. (Before
  the atlas, the brick evaluated the zone tests at its own positions; the
  boundaries could fall between coarse voxels there.)
- **§6.12** — the partner field is read from the coarse AI tensor, at the
  coarse dim. There is no fine partner level.

Source and destination never alias (the brick ping-pongs between two state
textures).

### 11.2 Placement changes

When the window moves, a voxel inside both the old and the new window keeps
its state (toroidal storage puts it in the same texel). A voxel the old window
did not cover — and every voxel when there was no previous window, or the
brick was idle — is **seeded** with the coarse field, trilinear at its
position, and not stepped then.

During tensor or session playback (`mode = 1`) every voxel is seeded every
frame: the brick refines the recording and adds no dynamics of its own.

### 11.3 Two-grid correction

After the step the window is divided into cells of `C³` fine voxels (`C = 8`,
one coarse voxel at 32³). For each cell, restriction takes the mean of the
stepped fine values `F` and the mean of the coarse field over the same voxels
`K`. Each voxel is then corrected by

```
next = clamp01(stepped + nudge · (K̃ − F̃))
```

where `K̃` and `F̃` are trilinear interpolations of the cell means at the
voxel, over cell centres, clamped to the window's own cells. `nudge` is 1 by
default (`setClipmapOptions({ nudge })`): the correction is dead-beat, so after
every step each cell's mean equals the coarse field's to within the trilinear
blend, and structure finer than a cell is not touched at all. The fine level
therefore never becomes a different simulation at the coarse scale; it only
adds what the coarse grid cannot resolve.

The correction is a smooth field of per-cell constants with non-negative
weights, so it cannot amplify any mode of the fine field. (A local low-pass
with negative side lobes — a 7-tap star, say — can: it would grow the mode at
its own tap spacing every step.)

### 11.4 What the fine level does not do

- It never writes the coarse field (§8.5).
- It is not recorded by NWS1 and not pinned by the golden fixture.
- It does not run on the CPU reference, the C++ engine or the WebGL fallback.

---

## 12. Stepping and time

The step (§6) says what one step does. This section says when steps happen and
what each one consumes. It is the same on every path: WebGPU, WebGL2, WebXR,
the WASM engine and the fine brick are all driven by `src/sim-clock.js` and
`src/sim-frame.js`.

Until this section existed, both backends added `0.016` to `time` and took one
step per animation frame, so the simulation ran at the display's refresh rate:
0.96 simulated seconds per real second at 60 Hz, 2.3 at 144 Hz, 0.14 on a device
drawing 9 frames a second.

### 12.1 `FIELD_DT`

**`FIELD_DT = 0.016` s, and there is one step per `FIELD_DT` of simulated time.**
It is a constant, not a setting: the coefficients of §6 (decay, diffusion, the
0.98 of §3.4) are per step, so a different `dt` would be different physics. The
time a step reads is `n · FIELD_DT` for step `n`, computed from the step count,
never accumulated.

Simulated time follows real time at `speed` (1 by default). At each animation
frame, with that frame's own timestamp (the XR frame's in XR):

- `pending += (timestamp − last) · speed`; the frame takes
  `floor(pending / FIELD_DT)` steps and keeps the remainder. A frame can take no
  step (a 144 Hz display) or several (a slow device). `alpha`, the remainder over
  `FIELD_DT`, moves only what the shaders draw with `time` between steps.
- **At most `MAX_SUBSTEPS = 8` per frame**, enough for real time at 7.8 frames a
  second, and fewer when a step is slow (`substepLimit()`: 32 ms of field per
  frame), so that a device whose step takes longer than 16 ms does not also draw
  eight times slower. Steps over the cap are **dropped, not owed**.
- **A gap over 1 s is a suspension** (hidden tab, stall): at most one step, the
  rest is dropped.
- Everything dropped is added to `droppedTime`. The routine timeline is told
  about it, up to 1 s per frame, so that it stays with its narration.
- `paused` stops steps without owing them. `advance(n)` takes exactly `n` steps
  whatever the time is; `renderFrame()` without a timestamp is `advance(1)`.

### 12.2 Order within a frame

For each step, before the field is touched:

1. `time = n · FIELD_DT`;
2. listeners, with `FIELD_DT`: `RoutinePlayer` fires the events due and moves its
   lerps, a held paint brush injects;
3. altitude: the hypoxia parameters, and their onset over 1800 steps (28.8 s);
4. a running TMS pulse: its envelope, and a stimulus of a tenth of it;
5. the parameters are read and the stimuli taken (§12.3), and the step runs.

So an event lands on the same step at every frame rate, and **the same routine
gives the same field at the same simulated time**. `tests/test_sim_clock.js`
holds the CPU path to that bit for bit; `npm run verify:sim-clock` does it in the
app on both backends, within §9.2's bounds on WebGPU.

### 12.3 The stimulus queue

`injectStimulus()` appends to a queue (`src/stimulus-queue.js`); a step takes
what is due from it. Injecting between two steps never loses an earlier
injection. (It used to: there was one slot.)

**What acts.** An injection with neither `duration` nor `decayHalfLife` acts on
one step. `duration` ramps it linearly to zero; `decayHalfLife` halves it every
that many seconds, wins over `duration`, and ends below `0.001`. Both are
simulated time, applied after the step. An intensity of 0 adds nothing.

**Order.** One step applies its stimuli in arrival order, each to the value the
one before left (§6.9). The order matters when paint and erase overlap.

**Merge rule.** A new injection with the same radius, the same paint/erase flag
and the same kind (one-shot or lasting) as a queued one:

- within 0.05 world units, is the same touch reported again. It replaces the
  queued one; if that one has not acted yet, the stronger intensity is kept. One
  step never applies the same touch twice, so the number of pointer events per
  step does not change the deposit;
- both with a half-life, and further away but within one sigma, is a held brush
  that moved. The old position stops acting, after one step if it had none yet.

Any other pair adds up.

**Limits.** A step applies at most 8 stimuli: the `stimulus*` fields and
`STIMULUS_EXTRA_MAX = 7` more. Beyond that, those that have not acted yet go
first, oldest first, then the newest of the others. The rest wait and are not
aged. The queue holds 64; one more pushes out the oldest.

`injectElectrical()` and `injectMercury()` (§6.10) set one level each for the
next step. `resetActivity()` empties the queue.

### 12.4 Several steps in one submit (WebGPU)

`queue.writeBuffer()` takes effect before the command buffer submitted after it.
Rewriting one uniform buffer between passes would therefore give every step of
the frame the *last* step's `time` and stimuli, with no error. Instead:

- `computeUniformBuffer` is a **ring** of `MAX_SUBSTEPS` `TensorParams` slots,
  written once per frame; each dispatch selects its slot by dynamic offset. The
  brick's `BrickParams` buffer is a ring in the same way.
- The coarse field **ping-pongs**. `tensorBuffer` always names the newest field
  and `tensorScratchBuffer` the next destination; a step swaps the two and every
  bind group that names them (`swapFieldBuffers()`,
  `src/brain-renderer/field-pass.js`). Create such a bind group with
  `createFieldBindGroup()`, and read `this.tensorBuffer` when encoding rather
  than keeping it.
- The brick steps after the coarse step it nests in, before the next one
  replaces it: after every step at the full tier, every other one at the reduced
  tier. Only the first brick step of a frame carries a placement change (§11.2).

The WASM worker takes a frame's steps as one batch, one `TensorParams` image
each, and publishes the last field. One batch is in flight; what is requested
meanwhile waits for the next, and `stepCapacity` keeps that to one batch, so the
field lags by at most two batches (`docs/wasm-engine.md`).

### 12.5 What stays on real time

On purpose, because it concerns the viewer or the machine and not the
simulation. None of it is read by the field.

| | Why |
| --- | --- |
| Camera smoothing, brick and patch fades | What the eye follows. Eased per second (`frameEase()`), so equally fast at any frame rate; it used to be per frame. |
| Camera shake | Noise on the view, a new value per drawn frame. |
| Clipmap focus on the last stimulus (3 s) | How long the viewer looks there. |
| Budget, resolution and render-scale governors, geometry rebuild throttle | They measure the machine. |
| Audio, narration, training sessions, recordings' timestamps | They belong to a sound card, a person or a file. |

Inputs that arrive in real time (a held XR controller, audio onsets, BCI
packets) are sampled once per frame or packet and act from the next step on.
That makes a live performance follow the performer; it is not reproducible, and
a recording of it is.
