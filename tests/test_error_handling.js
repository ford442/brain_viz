// tests/test_error_handling.js
// The paths that must end in a message or a recovery, never in a frozen page:
// frame loops that throw, a routine event that throws, a routine that does not
// download, a GPU that keeps dying, feature chunks that do not arrive, and a
// garbage ?renderer=. Headless; the browser side is npm run verify:hardening.
import assert from 'node:assert/strict';
import test from 'node:test';

let now = 0;
globalThis.performance = /** @type {any} */ ({ now: () => now });
globalThis.requestAnimationFrame = /** @type {any} */ (() => 0);
globalThis.cancelAnimationFrame = () => {};
globalThis.window = /** @type {any} */ ({ setTimeout: () => 0, clearTimeout() {} });
const logged = [];
for (const level of ['warn', 'error', 'log']) console[level] = (...args) => { logged.push(args.join(' ')); };

const { FrameGuard } = await import('../src/frame-guard.js');
const { clampCanvasSize } = await import('../src/canvas-size.js');
const { mayAutoRecover, MAX_AUTO_RECOVERIES, RECOVERY_WINDOW_MS } = await import('../src/main-gpu-recovery.js');
const { isBenignError } = await import('../src/error-boundary.js');
const { normalizeRendererName } = await import('../src/brain-renderer-factory.js');
const { loadFeatures, FEATURES } = await import('../src/main-features.js');
const { RoutinePlayer } = await import('../src/routine-player.js');
const { applyRenderLoopMethods, MAX_FRAMES_IN_FLIGHT } = await import('../src/brain-renderer/render-loop.js');

// 1. FrameGuard: a glitch costs one frame; a loop that always fails is given up once.
await test('FrameGuard: a glitch costs one frame; a loop that always fails is given up once', async () => {
    const givenUp = [];
    const guard = new FrameGuard('test', (e) => givenUp.push(e), 3);
    const boom = () => { throw new Error('boom'); };
    assert.equal(guard.run(boom), true);
    assert.equal(guard.run(boom), true);
    assert.equal(guard.run(() => {}), true, 'a good frame resets the streak');
    assert.deepEqual([guard.run(boom), guard.run(boom), guard.run(boom)], [true, true, false]);
    assert.equal(givenUp.length, 1);
    assert.equal(guard.total, 5);
    assert.equal(guard.run(() => {}), true, 'a restart gets a full allowance');
    const badReporter = new FrameGuard('test', () => { throw new Error('reporter'); }, 1);
    assert.equal(badReporter.run(boom), false, 'a throwing reporter does not escape');
});

// 1b. The WebGPU loop waits for a GPU that is behind, but a direct render() always draws:
// checks step the field with render() in a row.
await test('The WebGPU loop waits for a GPU that is behind, but a direct render() always draws', async () => {
    /** @type {Array<() => void>} */
    const pending = [];
    const realRaf = globalThis.requestAnimationFrame;
    globalThis.requestAnimationFrame = /** @type {any} */ ((/** @type {() => void} */ f) => { pending.length = 0; return pending.push(f); });
    const finish = [];
    class Fake {
        isRunning = true;
        frameHandle = null;
        device = { queue: { onSubmittedWorkDone: () => new Promise((r) => { finish.push(r); }) } };
        _inFlight = { device: null, frames: 0, doneAt: 0 };
        _plannedSteps = [];
        drawn = 0;
    }
    applyRenderLoopMethods(Fake);
    const r = /** @type {any} */ (new Fake());
    r.renderFrame = () => { r.drawn++; r._trackSubmittedFrame(); };
    const tick = () => pending.pop()?.();
    r.render();
    for (let i = 0; i < 10; i++) tick();
    assert.equal(r.drawn, MAX_FRAMES_IN_FLIGHT, 'the loop queues no more than the limit');
    finish.shift()(undefined);
    await new Promise((r2) => setImmediate(r2));
    tick();
    assert.equal(r.drawn, MAX_FRAMES_IN_FLIGHT + 1, 'and goes on when the GPU has caught up');
    for (let i = 0; i < 24; i++) r.render();
    assert.equal(r.drawn, MAX_FRAMES_IN_FLIGHT + 25, 'a direct render() is never skipped');
    globalThis.requestAnimationFrame = realRaf;
});

// 2. Drawing-buffer size: never 0, never past the GPU's limit, aspect kept.
assert.deepEqual(clampCanvasSize(1920, 1080, 8192), { width: 1920, height: 1080 });
assert.deepEqual(clampCanvasSize(0, 0, 8192), { width: 1, height: 1 });
assert.deepEqual(clampCanvasSize(16384, 8192, 8192), { width: 8192, height: 4096 });

