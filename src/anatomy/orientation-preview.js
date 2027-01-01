// @ts-check
// src/anatomy/orientation-preview.js
// [Anatomy] Three small views of a loaded anatomy, so that a person can check
// which way round their file came in. Pure pixels: the panel puts the captions
// and the L and R beside them.

import { engineToVoxel, FIELD_HALF_EXTENT } from './space.js';

/**
 * @typedef {readonly [number, number, number]} Axis
 * @typedef {Object} PreviewView
 * @property {string} caption
 * @property {Axis} right Engine direction that points right in the picture.
 * @property {Axis} up
 * @property {Axis} toward The viewer.
 * @property {readonly [string, string]} sides What lies at the left and the right edge of the picture.
 */

/** Seen from in front, the subject's left is on the right, as in the 3D view. @type {readonly PreviewView[]} */
export const PREVIEW_VIEWS = Object.freeze([
    { caption: 'From the front', right: [1, 0, 0], up: [0, 1, 0], toward: [0, 0, 1], sides: ['R', 'L'] },
    { caption: 'From above', right: [-1, 0, 0], up: [0, 0, 1], toward: [0, 1, 0], sides: ['L', 'R'] },
    { caption: 'Left side', right: [0, 0, -1], up: [0, 1, 0], toward: [1, 0, 0], sides: ['front', 'back'] },
]);

/** How far under the surface to look for the region a point belongs to. */
const LABEL_DEPTH = 0.03;
/** @type {readonly [number, number, number]} */
const PLAIN = [150, 190, 205];
/** @type {readonly [number, number, number]} */
const ACTIVE = [255, 176, 64];

/** @param {ArrayLike<number>} a @param {ArrayLike<number>} b */
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

/** A colour per label; neighbours in the table differ. @param {number} label @returns {readonly [number, number, number]} */
function labelColor(label) {
    if (!label) return PLAIN;
    const hue = (label * 0.618034) % 1;
    const channel = (/** @type {number} */ offset) => 90 + 150 * Math.min(1, Math.max(0, Math.abs(((hue + offset) % 1) * 6 - 3) - 1));
    return [channel(0), channel(2 / 3), channel(1 / 3)];
}

/**
 * @param {PreviewView} view
 * @param {number} size Pixels along each edge.
 * @param {{
 *   cortex?: Readonly<import('./cortex-mesh.js').CortexMesh>|null,
 *   atlas?: Readonly<import('./region-atlas.js').RegionAtlas>|null,
 *   activity?: { dim: number, values: Uint8Array }|null,
 * }} anatomy The atlas alone is drawn as a solid; on a cortex it colours the surface.
 * @returns {Uint8ClampedArray<ArrayBuffer>} RGBA, top row first, transparent where nothing is.
 */
export function drawOrientation(view, size, { cortex = null, atlas = null, activity = null }) {
    const pixels = new Uint8ClampedArray(size * size * 4);
    if (cortex) drawSurface(pixels, view, size, cortex, atlas);
    else if (atlas) drawSolid(pixels, view, size, atlas);
    if (activity) drawActivity(pixels, view, size, activity);
    return pixels;
}

/** @param {Uint8ClampedArray} pixels @param {number} at @param {readonly number[]} color @param {number} shade */
function put(pixels, at, color, shade) {
    for (let k = 0; k < 3; k++) pixels[at * 4 + k] = color[k] * shade;
    pixels[at * 4 + 3] = 255;
}

/**
 * @param {Uint8ClampedArray} pixels
 * @param {PreviewView} view
 * @param {number} size
 * @param {Readonly<import('./cortex-mesh.js').CortexMesh>} cortex
 * @param {Readonly<import('./region-atlas.js').RegionAtlas>|null} atlas
 */
