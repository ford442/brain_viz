// tests/test_routine_engine.js
// [Neuro-Weaver] Routine engine correctness: the regressions behind the
// handler-registry / phenomenon-preset rework, plus the validators that keep
// routine data honest (no duplicate types or hotkeys, no unknown types, no
// lerps of params the renderer does not have, no uniforms nothing reads).
// Headless: a fake renderer, a hand-driven clock, no rAF loop.
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => readFileSync(join(ROOT, rel), 'utf8');

let now = 0;
globalThis.performance = /** @type {any} */ ({ now: () => now });
globalThis.requestAnimationFrame = /** @type {any} */ (() => 0); // tick() is driven by hand
globalThis.cancelAnimationFrame = () => {};
globalThis.window = /** @type {any} */ ({});

const { RoutinePlayer } = await import('../src/routine-player.js');
const { DEFAULT_RENDERER_PARAMS, createDefaultRendererParams } = await import('../src/renderer-params.js');
const { listKnownEventTypes, createDefaultHandlers } = await import('../src/routine-handlers.js');
const { EVENT_ALIASES, INTEGRATION_EVENT_TYPES } = await import('../src/routine-registry.js');
const { MINI_ROUTINES, mergeMiniRoutines } = await import('../src/mini-routines.js');
const { PHENOMENON_PRESETS } = await import('../src/phenomena/index.js');
const { validatePhenomenon, EASING_NAMES, NON_RENDERER_LERP_KEYS } = await import('../src/phenomena/schema.js');
const { validateRoutine } = await import('../src/nwroutine-format.js');
const { RENDER_UNIFORM_LAYOUT, COMPUTE_UNIFORM_LAYOUT } = await import('../src/shaders/uniform-layout.js');

const PARAM_KEYS = new Set(Object.keys(DEFAULT_RENDERER_PARAMS));
const LERPABLE = new Set([...PARAM_KEYS, ...NON_RENDERER_LERP_KEYS]);
const EASES = new Set(EASING_NAMES);
const KNOWN_TYPES = new Set(listKnownEventTypes());

/** Run `fn` with console.log/warn/error captured; returns what was printed. */
function quiet(fn) {
    const out = { log: [], warn: [], error: [] };
    const saved = { log: console.log, warn: console.warn, error: console.error };
    for (const k of /** @type {const} */ (['log', 'warn', 'error'])) console[k] = (...a) => out[k].push(a.map(String).join(' '));
    try { fn(); } finally { Object.assign(console, saved); }
    return out;
}

/**
 * A WebGPU-shaped renderer with the real default params. Any method the
 * fake does not define is a no-op, so every handler can run headless.
 */
function makeRenderer() {
    const base = {
        backendType: 'webgpu',
        // A live GPUDevice: `lost` is a Promise that has not settled. It is
        // always truthy, so it must never be read as "the device is lost".
        device: { lost: new Promise(() => {}) },
        isContextLost: false,
        isDestroyed: false,
        isRunning: true,
        simListeners: new Set(),
        targetRotation: { x: 0, y: 0 },
        targetZoom: 4,
        params: createDefaultRendererParams(),
        // An object, not the Proxy's catch-all function, so injectAIStimulus
        // runs its blob path instead of calling a method on a function.
        synaptixEngine: { setTensorData() {} },
        /** Every param key ever written through setParams. */
        written: new Set(),
        setParams(p) {
            for (const k of Object.keys(p)) this.written.add(k);
            Object.assign(this.params, p);
        },
    };
    return new Proxy(base, {
        get(target, prop) {
            if (prop in target) return target[prop];
            if (typeof prop === 'symbol' || prop === 'then') return undefined;
            return () => undefined;
        },
    });
}

/** Advance the player by `sec` in 50 ms ticks, as the renderer's simulation clock does. */
function advance(player, sec) {
    for (let t = 0; t < sec - 1e-9; t += 0.05) {
        now += 50;
        for (const step of [...player.renderer.simListeners]) step(0.05);
    }
}

