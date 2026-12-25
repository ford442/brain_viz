// tests/test_render_health.js
// RenderHealth (src/render-watchdog.js): a renderer that initialised but never
// draws must be reported; a hidden tab or a stopped loop must not be.
// The module imports DOM-free helpers only at call time, so it loads in Node.
import assert from 'node:assert/strict';
import test from 'node:test';
import { RenderHealth, STARTUP_BUDGET_MS, STALL_BUDGET_MS } from '../src/render-watchdog.js';

const live = { visible: true, active: true };

// 1. Never draws: 'starting' until the startup budget, then 'stalled'.
await test('Never draws: \'starting\' until the startup budget, then \'stalled\'', async () => {
    const h = new RenderHealth();
    assert.equal(h.tick(STARTUP_BUDGET_MS - 1, { frames: 0, ...live }), 'starting');
    assert.equal(h.tick(1, { frames: 0, ...live }), 'stalled');
});
// 2. Frames flowing stay ok however long it runs.
await test('Frames flowing stay ok however long it runs', async () => {
    const h = new RenderHealth();
    for (let i = 1; i <= 100; i++) assert.equal(h.tick(1000, { frames: i * 60, ...live }), 'ok');
});
// 3. Flowed then froze: stalled after the (shorter) stall budget, recovers on a new frame.
await test('Flowed then froze: stalled after the (shorter) stall budget, recovers on a new frame', async () => {
    const h = new RenderHealth();
    assert.equal(h.tick(500, { frames: 3, ...live }), 'ok');
    assert.equal(h.tick(STALL_BUDGET_MS - 1, { frames: 3, ...live }), 'ok');
    assert.equal(h.tick(1, { frames: 3, ...live }), 'stalled');
    assert.equal(h.tick(500, { frames: 4, ...live }), 'ok');
});
// 4. A hidden tab (rAF paused) or an inactive loop (not started, context lost) never accrues time.
await test('A hidden tab (rAF paused) or an inactive loop (not started, context lost) never accrues time', async () => {
    const h = new RenderHealth();
    for (let i = 0; i < 100; i++) h.tick(10_000, { frames: 0, visible: false, active: true });
    for (let i = 0; i < 100; i++) h.tick(10_000, { frames: 0, visible: true, active: false });
    assert.equal(h.state, 'starting');
});
