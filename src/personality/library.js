// @ts-check
// [Personality] The built-in personality library (./presets/*.json).
// Adding one = add presets/<id>.json and one import line below;
// tests/test_personality.js fails if a preset file is not listed here or does
// not validate. Schema: docs/personality.md.
import jkSampleImpersonation from './presets/jk-sample-impersonation.json' with { type: 'json' };
import nwQuietObserver from './presets/nw-quiet-observer.json' with { type: 'json' };
import wofLillith from './presets/wof-lillith.json' with { type: 'json' };
import wofMadelin from './presets/wof-madelin.json' with { type: 'json' };
import wofPizzaGuy from './presets/wof-pizza-guy.json' with { type: 'json' };
import wofRileySmith from './presets/wof-riley-smith.json' with { type: 'json' };
import wofRubella from './presets/wof-rubella.json' with { type: 'json' };
import { normalizePersonality } from './schema.js';

/** Raw preset JSON, in display order. Exported for the "every file is listed" test. */
export const BUILTIN_PERSONALITY_SOURCES = Object.freeze([
    wofLillith,
    wofRubella,
    wofRileySmith,
    wofMadelin,
    wofPizzaGuy,
    jkSampleImpersonation,
    nwQuietObserver,
]);

/** @type {ReadonlyArray<Readonly<import('./schema.js').PersonalityRecord>>} */
export const BUILTIN_PERSONALITIES = Object.freeze(BUILTIN_PERSONALITY_SOURCES.map((src) => normalizePersonality(src)));
