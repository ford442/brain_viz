// scripts/lib/pixels.mjs
// [Neuro-Weaver] Pixel statistics for the production smoke test
// (scripts/smoke-prod.mjs). "The canvas is not blank" is the check that tells a
// renderer that merely initialised from one that is drawing, so the metrics are
// kept here, pure, and unit-tested (tests/test_smoke_pixels.js).
import { PNG } from 'pngjs';

/** A pixel counts as "drawn" when some channel differs from the frame's modal colour by more than this. */
export const CHANNEL_TOLERANCE = 6;
/** Fewer drawn pixels than this fraction is a blank canvas. A dim idle organic brain is ~20%+; a cleared or white canvas is 0%. */
export const MIN_DRAWN_FRACTION = 0.02;
/** Two frames "differ" when at least this fraction of pixels changed by more than CHANNEL_TOLERANCE. */
export const MIN_CHANGED_FRACTION = 0.002;

/** @param {Buffer} png @returns {{ width: number, height: number, data: Uint8Array }} */
export function decodePng(png) {
    const { width, height, data } = PNG.sync.read(png);
    return { width, height, data };
}

/**
 * @param {{ width: number, height: number, data: Uint8Array }} img RGBA
 * @returns {{ background: [number, number, number], drawnFraction: number, distinctColors: number, blank: boolean }}
 */
export function analyzeFrame({ width, height, data }) {
    const total = width * height;
    // Sample (every 7th pixel keeps this fast on a 4K capture and still hits every row).
    const step = 7;
    /** @type {Map<number, number>} */
    const counts = new Map();
    let sampled = 0;
    for (let p = 0; p < total; p += step) {
        const i = p * 4;
        const key = (data[i] << 16) | (data[i + 1] << 8) | data[i + 2];
        counts.set(key, (counts.get(key) || 0) + 1);
        sampled++;
    }
    let modal = 0;
    let modalCount = -1;
    for (const [key, n] of counts) if (n > modalCount) { modal = key; modalCount = n; }
    const bg = /** @type {[number, number, number]} */ ([(modal >> 16) & 255, (modal >> 8) & 255, modal & 255]);
    let drawn = 0;
    for (let p = 0; p < total; p += step) {
        const i = p * 4;
        if (Math.max(Math.abs(data[i] - bg[0]), Math.abs(data[i + 1] - bg[1]), Math.abs(data[i + 2] - bg[2])) > CHANNEL_TOLERANCE) drawn++;
    }
    const drawnFraction = drawn / Math.max(1, sampled);
    return { background: bg, drawnFraction, distinctColors: counts.size, blank: drawnFraction < MIN_DRAWN_FRACTION };
}

/**
 * Fraction of pixels that changed between two same-sized frames.
 * @param {{ width: number, height: number, data: Uint8Array }} a
 * @param {{ width: number, height: number, data: Uint8Array }} b
 */
export function changedFraction(a, b) {
    if (a.width !== b.width || a.height !== b.height) return 1;
    const total = a.width * a.height;
    const step = 7;
    let changed = 0;
    let sampled = 0;
    for (let p = 0; p < total; p += step) {
        const i = p * 4;
        if (Math.max(Math.abs(a.data[i] - b.data[i]), Math.abs(a.data[i + 1] - b.data[i + 1]), Math.abs(a.data[i + 2] - b.data[i + 2])) > CHANNEL_TOLERANCE) changed++;
        sampled++;
    }
    return changed / Math.max(1, sampled);
}