// 3. Automatic GPU recovery is bounded.
await test('Automatic GPU recovery is bounded', async () => {
    const history = [];
    for (let i = 0; i < MAX_AUTO_RECOVERIES; i++) {
        assert.equal(mayAutoRecover(history, i), true);
        history.push(i);
    }
    assert.equal(mayAutoRecover(history, 100), false);
    assert.equal(mayAutoRecover(history, RECOVERY_WINDOW_MS + 100), true, 'old losses are forgiven');
});

// 4. Which uncaught errors count.
assert.equal(isBenignError(null, 'ResizeObserver loop completed with undelivered notifications.'), true);
assert.equal(isBenignError(null, 'Script error.'), true);
assert.equal(isBenignError(Object.assign(new Error('x'), { name: 'AbortError' })), true);
assert.equal(isBenignError(new TypeError('x is not a function')), false);

// 5. ?renderer= garbage falls back to the default, loudly.
for (const [value, expected] of [['webgl', 'webgl'], [' WebGL2 ', 'webgl'], ['webgpu', 'webgpu'], ['', 'webgpu'], [null, 'webgpu'], ['<img src=x>', 'webgpu'], ['constructor', 'webgpu'], ['__proto__', 'webgpu']]) {
    assert.equal(normalizeRendererName(value), expected, `renderer=${value}`);
}
assert.ok(logged.some((l) => l.includes('Unknown renderer')));

// 6. Features: one failure costs that feature only, dependants still load, and the tab retries it.
await test('Features: one failure costs that feature only, dependants still load, and the tab retries it', async () => {
    assert.equal(new Set(FEATURES.map((f) => f.id)).size, FEATURES.length);
    for (const [i, f] of FEATURES.entries()) for (const dep of f.after ?? []) assert.ok(FEATURES.slice(0, i).some((g) => g.id === dep), `${f.id} is listed before its dependency ${dep}`);

    const button = { onclick: /** @type {any} */ (null), addEventListener(_, fn) { this.onclick = fn; } };
    const toast = { dataset: {}, style: {}, classList: { add() {} }, append() {}, appendChild() {}, remove() {}, setAttribute() {}, addEventListener() {}, querySelector: () => null, querySelectorAll: () => [], prepend() {} };
    globalThis.document = /** @type {any} */ ({ querySelector: (/** @type {string} */ s) => (s.includes('tab-a') ? button : null), getElementById: () => toast, createElement: () => ({ ...toast }), body: toast });
    globalThis.CSS = /** @type {any} */ ({ escape: (/** @type {string} */ s) => s });

    let online = false;
    const order = [];
    const defs = [
        { id: 'a', label: 'A', tab: 'tab-a', load: async () => { if (!online) throw new Error('offline'); return {}; }, setup: () => { order.push('a'); return { a: 1 }; } },
        { id: 'b', label: 'B', after: ['a'], load: async () => ({}), setup: (_m, _c, f) => { order.push(`b:${f.a}`); } },
        { id: 'c', label: 'C', load: async () => ({}), setup: () => { throw new Error('bad setup'); } },
    ];
    const features = /** @type {Record<string, any>} */ ({});
    const { failed } = await loadFeatures(/** @type {any} */ ({}), features, defs);
    assert.deepEqual(failed, ['a', 'c']);
    assert.deepEqual(order, ['b:undefined']);
    assert.equal(features.b, true);
    online = true;
    button.onclick();
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.deepEqual(features.a, { a: 1 }, 'opening the tab retries the download');
});

// 7. A throwing event handler stops the routine, is announced, and does not escape tick().
await test('A throwing event handler stops the routine, is announced, and does not escape tick()', async () => {
    const renderer = { backendType: 'webgl', isRunning: true, params: {}, setParams() {} };
    const player = new RoutinePlayer(/** @type {any} */ (renderer));
    const events = [];
    player.subscribe((e) => events.push(e.type));
    player.routine = [{ time: 0, type: 'marker' }, { time: 10, type: 'marker' }];
    player.play();
    player.advance = () => { throw new Error('handler failed'); };
    now += 16;
    player.tick();
    assert.equal(player.isPlaying, false);
    assert.ok(events.includes('routine_error'));
});

// 8. loadRoutineFromFile rejects instead of playing nothing.
await test('loadRoutineFromFile rejects instead of playing nothing', async () => {
    const player = new RoutinePlayer(/** @type {any} */ ({ params: {}, setParams() {} }));
    const answers = [{ ok: false, status: 404 }, { ok: true, json: async () => ({ not: 'a list' }) }];
    globalThis.fetch = /** @type {any} */ (async () => answers.shift());
    await assert.rejects(player.loadRoutineFromFile('x.json'), /HTTP 404/);
    await assert.rejects(player.loadRoutineFromFile('x.json'), /not a routine/);
});
