// tests/test_smoke_pixels.js — the blank-canvas / changed-frame metrics behind scripts/smoke-prod.mjs.
import assert from 'node:assert/strict';
import { analyzeFrame, changedFraction, MIN_CHANGED_FRACTION } from '../scripts/lib/pixels.mjs';

/** @param {number} w @param {number} h @param {(x: number, y: number) => [number, number, number]} fn */
function frame(w, h, fn) {
    const data = new Uint8Array(w * h * 4);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
        const [r, g, b] = fn(x, y);
        const i = (y * w + x) * 4;
        data[i] = r; data[i + 1] = g; data[i + 2] = b; data[i + 3] = 255;
    }
    return { width: w, height: h, data };
}

const black = frame(200, 100, () => [0, 0, 0]);
const white = frame(200, 100, () => [255, 255, 255]);
// A dim disc on near-black: what an idle WebGPU organic brain looks like.
const disc = frame(200, 100, (x, y) => ((x - 100) ** 2 + (y - 50) ** 2 < 1600 ? [20, 40, 60] : [0, 0, 0]));
const shifted = frame(200, 100, (x, y) => ((x - 60) ** 2 + (y - 50) ** 2 < 1600 ? [20, 40, 60] : [0, 0, 0]));
const noise = frame(200, 100, (x, y) => [(x * 7) & 3, (y * 5) & 3, 0]); // sub-tolerance dither

assert.equal(analyzeFrame(black).blank, true, 'all-black is blank');
assert.equal(analyzeFrame(white).blank, true, 'all-white (an undrawn canvas) is blank');
assert.equal(analyzeFrame(noise).blank, true, 'sub-tolerance dither is blank');
const d = analyzeFrame(disc);
assert.equal(d.blank, false, 'a dim disc is a drawn frame');
assert.ok(d.drawnFraction > 0.2 && d.drawnFraction < 0.3, `disc fraction ${d.drawnFraction}`);
assert.deepEqual(d.background, [0, 0, 0]);

assert.equal(changedFraction(disc, disc), 0);
assert.ok(changedFraction(disc, shifted) > MIN_CHANGED_FRACTION, 'moved disc differs');
assert.equal(changedFraction(disc, black) > MIN_CHANGED_FRACTION, true);
assert.equal(changedFraction(disc, frame(10, 10, () => [0, 0, 0])), 1, 'size change counts as changed');
console.log('test_smoke_pixels: OK');
