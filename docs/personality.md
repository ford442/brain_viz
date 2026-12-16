# Personality Records

A **personality record** is a small JSON document that describes a character's
or a person's resting brain state in terms Neuro-Weaver already simulates:
how strongly each lobe is active, which neuromodulators the field runs under,
a few hotspots, and a resting rhythm. Optionally it carries the full field as
a stored volume.

The format is shared with the companion projects:

- **weeks_on_fire** — character bibles (`content/characters.json`) load
  directly, or can carry a `personality` object to pin the details.
- **the_jokesters** — user-impersonation profiles (MemoryManager profiles) load
  as `user_impersonation` records.

> Records are **illustrative storytelling, not a psychological, clinical or
> diagnostic assessment**. The mappings from traits to lobes and
> neuromodulators below are heuristics chosen to look distinct, not claims
> about real brains (see `docs/SCIENTIFIC_ACCURACY_REPORT.md`).

## What a record does

A record adds **no new physics** (CLAUDE.md §3a). It chooses:

| Side | What happens | Code |
|---|---|---|
| Human / avatar A | The seed field is written with `setVoxelData()` (and to the WASM engine when it owns the field), the neuromodulator profile with `setParams()` (§3.4: `decayRate`, `diffusionRate`, `retentionBias*`, plus the visual `pulseSaturation` / `trailLength`). A **sustain driver** then re-excites the record's lobes and hotspots with `injectStimulus()` at its rhythm, so the field keeps the personality's shape instead of decaying to the default. | `src/personality/controller.js` |
| Partner / SynaptiX AI | A looping resting-state sequence (the seed field breathing at `seed.rhythm`, each lobe at its own seeded phase) is played by `SynaptiXEngine.loadFrameSequence()` + `playFrames()`. | `personalityPartnerFrames()` in `src/personality/expand.js` |

Organic, Cyber, Connectome and Heatmap draw the human side; SynaptiX (style 4)
draws both, so *captured user vs. character* is "human = impersonation record,
partner = character record". Both renderers (WebGPU and the WebGL2 fallback)
are supported — only facade methods are used.

Which voxel belongs to which lobe comes from the **region atlas in effect**
(`renderer.getRegionAtlas()`, CLAUDE.md §3f) — a loaded atlas reshapes a
personality the same way it reshapes the physics. Records are expanded at the
live `voxelDim` and re-expanded after `setVoxelDim()`.

## Using it

**Persona tab** (between SynaptiX and BCI): pick a human-side and a
partner-side record, **Load** either, or **Compare in SynaptiX** to load both
and switch to style 4. *Sustain personality* toggles the driver. Under
*Import / Capture*:

- **Import JSON** — a record, an array or `{ "personalities": [...] }` bundle,
  a weeks_on_fire `characters.json`, or a Jokesters profile export. Each entry
  is validated on its own; bad entries are skipped and reported.
- **Export Selected** — downloads the human-side record.
- **Capture** — snapshots the live human field (as a `u8-base64` volume) and
  the current neuromodulator params into a new `captured` record, and
  downloads it.

Imported and captured records live in this browser's `localStorage`
(`nw.personality.imported`); Neuro-Weaver never uploads them. **Forget
imported** clears them.

**Embedding API** (for an app hosting Neuro-Weaver, e.g. the_jokesters):

```js
window.visualizerAPI.loadPersonality(recordOrCharacterOrProfile, 'human');   // or 'partner'
window.visualizerAPI.personality.getState();
```

`loadPersonality` accepts anything the importer does (object or JSON text) and
loads the first record.

## Schema (version 1)

Top-level keys are a closed set: an unknown key is an error, so a typo is not
silently ignored. All numbers are range-checked. Validation:
`normalizePersonality()` in `src/personality/schema.js`; it returns a frozen
record with every default filled in and throws `[Personality] …` on the first
problem.