/** A player mid-routine (a long marker keeps it alive while tasks run). */
function playingPlayer(renderer = makeRenderer()) {
    const player = new RoutinePlayer(/** @type {any} */ (renderer));
    player.routine = [{ time: 0, type: 'marker' }, { time: 600, type: 'marker' }];
    quiet(() => player.play());
    return player;
}

// --- 1. P0: a pending device.lost Promise is not "lost" ---------------------
await test('P0: a pending device.lost Promise is not "lost"', async () => {
    const player = playingPlayer();
    quiet(() => advance(player, 0.5));
    assert.equal(player.isPlaying, true, 'a pending device.lost Promise must not halt the routine');
    assert.equal(player.checkGracefulDegradation(), false);
});

// --- 2. heavyMetal (and every uniform-fed param) reaches the GPU ------------
await test('heavyMetal (and every uniform-fed param) reaches the GPU', async () => {
    assert.equal(DEFAULT_RENDERER_PARAMS.heavyMetal, 0, 'heavyMetal must have a default');
    for (const file of ['src/brain-renderer.js', 'src/brain-renderer-webgl.js']) {
        assert.match(read(file), /this\.params = createDefaultRendererParams\(\)/, `${file} must take its params from src/renderer-params.js`);
    }
    // Uniforms the CPU fills from somewhere other than renderer.params.
    const DERIVED_RENDER = new Set(['mvpMatrix', 'modelMatrix', 'time', 'slicePlane', 'lightDir', 'zoom', 'synaptiXActive',
        'tmsCenter', 'lesionCenter', 'voxelDim', 'pixelRatio', 'brickLatticeOrigin', 'brickWeight', 'brickLatticeDim', 'brickDim',
        'brickFineSteps', 'lodLoad', 'patchAxis', 'patchBlend', 'patchCosInner', 'patchCosOuter', 'regionHighlight']);
    for (const { name } of RENDER_UNIFORM_LAYOUT) {
        if (DERIVED_RENDER.has(name)) continue;
        assert.ok(Number.isFinite(DEFAULT_RENDERER_PARAMS[name]), `render uniform ${name} needs a finite default in DEFAULT_RENDERER_PARAMS (else it uploads NaN)`);
    }
    // Every compute field is written (pad2/pad3 are named alignment filler).
    const writer = read('src/wasm-engine.js');
    for (const { name } of COMPUTE_UNIFORM_LAYOUT) {
        if (name === 'pad2' || name === 'pad3') continue;
        assert.ok(writer.includes(`'${name}'`), `compute field ${name} is not written by writeTensorParams() in src/wasm-engine.js`);
    }
    // RendererParams (src/types.js) documents exactly the default keys.
    const types = read('src/types.js');
    const block = types.slice(types.indexOf('@typedef {Object} RendererParams'));
    const documented = [...block.slice(0, block.indexOf('*/')).matchAll(/@property \{[^}]*\} \[?(\w+)/g)].map((m) => m[1]);
    assert.deepEqual([...documented].sort(), [...PARAM_KEYS].sort(), 'RendererParams in src/types.js must list exactly DEFAULT_RENDERER_PARAMS');
});

// --- 3. Delayed lerps read their start value when the delay ends ------------
await test('Delayed lerps read their start value when the delay ends', async () => {
    const renderer = makeRenderer();
    const player = playingPlayer(renderer);
    // sparkle: respiration rewrites flowSpeed/amplitude/ambientLight every tick.
    renderer.params.sparkle = 0;
    quiet(() => {
        player.startLerp({ key: 'sparkle', value: 1, duration: 1 });
        player.startLerp({ key: 'sparkle', value: 0, duration: 1, delay: 1 }); // fade back
    });
    quiet(() => advance(player, 0.5));
    assert.ok(renderer.params.sparkle > 0.4, `the attack must not be cancelled by a delayed lerp (got ${renderer.params.sparkle})`);
    quiet(() => advance(player, 0.55));
    assert.ok(renderer.params.sparkle > 0.9, `the fade back must start from the attack's end value (got ${renderer.params.sparkle})`);
    quiet(() => advance(player, 1.1));
    assert.ok(renderer.params.sparkle < 0.05, `the fade back must finish (got ${renderer.params.sparkle})`);
});

