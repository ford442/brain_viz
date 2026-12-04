# Phenomenon presets

A **phenomenon** is a routine effect written as data rather than code. In
practice it means: lerp these renderer params with these envelopes, optionally
stimulate a region, and show a caption. Most of the simulation events added in
PRs #390–#402 (`melatonin`, `gsr_sync`, `hypothermia`, `cellular_apoptosis`, …)
were handler functions that did exactly this. Each handler was 15–40 lines of
`player.startLerp(...)`, and they drifted in four ways:

- a handler was defined twice and the later one silently won;
- a param was misspelled, or the renderer never had it, so the lerp was a silent no-op;
- an ease name didn't exist, so the effect silently ran linear;
- a delayed fade-back cancelled its own attack.

Presets live in `src/phenomena/presets/<id>.json`. The schema is in
`src/phenomena/schema.js` (re-exported by `src/nwroutine-format.js`), and the
player is in `src/phenomena/play.js`.

## Contributor rule

> **A new phenomenon is a preset file, unless it needs a new shader or field
> effect.**
>
> If the effect can be expressed as envelopes over existing params in
> `src/renderer-params.js` (plus an optional stimulus and caption), add a
> JSON file. Do not add a handler.
>
> If it needs something the renderer cannot do yet, add that first: a uniform
> (`src/shaders/uniform-layout.js`), the WGSL that reads it, and its default in
> `src/renderer-params.js`. For a field effect, add it to `docs/tensor-physics.md`
> and the three implementations. Then the phenomenon is still a preset.
>
> Write a handler in `src/routine-handlers/` only when the event needs code: a
> sequence of other events (`player.scheduleEvents`), audio, the camera, branching,
> or reading renderer state.

## Adding one

1. Create `src/phenomena/presets/my_effect.json`. The file name must equal the `id`.
2. Add one line to `src/phenomena/index.js`: `import my_effect from './presets/my_effect.json' with { type: 'json' };`, and add `my_effect` to the array.
3. Run `npm test`. `tests/test_routine_engine.js` validates the file against
   the schema and the real param list. It also checks that every file is imported.

The preset is now an event type: `{ "time": 2, "type": "my_effect", "intensity": 1.2, "duration": 4 }`.
It is also available through the generic form `{ "type": "phenomenon", "id": "my_effect" }`.

## Schema

```jsonc
{
  "id": "dopamine",                    // [a-z][a-z0-9_]*, also the event type
  "description": "…",                  // for humans
  "defaults": { "intensity": 1, "duration": 1 },  // used when the event omits them
  "ease": "sineInOut",                 // attack ease for envelopes without their own
  "releaseEase": "quadOut",            // release ease for envelopes without their own
  "caption": "…",                      // shown (for `duration`) when the event has no `message`
  "stimulus": { "target": "frontal", "intensity": { "scale": 2 } },  // or an array of these
  "envelopes": [
    {
      "param": "flowSpeed",            // a key of DEFAULT_RENDERER_PARAMS, or playbackSpeed
      "from": 0,                       // optional: snap here first
      "to": { "base": 0, "scale": 20 },// value at the end of the attack
      "delay": 0,                      // time before the attack starts
      "attack": 0,                     // 0 = instant; default 1 = the whole duration
      "hold": 0,                       // time at `to` before the release
      "release": 1,                    // needs `rest`
      "rest": 4.0,                     // value at the end of the release
      "ease": "quadIn",                // fixed: beats evt.ease and preset.ease
      "releaseEase": "quadOut"
    }
  ]
}
```

- **Values** (`to`, `rest`, `from`, stimulus `intensity`) are either a
  number or `{ base = 0, scale = 0, min?, max? }`, which evaluates to
  `clamp(base + scale × intensity, min, max)`.
- **Times** (`delay`, `attack`, `hold`, `release`) are either a fraction of
  the event's `duration` (in seconds) or `{ "seconds": n }`.
- **Ease precedence**:
  - attack: `envelope.ease`, then the event's `ease`, then `preset.ease`, then `linear`;
  - release: `envelope.releaseEase`, then the event's `ease`, then `preset.releaseEase`, then `preset.ease`.
- **Valid eases** are the keys of `Easing` in `src/math-utils.js`:
  `linear quadIn quadOut quadInOut cubicIn cubicOut cubicInOut sineIn sineOut sineInOut backOut expoInOut`.
  An unknown name is a validation error, not a silent fallback to linear.
- **The release** is scheduled on the routine clock. It reads its start value
  when it begins, so a long attack is never cut short. It pauses and seeks
  with the routine, and `stop()` cancels it.

## Inline phenomena in `.nwroutine` packages

An imported routine can carry a one-off phenomenon without shipping code:

```json
{ "time": 3, "type": "phenomenon", "intensity": 1, "duration": 4,
  "envelopes": [{ "param": "sparkle", "to": { "scale": 2 }, "attack": 0.25, "release": 0.75, "rest": 0 }] }
```

`validateRoutine()` checks inline envelopes against the same schema and the
same param list. A `phenomenon` event with neither `envelopes` nor a known
`id` is rejected.

## What is not a preset (yet)

The following stay handlers because they need code:

- `cortisol` (flashing);
- `sleep_deprivation`, `sensory_overload`, `myelin_degradation` (ramping glitch sequences);
- `circadian_rhythm`, `dmn` (phase tables);
- `memory_fragmentation` (cumulative);
- the camera, audio and SynaptiX events.

These schedule follow-up events with `player.scheduleEvents()` or
`player.after()`, never by inserting into `player.routine`.
