// tests/test_render_scale.js
// [Render Scale] How many pixels the canvas gets (src/render-scale.js).
import assert from 'node:assert/strict';
import test from 'node:test';
import { DEFAULT_MAX_PIXEL_RATIO, RENDER_QUALITIES, RenderScale, applyRenderScaleMethods, drawingBufferSize } from '../src/render-scale.js';

/** Drive the governor for `seconds` with frames of `ms(ratio)`; returns the time it ends at. */
function drive(scale, dpr, from, seconds, ms, cost = () => ({})) {
    let t = from;
    while (t < from + seconds * 1000) {
        const ratio = scale.pixelRatio(dpr);
        t += ms(ratio);
        scale.observe(t, dpr, cost(ratio));
    }
    return t;
}

await test('The canvas follows the display density, capped, times the quality', () => {
    const scale = new RenderScale();
    assert.deepEqual([1, 1.5, 2, 3].map((d) => scale.pixelRatio(d)), [1, 1.5, DEFAULT_MAX_PIXEL_RATIO, DEFAULT_MAX_PIXEL_RATIO]);
    assert.equal(scale.pixelRatio(0), 1, 'an unknown density is 1');
    assert.equal(scale.pixelRatio(0.8), 0.8, 'a zoomed-out page does not draw more than the screen has');
    scale.setQuality('low');
    assert.equal(scale.pixelRatio(2), 2 * RENDER_QUALITIES.low);
    assert.throws(() => scale.setQuality(/** @type {any} */ ('ultra')), /quality must be one of auto, high/);
    assert.equal(scale.quality, 'low');

    const saved = globalThis.devicePixelRatio;
    globalThis.devicePixelRatio = 2;
    const canvas = { clientWidth: 480, clientHeight: 360 };
    assert.deepEqual(drawingBufferSize(new RenderScale(), canvas, 8192), { width: 960, height: 720 });
    assert.deepEqual(drawingBufferSize(new RenderScale(), canvas, 480), { width: 480, height: 360 }, 'never past the device limit');
    globalThis.devicePixelRatio = saved;
});

await test('Auto gives up pixels while drawing is slow, not below one per CSS pixel, and gets them back', () => {
    const scale = new RenderScale();
    // Cost proportional to the pixels: 40 ms at 2×, 10 ms at 1×.
    let heavy = 40;
    const frame = (/** @type {number} */ r) => Math.max(1000 / 60, heavy * r * r / 4);
    let t = drive(scale, 2, 0, 20, frame);
    const settled = scale.pixelRatio(2);
    assert.ok(settled < 2 && settled >= 1, `lowered to ${settled}`);
    assert.ok(frame(settled) < 21, 'to where frames are in budget');
    heavy = 5;
    t = drive(scale, 2, t, 120, frame, (r) => ({ drawMs: heavy * r * r / 4 }));
    assert.equal(scale.pixelRatio(2), 2, 'and back once there is headroom');

    heavy = 400;
    drive(scale, 2, t, 60, frame);
    assert.equal(scale.pixelRatio(2), 1);
});

await test('It does not hunt, and leaves alone what pixels cannot fix', () => {
    const scale = new RenderScale();
    const seen = new Set();
    // Without a GPU time it has to try; after a step up that failed it waits longer each time.
    let t = 0, last = 0, changes = 0;
    for (let i = 0; i < 6000; i++) {
        const r = scale.pixelRatio(2);
        if (r !== last) { changes++; last = r; }
        t += Math.max(1000 / 60, 30 * r * r / 4);
        scale.observe(t, 2);
        seen.add(r);
    }
    assert.ok(t > 100_000 && changes <= 12, `${changes} changes in ${Math.round(t / 1000)} s`);

    const cpu = new RenderScale();
    drive(cpu, 2, 0, 20, () => 60, () => ({ cpuMs: 58 }));
    assert.equal(cpu.pixelRatio(2), 2, 'a slow CPU field step');
    drive(cpu, 2, 20_000, 20, () => 60, () => ({ drawMs: 2 }));
    assert.equal(cpu.pixelRatio(2), 2, 'a slow compute pass');

    const hidden = new RenderScale();
    hidden.observe(0, 2);
    for (let i = 1; i <= 20; i++) hidden.observe(i * 600_000, 2);
    assert.equal(hidden.pixelRatio(2), 2, 'a hidden tab is not a slow frame');

    const fixed = new RenderScale();
    fixed.setQuality('high');
    drive(fixed, 2, 0, 20, () => 200);
    assert.equal(fixed.pixelRatio(2), 2, 'a chosen quality is kept');
});

await test('cognitiveLoad has no part in it', () => {
    class Renderer { renderScale = new RenderScale(); params = { cognitiveLoad: 1 }; }
    applyRenderScaleMethods(Renderer);
    const r = /** @type {any} */ (new Renderer());
    assert.deepEqual(drawingBufferSize(r.renderScale, { clientWidth: 100, clientHeight: 50 }, 4096), { width: 100, height: 50 });
    r.setRenderQuality('medium');
    assert.equal(r.getRenderScaleState().quality, 'medium');
});