```jsonc
{
  "format": "neuroweaver.personality",   // required, exact
  "version": 1,                          // required
  "id": "wof.lillith",                   // required: [a-z0-9][a-z0-9._:-]{0,95}
  "name": "Lillith Vale",                // required, ≤ 80 chars
  "description": "The Catalyst — …",     // ≤ 2000 chars
  "source": {                            // required
    "project": "weeks_on_fire",          // free text ≤ 64: weeks_on_fire | the_jokesters | neuro_weaver | …
    "kind": "character",                 // character | user_impersonation | hand_authored | captured
    "ref": "content/characters.json#lillith",   // optional pointer back, ≤ 256
    "capturedAt": "2026-12-01T00:00:00Z"        // optional ISO-8601
  },
  "traits": ["Bright, conspiratorial"],  // ≤ 32 strings, ≤ 160 chars each (display + adapter lexicon)
  "tags": ["duet"],                      // ≤ 32 strings, ≤ 48 chars each

  // How the field looks. Every block is optional.
  "dimensions": {                        // 0..1 each; defaults for regions / neuromodulators below
    "openness": 0.9, "conscientiousness": 0.3, "extraversion": 0.85,
    "agreeableness": 0.6, "neuroticism": 0.35
  },
  "regions": {                           // 0..1 lobe weights; explicit keys win over dimensions
    "deep": 0.3, "frontal": 0.6, "occipital": 0.5, "temporal": 0.9, "parietal": 0.4
  },
  "neuromodulators": {                   // 0..1 blend weights over DEFAULT_PROFILES (src/neuromodulators.js)
    "dopamine": 0.9, "serotonin": 0.0, "acetylcholine": 0.4, "gaba": 0.0
  },
  "profile": {                           // explicit §3.4 profile; overrides the neuromodulator blend
    "diffusionRate": 0.1,                // 0..0.5
    "decayRate": 0.96,                   // 0.8..1
    "pulseSaturation": 1.0,              // 0..3 (visual only)
    "trailLength": 1.0,                  // 0..5 (visual only)
    "retentionBias": { "frontal": 0.5, "occipital": 0.0, "temporal": 0.2, "parietal": 0.2 }  // -1..2
  },
  "seed": {
    "rng": 12345,                        // uint32 noise seed; default: FNV-1a of the id
    "baseline": 0.3,                     // 0..1 resting activation, scaled by each region weight
    "noise": 0.15,                       // 0..1 smooth-noise amplitude
    "hotspots": [                        // ≤ 16
      { "center": [1.15, -0.2, 0.1],     // world space, each axis in ±1.6 (the injectStimulus frame)
        "radius": 0.35,                  // 0.05..1.2
        "intensity": 0.8 }               // 0..1
    ],
    "rhythm": { "hz": 0.5, "depth": 0.4 },   // hz 0.05..8, depth 0..1
    "sustain": 0.5                       // 0..1; 0 = seed once and let it decay
  },
  "volume": {                            // optional stored field; replaces the generated seed field
    "dim": 32,                           // 32 | 48 | 64 (resampled to the live voxelDim)
    "encoding": "u8-base64",             // u8-base64 (value/255) | f32-base64 (little-endian)
    "data": "…"                          // base64 of dim³ values, index z·dim² + y·dim + x
  },
  "display": { "color": "#ff5fa2" }      // #rrggbb
}
```

World axes: +z is frontal, −z occipital, ±x temporal, +y parietal — the same
frame as routine `stimulus` targets.

### How the field is built

Without a `volume`, voxel *v* in atlas zone *z* gets

```
field[v] = clamp01( weight[z] · (baseline + noise · n(v)) + Σ hotspot · exp(−|p − c|² / 2r²) )
```

where `n` is trilinear value noise on an 8-cell lattice seeded by `seed.rng`
(the same at every `voxelDim`), and the weights come from `regions`, else
from `dimensions`, else 0.5:

| Zone | From dimensions (illustrative) |
|---|---|
| deep | 0.25 + 0.45·N |
| frontal | 0.2 + 0.65·C |
| occipital | 0.2 + 0.65·O |
| temporal | 0.15 + 0.45·E + 0.3·A |
| parietal | 0.2 + 0.35·O + 0.35·N |

Neuromodulator weights come from `neuromodulators`, else from `dimensions`
(dopamine ← E, O; serotonin ← A, 1−N; acetylcholine ← C, O; GABA ← 1−N, 1−E),
else none. The profile is the weighted mix of the `DEFAULT_PROFILES` entries;
weights summing to ≤ 1 leave the remainder on *Baseline*, above 1 they are
normalised. An explicit `profile` replaces the blend.

## Adapters

`src/personality/adapters.js`:

- `fromWeeksOnFireCharacter(entry)` — a `characters.json` entry → record with
  id `wof.<id>`, `source.ref` `content/characters.json#<id>`, description from
  `role`, `traits` and `tags` copied. If the entry has no
  `personality.dimensions`, they are guessed from `role` + `traits` with a
  small keyword lexicon (each matching line nudges a dimension by ±0.15). A
  `personality` object on the entry may set `dimensions`, `regions`,
  `neuromodulators`, `profile`, `seed`, `volume` or `display` — the
  recommended way for the bible to pin a character's brain.
- `fromJokestersProfile(profile, { profileName, capturedAt })` — reads `name`
  (or `displayName`), `traits`, `style` / `bio` (lexicon input only, not
  stored), and the optional record blocks above. Produces id
  `jk.user.<profileName>`, kind `user_impersonation`. In an import file, tag
  the object `"kind": "jokesters-profile"` (and give `profileName`).
- `recordsFromAnyJson(value)` / `parsePersonalityJson(text)` — the importer:
  dispatches each entry to the right adapter and collects per-entry errors.

## Built-in library

`src/personality/presets/*.json`, listed in `src/personality/library.js`
(`tests/test_personality.js` fails if a file is not listed or does not
validate). Adding one: a preset file plus one import line.

## Tests

`npm test` runs `tests/test_personality.js`: schema rejection cases, the
library, deterministic expansion at every supported dim, atlas-zone weighting,
hotspots, volume round trips (u8 within 1/255, f32 exact) and resampling,
neuromodulator blending, both adapters, and the controller against a stub
renderer (seeding, sustain rate limiting, partner playback following
`setVoxelDim()`).