// --- 4. Durations are seconds -------------------------------------------------
await test('Durations are seconds', async () => {
    const player = playingPlayer();
    quiet(() => player.executeEvent({ type: 'spatial_memory_retrieval' }));
    const lerp = player.activeLerps.find((l) => l.key === 'spatialMemory');
    assert.ok(lerp, 'spatial_memory_retrieval lerps spatialMemory');
    // 3 s default: a 20% attack, then an 80% release (was `|| 3000`: a 600 s attack).
    assert.ok(Math.abs(lerp.duration - 0.6) < 1e-9, `attack is 0.6 s of a 3 s default (got ${lerp.duration})`);
    quiet(() => advance(player, 3.2));
    assert.equal(player.activeLerps.some((l) => l.key === 'spatialMemory'), false, 'the whole effect ends within 3 s');
});

// --- 5. One handler per type --------------------------------------------------
await test('One handler per type', async () => {
    const player = playingPlayer();
    assert.throws(() => player.registerHandler('stimulus', () => {}), /stimulus/, 'registering a built-in type again must throw');
    assert.throws(() => player.registerHandler('endorphin_rush', () => {}), /alias/, 'registering an alias must throw');
    player.registerHandler('custom_host_event', () => {});
    assert.throws(() => player.registerHandler('custom_host_event', () => {}), 'registering a type twice must throw');
    for (const [alias, target] of Object.entries(EVENT_ALIASES)) {
        const type = typeof target === 'string' ? target : target.type;
        assert.ok(player.handlers.has(type), `alias ${alias} → ${type}: target has no handler`);
        assert.ok(!player.handlers.has(alias), `alias ${alias} must not also have a handler`);
    }
    // Runtime registerHandler() calls in src/ register integration types only.
    const offenders = [];
    for (const file of walk('src')) {
        for (const m of read(file).matchAll(/\.registerHandler\(\s*['"]([^'"]+)['"]/g)) {
            if (!INTEGRATION_EVENT_TYPES.has(m[1])) offenders.push(`${file}: ${m[1]}`);
        }
    }
    assert.deepEqual(offenders, [], 'registerHandler() outside INTEGRATION_EVENT_TYPES (add the handler to src/routine-handlers/ instead)');
});

// --- 6. Aliases resolve silently; unknown types warn once ---------------------
await test('Aliases resolve silently; unknown types warn once', async () => {
    const player = playingPlayer();
    const printed = quiet(() => {
        player.executeEvent({ type: 'neuromod_adrenaline', intensity: 1, duration: 1 });
        player.executeEvent({ type: 'respiration', rate: 1.5 });
        player.executeEvent({ type: 'no_such_event' });
        player.executeEvent({ type: 'no_such_event' });
    });
    const unhandled = printed.warn.filter((w) => w.includes('Unhandled event type'));
    assert.equal(unhandled.length, 1, `exactly one warning for the unknown type, got: ${unhandled.join(' | ')}`);
    assert.match(unhandled[0], /no_such_event/);
});

// --- 7. scheduleEvents never touches the routine; loops replay clean ---------
await test('scheduleEvents never touches the routine; loops replay clean', async () => {
    const player = new RoutinePlayer(/** @type {any} */ (makeRenderer()));
    const routine = [
        { time: 0, type: 'sleep_deprivation', intensity: 1, duration: 3 },
        { time: 0, type: 'circadian_rhythm', duration: 2 },
        { time: 0, type: 'sensory_overload', intensity: 1, duration: 2 },
        { time: 1, type: 'marker' },
    ];
    quiet(() => { player.loadRoutine(routine, true); player.play(); });
    const loaded = JSON.stringify(player.routine);
    quiet(() => advance(player, 12));
    assert.equal(JSON.stringify(player.routine), loaded, 'handlers must not insert events into player.routine');
    quiet(() => player.stop());
    assert.equal(player.activeTasks.length, 0, 'stop() drops scheduled events');

    // No source edits the loaded routine in place.
    const inPlace = [];
    for (const file of walk('src')) {
        if (/\b(player|this\.player|routinePlayer)\.routine\s*(=(?!=)|\.(push|splice|unshift|sort)\()/.test(read(file))) inPlace.push(file);
    }
    assert.deepEqual(inPlace, [], 'edit player.routine in place → use player.scheduleEvents() / player.after()');
});

// --- 8. processTasks is re-entrant -------------------------------------------
await test('processTasks is re-entrant', async () => {
    const player = playingPlayer();
    const order = [];
    player.after(0.1, () => {
        order.push('a');
        player.after(0, () => order.push('c')); // added mid-pass: must survive
    });
    player.after(0.1, () => order.push('b'));
    quiet(() => advance(player, 0.2));
    assert.deepEqual(order, ['a', 'b', 'c'], 'a task scheduled by a task runs on the next pass');

    const ran = [];
    player.after(0.1, () => { ran.push('stop'); quiet(() => player.stop()); });
    player.after(0.1, () => ran.push('after-stop'));
    quiet(() => advance(player, 0.2));
    assert.deepEqual(ran, ['stop'], 'tasks dropped by stop() inside a task must not run');
});

// --- 9. Every handler runs headless and only drives params the renderer has --
await test('Every handler runs headless and only drives params the renderer has', async () => {
    // Control flow, plus the generic setters whose key is data (checked in §11).
    const skip = new Set(['stop', 'pause', 'wait', 'choice', 'call', 'branch', 'lerp', 'param', 'parameter_interpolation']);
    const unknown = [];
    for (const type of KNOWN_TYPES) {
        if (skip.has(type) || INTEGRATION_EVENT_TYPES.has(type)) continue;
        const renderer = makeRenderer();
        const player = playingPlayer(renderer);
        const lerped = new Set();
        const startLerp = player.startLerp.bind(player);
        player.startLerp = (evt) => { if (evt.target !== 'sonification') lerped.add(evt.key); startLerp(evt); };
        const printed = quiet(() => {
            player.executeEvent({ type, intensity: 1, duration: 2, target: 'frontal' });
            advance(player, 20);
        });
        for (const key of [...lerped, ...renderer.written]) {
            if (!LERPABLE.has(key)) unknown.push(`${type} → ${key}`);
        }
        for (const w of printed.warn) {
            if (/unknown param/i.test(w)) unknown.push(`${type}: ${w}`);
        }
        // executeEvent() catches a throwing handler and logs it; a
        // ReferenceError (a helper used without its import) must still fail.
        for (const e of printed.error) unknown.push(`${type} threw: ${e.split('\n')[0]}`);
    }
    assert.deepEqual(unknown, [], 'handlers that throw, or drive params missing from DEFAULT_RENDERER_PARAMS (src/renderer-params.js)');
});

// --- 10. Phenomenon presets are valid, registered, and listed ----------------
await test('Phenomenon presets are valid, registered, and listed', async () => {
    assert.ok(PHENOMENON_PRESETS.length >= 8, 'at least 8 phenomena are presets');
    const files = readdirSync(join(ROOT, 'src/phenomena/presets')).filter((f) => f.endsWith('.json'));
    assert.equal(files.length, PHENOMENON_PRESETS.length, 'every src/phenomena/presets/*.json file is imported in src/phenomena/index.js');
    const handlers = createDefaultHandlers(playingPlayer());
    for (const preset of PHENOMENON_PRESETS) {
        const { errors } = validatePhenomenon(preset, { knownParams: PARAM_KEYS });
        assert.deepEqual(errors, [], `preset ${preset.id}`);
        assert.ok(files.includes(`${preset.id}.json`), `preset ${preset.id} lives in presets/${preset.id}.json`);
        assert.ok(handlers.has(preset.id), `preset ${preset.id} is registered as an event type`);
    }
    // Schema rejects the mistakes it exists for.
    const bad = validatePhenomenon({ id: 'x', envelopes: [{ param: 'pathwayWidth', to: 1, ease: 'easeInOutSine' }] }, { knownParams: PARAM_KEYS });
    assert.ok(bad.errors.some((e) => e.includes('pathwayWidth')), 'unknown param is rejected');
    assert.ok(bad.errors.some((e) => e.includes('easeInOutSine')), 'unknown ease is rejected');
    // Inline phenomenon events are validated on import.
    const inline = validateRoutine([{ time: 0, type: 'phenomenon', envelopes: [{ param: 'synapticDensity', to: 1 }] }]);
    assert.equal(inline.valid, false, 'an inline phenomenon lerping a missing param is rejected');
    assert.equal(validateRoutine([{ time: 0, type: 'phenomenon', id: 'dopamine' }]).valid, true);
    assert.equal(validateRoutine([{ time: 0, type: 'phenomenon', id: 'nope' }]).valid, false);

    // A preset plays like the handler it replaced: attack, then release to rest.
    const renderer = makeRenderer();
    const player = playingPlayer(renderer);
    quiet(() => player.executeEvent({ type: 'phenomenon', id: 'x', envelopes: [{ param: 'sparkle', to: { scale: 2 }, attack: 0.5, release: 0.5, rest: 0 }], intensity: 1, duration: 2 }));
    quiet(() => advance(player, 1.0));
    assert.ok(Math.abs(renderer.params.sparkle - 2) < 0.05, `attack reaches 2·intensity (got ${renderer.params.sparkle})`);
    quiet(() => advance(player, 1.1));
    assert.ok(Math.abs(renderer.params.sparkle) < 0.05, `release returns to rest (got ${renderer.params.sparkle})`);
});

// --- 11. Mini-routines: unique keys, known types, real params, valid eases ---
await test('Mini-routines: unique keys, known types, real params, valid eases', async () => {
    assert.throws(() => mergeMiniRoutines({ a: [] }, { a: [] }), /Duplicate/, 'a key defined in two parts throws');
    // Within a part, keys are object-literal properties, so eslint's
    // no-dupe-keys (eslint:recommended) catches a repeat; across parts,
    // mergeMiniRoutines() throws. Neither sees an assignment, so there are none.
    for (const file of walk('src')) {
        assert.ok(!/MINI_ROUTINES\w*\[[^\]]+\]\s*=(?!=)/.test(read(file)), `${file} assigns into MINI_ROUTINES — add the routine to an object literal in src/mini-routines/`);
        if (file.startsWith('src/mini-routines')) assert.ok(!/no-dupe-keys/.test(read(file)), `${file} disables no-dupe-keys`);
    }

    const problems = [];
    const check = (where, evt) => {
        if (!KNOWN_TYPES.has(evt.type)) problems.push(`${where}: unknown type ${evt.type}`);
        if (evt.ease !== undefined && !EASES.has(evt.ease)) problems.push(`${where}: unknown ease ${evt.ease}`);
        if ((evt.type === 'lerp' || evt.type === 'param') && !LERPABLE.has(evt.key)) problems.push(`${where}: ${evt.type} of unknown param ${evt.key}`);
        if (evt.type === 'parameter_interpolation' && !LERPABLE.has(evt.targetParam)) problems.push(`${where}: unknown param ${evt.targetParam}`);
        if (evt.type === 'binaural' && evt.targetWave !== undefined) problems.push(`${where}: binaural takes targetBrainwave, not targetWave`);
        for (const key of ['routine', 'branch', 'trueBranch', 'falseBranch']) {
            if (typeof evt[key] === 'string' && (evt.type === 'call' || key !== 'routine') && !(evt[key] in MINI_ROUTINES)) problems.push(`${where}: ${key} → missing sub-routine ${evt[key]}`);
        }
    };
    for (const [key, routine] of Object.entries(MINI_ROUTINES)) routine.forEach((evt, i) => check(`MINI_ROUTINES[${JSON.stringify(key)}][${i}]`, evt));
    for (const file of readdirSync(join(ROOT, 'public/routines')).filter((f) => f.endsWith('.json'))) {
        const data = JSON.parse(read(`public/routines/${file}`));
        const events = Array.isArray(data) ? data : data.routine || [];
        events.forEach((evt, i) => {
            if (evt.ease !== undefined && !EASES.has(evt.ease)) problems.push(`public/routines/${file}[${i}]: unknown ease ${evt.ease}`);
            if (evt.type === 'lerp' && !LERPABLE.has(evt.key)) problems.push(`public/routines/${file}[${i}]: lerp of unknown param ${evt.key}`);
        });
    }
    assert.deepEqual(problems, [], 'mini-routine / routine data problems');
});

// --- 12. Render uniforms are read by a shader ---------------------------------
await test('Render uniforms are read by a shader', async () => {
    // Uploaded but not read by any WGSL, on purpose. Each needs a reason.
    const UNREAD_RENDER_UNIFORMS = {
        altitude: 'Input to updateAltitudeState() (src/brain-renderer/stimulus.js), which derives oxygenLevel and the field\'s hypoxia params on the CPU.',
        oxygenLevel: 'Derived from altitude on the CPU; shown in the UI. No render shader tints by it yet.',
        metabolicRate: 'Also a TensorParams field — the compute field (field-step.js) reads that copy.',
        mitochondrialFunction: 'As metabolicRate.',
        synaptiXActive: 'As metabolicRate.',
        lodLoad: '[Clipmap] budget governor telemetry, read on the CPU (src/clipmap/); uploaded for debug captures.',
    };
    const shaderDir = join(ROOT, 'src/shaders');
    let wgsl = '';
    for (const file of readdirSync(shaderDir).filter((f) => f.endsWith('.js'))) {
        const mod = await import(join(shaderDir, file));
        for (const value of Object.values(mod)) if (typeof value === 'string') wgsl += value;
    }
    const unread = RENDER_UNIFORM_LAYOUT
        .map(({ name }) => name)
        .filter((name) => !new RegExp(`\\buniforms\\.${name}\\b`).test(wgsl) && !(name in UNREAD_RENDER_UNIFORMS));
    assert.deepEqual(unread, [], 'render uniforms no shader reads (wire them or document them in UNREAD_RENDER_UNIFORMS)');
    for (const name of Object.keys(UNREAD_RENDER_UNIFORMS)) {
        assert.ok(!new RegExp(`\\buniforms\\.${name}\\b`).test(wgsl), `${name} is read now — drop it from UNREAD_RENDER_UNIFORMS`);
    }
});

// --- 13. routine-player.js stays small and free of filler comments ----------
await test('routine-player.js stays small and free of filler comments', async () => {
    const src = read('src/routine-player.js');
    assert.ok(src.split('\n').length < 700, 'src/routine-player.js must stay under 700 lines (move code into src/routine-engine/)');
    for (const file of walk('src')) {
        assert.ok(!/intentional verification comment/i.test(read(file)), `${file}: "verification comment" filler`);
    }
});

// --- 14. Event defaults go through withDefaults() / emitText() ---------------
await test('Event defaults go through withDefaults() / emitText()', async () => {
    // `evt.intensity || 1.0` turned an explicit intensity of 0 into full strength.
    const renderer = makeRenderer();
    const injected = [];
    renderer.injectStimulus = (x, y, z, intensity) => injected.push(intensity);
    const player = playingPlayer(renderer);
    quiet(() => player.executeEvent({ type: 'stimulus', target: 'frontal', intensity: 0 }));
    assert.deepEqual(injected, [0], 'an explicit intensity of 0 must reach the renderer as 0');

    const offenders = [];
    for (const file of walk('src/routine-handlers')) {
        if (file.endsWith('/helpers.js')) continue;
        const src = read(file);
        if (/evt\.intensity\s*\|\|/.test(src)) offenders.push(`${file}: evt.intensity || … (use withDefaults)`);
        if (/if \(evt\.message\)\s*\{?\s*player\.executeEvent\(\{\s*type:\s*'text'/.test(src)) offenders.push(`${file}: inline caption (use emitText)`);
    }
    assert.deepEqual(offenders, [], 'routine handlers hand-roll event defaults');
});


// --- helpers -------------------------------------------------------------------
function walk(dir) {
    const out = [];
    for (const entry of readdirSync(join(ROOT, dir), { withFileTypes: true })) {
        const rel = `${dir}/${entry.name}`;
        if (entry.isDirectory()) out.push(...walk(rel));
        else if (entry.name.endsWith('.js')) out.push(rel);
    }
    return out;
}