function drawSurface(pixels, { right, up, toward }, size, { positions, normals, indices }, atlas) {
    const nearest = new Float32Array(size * size).fill(-Infinity);
    const pixelOf = (/** @type {number} */ p) => ((p / FIELD_HALF_EXTENT + 1) / 2) * size;
    for (let i = 0; i < indices.length; i += 3) {
        const [a, b, c] = [indices[i], indices[i + 1], indices[i + 2]].map((v) => {
            const p = positions.subarray(v * 3, v * 3 + 3);
            return { x: pixelOf(dot(p, right)), y: size - pixelOf(dot(p, up)), depth: dot(p, toward) };
        });
        const area = (b.x - a.x) * (c.y - a.y) - (c.x - a.x) * (b.y - a.y);
        if (!area) continue;
        const v = indices[i] * 3;
        const normal = [0, 1, 2].map((k) => (normals[indices[i] * 4 + k] + normals[indices[i + 1] * 4 + k] + normals[indices[i + 2] * 4 + k]) / 3);
        const facing = dot(normal, toward);
        if (facing <= 0) continue;
        const label = atlas ? atlas.labels[engineToVoxel(
            positions[v] - normal[0] * LABEL_DEPTH, positions[v + 1] - normal[1] * LABEL_DEPTH, positions[v + 2] - normal[2] * LABEL_DEPTH, atlas.dim)] ?? 0 : 0;
        const color = labelColor(label);
        const shade = 0.25 + 0.75 * facing;
        const x1 = Math.min(size - 1, Math.floor(Math.max(a.x, b.x, c.x))), y1 = Math.min(size - 1, Math.floor(Math.max(a.y, b.y, c.y)));
        for (let y = Math.max(0, Math.floor(Math.min(a.y, b.y, c.y))); y <= y1; y++) {
            for (let x = Math.max(0, Math.floor(Math.min(a.x, b.x, c.x))); x <= x1; x++) {
                // Half a pixel of slack: most triangles are smaller than a pixel.
                const s = ((x + 0.5 - a.x) * (c.y - a.y) - (c.x - a.x) * (y + 0.5 - a.y)) / area;
                const t = ((b.x - a.x) * (y + 0.5 - a.y) - (x + 0.5 - a.x) * (b.y - a.y)) / area;
                const small = Math.abs(area) < 1;
                if (!small && (s < -0.01 || t < -0.01 || s + t > 1.01)) continue;
                const depth = small ? a.depth : a.depth + s * (b.depth - a.depth) + t * (c.depth - a.depth);
                const at = y * size + x;
                if (depth <= nearest[at]) continue;
                nearest[at] = depth;
                put(pixels, at, color, shade);
            }
        }
    }
}

/**
 * Walk each pixel's line of sight through a volume, nearest voxel first.
 * @param {PreviewView} view
 * @param {number} size
 * @param {number} dim
 * @param {(pixel: number, voxel: number, step: number) => boolean|void} visit Return true to stop there.
 */
function walk({ right, up, toward }, size, dim, visit) {
    const cell = (2 * FIELD_HALF_EXTENT) / dim;
    for (let y = 0; y < size; y++) {
        for (let x = 0; x < size; x++) {
            const u = ((x + 0.5) / size * 2 - 1) * FIELD_HALF_EXTENT, v = (1 - (y + 0.5) / size * 2) * FIELD_HALF_EXTENT;
            for (let step = 0; step < dim; step++) {
                const w = FIELD_HALF_EXTENT - (step + 0.5) * cell;
                const voxel = engineToVoxel(u * right[0] + v * up[0] + w * toward[0], u * right[1] + v * up[1] + w * toward[1], u * right[2] + v * up[2] + w * toward[2], dim);
                if (voxel >= 0 && visit(y * size + x, voxel, step)) break;
            }
        }
    }
}

/** @param {Uint8ClampedArray} pixels @param {PreviewView} view @param {number} size @param {Readonly<import('./region-atlas.js').RegionAtlas>} atlas */
function drawSolid(pixels, view, size, { dim, labels }) {
    walk(view, size, dim, (pixel, voxel, step) => {
        if (!labels[voxel]) return false;
        put(pixels, pixel, labelColor(labels[voxel]), 1 - 0.8 * (step / dim));
        return true;
    });
}

/** The strongest activity behind each pixel, over what is there. @param {Uint8ClampedArray} pixels @param {PreviewView} view @param {number} size @param {{ dim: number, values: Uint8Array }} activity */
function drawActivity(pixels, view, size, { dim, values }) {
    const strongest = new Uint8Array(size * size);
    walk(view, size, dim, (pixel, voxel) => { strongest[pixel] = Math.max(strongest[pixel], values[voxel]); });
    strongest.forEach((value, pixel) => {
        const share = value / 255, under = pixels[pixel * 4 + 3] / 255;
        for (let k = 0; k < 3; k++) pixels[pixel * 4 + k] = under * pixels[pixel * 4 + k] * 0.5 * (1 - share) + ACTIVE[k] * share;
        pixels[pixel * 4 + 3] = Math.max(pixels[pixel * 4 + 3], value);
    });
}
