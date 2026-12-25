// tests/test_resolution_governor.js
// The automatic field-resolution step-down (src/resolution-governor.js).
import assert from 'node:assert/strict';
import test from 'node:test';
import { ResolutionGovernor, FRAME_BUDGET_MS } from '../src/resolution-governor.js';

/** Run `seconds` of frames at `ms` per frame; returns the first verdict. */
function run(governor, state, ms, seconds, clock) {
    const end = clock.now + seconds * 1000;
    while (clock.now < end) {
        clock.now += typeof ms === 'function' ? ms() : ms;
        clock.frames = (clock.frames ?? 0) + 1;
        const next = governor.observe(clock.now, { frames: clock.frames, ...state });
        if (next !== null) return next;
    }
    return null;
}

// Sustained stutter steps down one level at a time, to the 32³ floor.
await test('Sustained stutter steps down one level at a time, to the 32³ floor', async () => {
    const g = new ResolutionGovernor(); const clock = { now: 0 };
    assert.equal(run(g, { dim: 64 }, 40, 10, clock), 48);
    assert.equal(run(g, { dim: 48 }, 40, 10, clock), 32);
    assert.equal(run(g, { dim: 32 }, 400, 30, clock), null);
});
// A healthy display, and one bad spike or a few dropped frames, change nothing.
await test('A healthy display, and one bad spike or a few dropped frames, change nothing', async () => {
    const g = new ResolutionGovernor(); const clock = { now: 0 };
    assert.equal(run(g, { dim: 64 }, 1000 / 60, 10, clock), null);
    let i = 0;
    assert.equal(run(g, { dim: 64 }, () => (i++ % 20 === 0 ? 60 : 1000 / 60), 20, clock), null);
    // One long hitch blows one window, not two in a row.
    assert.equal(run(g, { dim: 64 }, () => (i++ === 600 ? 1500 : 1000 / 60), 30, clock), null);
    assert.ok(FRAME_BUDGET_MS > 1000 / 60);
});
// Choosing the resolution again after it was lowered keeps it.
await test('Choosing the resolution again after it was lowered keeps it', async () => {
    const g = new ResolutionGovernor(); const clock = { now: 0 };
    assert.equal(run(g, { dim: 64 }, 40, 10, clock), 48);
    g.observe(clock.now, { dim: 48, frames: clock.frames });
    assert.equal(run(g, { dim: 64 }, 40, 30, clock), null);
});
// Animation frames at 60 Hz while the renderer draws two a second is a stutter.
await test('Animation frames at 60 Hz while the renderer draws two a second is a stutter', async () => {
    const g = new ResolutionGovernor();
    let verdict = null;
    for (let t = 0; t < 12_000 && verdict === null; t += 1000 / 60) verdict = g.observe(t, { dim: 64, frames: Math.floor(t / 500) });
    assert.equal(verdict, 48);
});
// Only dims the adapter supports; an idle GPU means the field is not the cause; off means off.
await test('Only dims the adapter supports; an idle GPU means the field is not the cause; off means off', async () => {
    const clock = { now: 0 };
    assert.equal(run(new ResolutionGovernor(), { dim: 64, supported: [32, 64] }, 40, 10, clock), 32);
    assert.equal(run(new ResolutionGovernor(), { dim: 64, gpuMs: 2 }, 33.4, 10, clock), null);
    assert.equal(run(new ResolutionGovernor(), { dim: 64, gpuMs: 30 }, 33.4, 10, clock), 48);
    const off = new ResolutionGovernor(); off.enabled = false;
    assert.equal(run(off, { dim: 64 }, 40, 10, clock), null);
});
// Coming back from a hidden tab (reset) is not a slow frame.
await test('Coming back from a hidden tab (reset) is not a slow frame', async () => {
    const g = new ResolutionGovernor(); const clock = { now: 0 };
    run(g, { dim: 64 }, 16.7, 3, clock);
    clock.now += 600_000; g.reset();
    assert.equal(run(g, { dim: 64 }, 16.7, 10, clock), null);
});
