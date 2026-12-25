// tests/test_routine_clock.js
// [Neuro-Weaver] RoutinePlayer's routine clock (player.after) and its WebGPU
// device-loss halt. Headless: a mock renderer, a hand-driven clock, no rAF loop.
import assert from 'node:assert/strict';
import test from 'node:test';

let now = 0;
globalThis.performance = /** @type {any} */ ({ now: () => now });
globalThis.requestAnimationFrame = /** @type {any} */ (() => 0); // tick() is driven by hand below
globalThis.cancelAnimationFrame = () => {};
globalThis.window = /** @type {any} */ ({});

const { RoutinePlayer } = await import('../src/routine-player.js');
const { createFrameStepper, FRAME_SECONDS } = await import('../src/frame-stepper.js');

function makeRenderer() {
    return {
        backendType: 'webgpu',
        // A live GPUDevice: `lost` is a Promise that has not settled. It is
        // always truthy, so it must never be read as "the device is lost".
        device: { lost: new Promise(() => {}) },
        isContextLost: false,
        isDestroyed: false,
        isRunning: true,
        params: { amplitude: 0.5 },
        setParams(p) { Object.assign(this.params, p); },
    };
}

/** Advance the hand-driven clock by `sec` in 50 ms ticks. */
function advance(player, sec) {
    for (let t = 0; t < sec - 1e-9; t += 0.05) {
        now += 50;
        player.tick();
    }
}

// A long marker keeps the routine alive while tasks run.
const ROUTINE = [{ time: 0, type: 'marker' }, { time: 10, type: 'marker' }];

// 1. A live device (unsettled `lost` Promise) keeps playing.
await test('A live device (unsettled `lost` Promise) keeps playing', async () => {
    const player = new RoutinePlayer(/** @type {any} */ (makeRenderer()));
    player.routine = ROUTINE.slice();
    player.play();
    advance(player, 0.5);
    assert.equal(player.isPlaying, true, 'a pending device.lost Promise must not halt the routine');
    assert.ok(player.currentTime > 0.4, 'routine time must advance');
});

// 2. isContextLost (set by handleDeviceLost) halts it.
await test('isContextLost (set by handleDeviceLost) halts it', async () => {
    const renderer = makeRenderer();
    const player = new RoutinePlayer(/** @type {any} */ (renderer));
    player.routine = ROUTINE.slice();
    player.play();
    advance(player, 0.1);
    renderer.isContextLost = true;
    advance(player, 0.1);
    assert.equal(player.isPlaying, false, 'isContextLost must halt the routine');
});

// 3. after() runs on routine time: it waits through a pause.
await test('after() runs on routine time: it waits through a pause', async () => {
    const player = new RoutinePlayer(/** @type {any} */ (makeRenderer()));
    player.routine = ROUTINE.slice();
    player.play();
    let fired = 0;
    player.after(0.3, () => fired++);
    advance(player, 0.1);
    player.pause();
    now += 5000; // 5 s of wall-clock time while paused
    player.resume();
    assert.equal(fired, 0, 'a routine-clock task must not fire during a pause');
    advance(player, 0.3);
    assert.equal(fired, 1, 'the task fires once its routine-time delay has elapsed');
});

// 3b. pause() records lastPauseTime (the transport's Play button resumes only when it is
// set — it was never set, so "pause, then play" restarted the routine from 0); resume()
// and stop() clear it, and a resume continues from the paused position.
await test('pause() records lastPauseTime (the transport\'s Play button resumes only when it is set — it was never set, so "pause, then play" restarted the routine from 0); resume()', async () => {
    const player = new RoutinePlayer(/** @type {any} */ (makeRenderer()));
    player.routine = ROUTINE.slice();
    player.play();
    advance(player, 0.5);
    const pausedAt = player.elapsedTime;
    assert.ok(pausedAt > 0.4, 'the routine clock advanced');
    assert.equal(player.lastPauseTime, 0, 'not paused yet');
    player.pause();
    assert.ok(player.lastPauseTime > 0, 'pause() must set lastPauseTime so the transport can tell "paused" from "stopped"');
    now += 3000;
    player.resume();
    assert.equal(player.lastPauseTime, 0, 'resume() clears it');
    assert.ok(player.elapsedTime >= pausedAt, 'resume() continues from the paused position, not from 0');
    player.pause();
    player.stop();
    assert.equal(player.lastPauseTime, 0, 'stop() clears it');
});

// 4. stop() drops ordinary tasks but flushes cleanup tasks.
await test('stop() drops ordinary tasks but flushes cleanup tasks', async () => {
    const player = new RoutinePlayer(/** @type {any} */ (makeRenderer()));
    player.routine = ROUTINE.slice();
    player.play();
    let effect = 0;
    let restored = 0;
    player.after(1, () => effect++);
    player.after(1, () => restored++, { cleanup: true });
    player.stop();
    assert.equal(effect, 0, 'stop() cancels an ordinary task');
    assert.equal(restored, 1, 'stop() runs a cleanup task so restore effects never stick');
    assert.equal(player.activeTasks.length, 0);
});

await test('a held clock moves only when stepped, by exactly the step, then resumes from now', async () => {
    const renderer = { ...makeRenderer(), backendType: 'webgl', device: undefined, frameHeld: false, frameHandle: 7, framesRendered: 0, renderFrame() { this.framesRendered++; }, renders: 0, render() { this.renders++; } };
    const player = new RoutinePlayer(/** @type {any} */ (renderer));
    const frames = createFrameStepper(/** @type {any} */ (renderer), player);
    await assert.rejects(frames.step(1), /hold/);

    frames.hold();
    player.routine = ROUTINE.slice();
    now += 5000; // wall time passes…
    player.play();
    assert.equal(player.elapsedTime, 0, '…and a held routine does not see it');
    let fired = 0;
    player.after(10 * FRAME_SECONDS, () => fired++);

    assert.equal(await frames.step(9), 9, 'one rendered frame per step');
    assert.ok(Math.abs(player.elapsedTime - 9 * FRAME_SECONDS) < 1e-12);
    assert.equal(fired, 0);
    await frames.step(2);
    assert.equal(fired, 1, 'routine-clock tasks run on stepped time');

    player.pause();
    const pausedAt = player.elapsedTime;
    await frames.step(5);
    assert.equal(player.elapsedTime, pausedAt, 'stepping does not move a paused routine');
    player.resume();
    await frames.step(1, 0.5);
    assert.ok(Math.abs(player.elapsedTime - pausedAt - 0.5) < 1e-12, 'an explicit dt is exact: no stall compensation');

    now += 60_000;
    frames.release();
    assert.equal(renderer.frameHeld, false);
    assert.equal(renderer.renders, 1, 'release() restarts the render loop');
    now += 20;
    player.tick();
    assert.ok(Math.abs(player.elapsedTime - pausedAt - 0.52) < 1e-9, 'the held interval is not caught up');
    player.stop();
});

await test('start() on a held renderer, as after a context restore, draws nothing', async () => {
    const { BrainRendererWebGL } = await import('../src/brain-renderer-webgl.js');
    const { BrainRenderer } = await import('../src/brain-renderer.js');
    for (const Backend of [BrainRendererWebGL, BrainRenderer]) {
        for (const [frameHeld, expected] of [[true, 0], [false, 1]]) {
            let drawn = 0;
            const renderer = { frameHeld, device: {}, render: () => { drawn++; } };
            Backend.prototype.start.call(/** @type {any} */ (renderer));
            assert.equal(drawn, expected, `${Backend.name} frameHeld=${frameHeld}`);
        }
    }
});
