// @ts-check
// src/anatomy/cortex-mesh.js
// [Anatomy] A loaded cortex: the surface both renderers draw instead of the
// procedural sphere (docs/anatomy.md → *Loading a cortex*). Engine space, 32-bit
// indices. The renderers keep the object, so a lost device or context rebuilds
// its buffers from it.

import { voxelCountFor } from '../voxel-dim.js';
import { REGION_TABLE_ROWS } from './region-table.js';
import { FIELD_HALF_EXTENT, engineToVoxel } from './space.js';
import { CORTEX_NORMAL_W } from './surface.js';

/**
 * @typedef {Object} CortexMesh
 * @property {string} id
 * @property {Float32Array} positions 3 per vertex, engine space.
 * @property {Float32Array} normals 4 per vertex: a unit normal pointing out, then CORTEX_NORMAL_W + the
 *   sulcal depth, which is −1 (gyral crown) to 1 (sulcal floor), or 0 when the file has none.
 * @property {Uint32Array} indices Triangles, counter-clockwise from outside.
 * @property {number} vertexCount
 * @property {(x: number, y: number, z: number) => number} radiusAt How far the surface reaches from the
 *   origin in a direction: its outside, over the folds.
 * @property {(origin: number[], direction: number[]) => [number, number, number]|null} hit The first point of
 *   the surface a ray meets, as precise as radiusAt(). `direction` has unit length.
 */

/** Cells of the envelope: 3° in latitude and longitude. */
const ENVELOPE_ROWS = 60;
const ENVELOPE_COLUMNS = 120;

/**
 * Validate and freeze a cortex. Throws, before a renderer changes anything, on
 * arrays that do not fit together or an index with no vertex.
 * @param {{ id: string, positions: Float32Array, normals: Float32Array, indices: Uint32Array, sulcalDepth?: Float32Array|null }} spec
 * @returns {Readonly<CortexMesh>}
 */
export function createCortexMesh({ id, positions, normals, indices, sulcalDepth = null }) {
    const bad = (/** @type {string} */ why) => new Error(`[Cortex] '${id}': ${why}.`);
    if (typeof id !== 'string' || !id) throw new Error('[Cortex] a cortex needs a non-empty id.');
    if (!(positions instanceof Float32Array) || !positions.length || positions.length % 3) throw bad('positions must be 3 floats per vertex');
    if (!(normals instanceof Float32Array) || normals.length !== positions.length) throw bad('normals must match positions');
    if (!(indices instanceof Uint32Array) || !indices.length || indices.length % 3) throw bad('indices must be 3 per triangle');
    const vertexCount = positions.length / 3;
    if (sulcalDepth && (!(sulcalDepth instanceof Float32Array) || sulcalDepth.length !== vertexCount)) throw bad('sulcalDepth must be 1 float per vertex');
    for (let i = 0; i < indices.length; i++) if (indices[i] >= vertexCount) throw bad(`index ${indices[i]} has no vertex`);
    for (const values of [positions, normals, sulcalDepth ?? []]) {
        for (let i = 0; i < values.length; i++) if (!Number.isFinite(values[i])) throw bad('it contains NaN or infinite values');
    }
    const packed = new Float32Array(vertexCount * 4);
    for (let v = 0; v < vertexCount; v++) {
        packed.set(normals.subarray(v * 3, v * 3 + 3), v * 4);
        packed[v * 4 + 3] = CORTEX_NORMAL_W + (sulcalDepth ? sulcalDepth[v] : 0);
    }
    /** @type {Float32Array|undefined} */
    let envelope;
    const radiusAt = (/** @type {number} */ x, /** @type {number} */ y, /** @type {number} */ z) => (
        (envelope ??= buildEnvelope(positions))[envelopeCell(x, y, z)]);
    return Object.freeze({
        id, positions, normals: packed, indices, vertexCount, radiusAt,
        hit: (/** @type {number[]} */ origin, /** @type {number[]} */ direction) => firstHit(radiusAt, origin, direction),
    });
}

/** @param {number} x @param {number} y @param {number} z @returns {number} */
function envelopeCell(x, y, z) {
    const r = Math.hypot(x, y, z) || 1;
    const row = Math.min(ENVELOPE_ROWS - 1, Math.floor((Math.acos(Math.max(-1, Math.min(1, y / r))) / Math.PI) * ENVELOPE_ROWS));
    const column = Math.floor(((Math.atan2(z, x) / Math.PI + 1) / 2) * ENVELOPE_COLUMNS) % ENVELOPE_COLUMNS;
    return row * ENVELOPE_COLUMNS + column;
}

/** The largest radius per direction. @param {Float32Array} positions */
function buildEnvelope(positions) {
    const envelope = new Float32Array(ENVELOPE_ROWS * ENVELOPE_COLUMNS);
    for (let i = 0; i < positions.length; i += 3) {
        const cell = envelopeCell(positions[i], positions[i + 1], positions[i + 2]);
        envelope[cell] = Math.max(envelope[cell], Math.hypot(positions[i], positions[i + 1], positions[i + 2]));
    }
    // Directions no vertex lies in (between the hemispheres, under a cut) take their neighbours'.
    for (let pass = 0; pass < ENVELOPE_ROWS && envelope.includes(0); pass++) {
        const before = envelope.slice();
        for (let cell = 0; cell < before.length; cell++) {
            if (before[cell]) continue;
            const row = Math.floor(cell / ENVELOPE_COLUMNS), column = cell % ENVELOPE_COLUMNS;
            const near = [
                row > 0 ? cell - ENVELOPE_COLUMNS : cell, row < ENVELOPE_ROWS - 1 ? cell + ENVELOPE_COLUMNS : cell,
                row * ENVELOPE_COLUMNS + (column + 1) % ENVELOPE_COLUMNS, row * ENVELOPE_COLUMNS + (column + ENVELOPE_COLUMNS - 1) % ENVELOPE_COLUMNS,
            ];
            envelope[cell] = Math.max(...near.map((n) => before[n]));
        }
    }
    return envelope;
}

/**
 * @param {CortexMesh['radiusAt']} radiusAt
 * @param {number[]} origin
 * @param {number[]} direction
 * @returns {[number, number, number]|null}
 */
function firstHit(radiusAt, origin, direction) {
    const step = 0.02;
    const reach = Math.hypot(origin[0], origin[1], origin[2]) + FIELD_HALF_EXTENT * 2;
    for (let t = 0; t < reach; t += step) {
        const p = /** @type {[number, number, number]} */ ([0, 1, 2].map((axis) => origin[axis] + direction[axis] * t));
        if (Math.hypot(p[0], p[1], p[2]) <= radiusAt(p[0], p[1], p[2])) return p;
    }
    return null;
}

/** How deep under the surface a label reaches, in engine units: about the thickness of the cortex and of a coarse cell. */
const LABEL_DEPTHS = Object.freeze([0, 0.03, 0.06]);

/**
 * A label volume from labels on a surface: each cell takes the most common label
 * of the surface in and just above it, 0 where there is none.
 * @param {{ positions: Float32Array, normals: Float32Array, indices: Uint32Array }} mesh
 * @param {Uint8Array} labels One per vertex; 0 is unlabelled.
 * @param {number} dim
 */
export function labelVolumeFromSurface({ positions, normals, indices }, labels, dim) {
    // Points on the triangles, not only their corners: closer together than half a cell.
    const spacing = FIELD_HALF_EXTENT / dim;
    /** @type {Map<number, number>} */
    const votes = new Map();
    const edge = (/** @type {number} */ a, /** @type {number} */ b) => Math.hypot(positions[a * 3] - positions[b * 3], positions[a * 3 + 1] - positions[b * 3 + 1], positions[a * 3 + 2] - positions[b * 3 + 2]);
    for (let i = 0; i < indices.length; i += 3) {
        const [a, b, c] = [indices[i], indices[i + 1], indices[i + 2]];
        if (!labels[a] && !labels[b] && !labels[c]) continue;
        const ab = edge(a, b), bc = edge(b, c), ca = edge(c, a);
        const half = (ab + bc + ca) / 2;
        const area = Math.sqrt(Math.max(0, half * (half - ab) * (half - bc) * (half - ca)));
        const n = Math.max(1, Math.ceil(Math.max(ab, bc, ca) / spacing));
        const weight = area / (((n + 1) * (n + 2)) / 2);
        for (let u = 0; u <= n; u++) {
            for (let v = 0; u + v <= n; v++) {
                const w = n - u - v;
                const label = labels[u >= v && u >= w ? a : v >= w ? b : c];
                if (!label) continue;
                for (const depth of LABEL_DEPTHS) {
                    const at = (/** @type {number} */ axis) => (
                        (positions[a * 3 + axis] - normals[a * 3 + axis] * depth) * u
                        + (positions[b * 3 + axis] - normals[b * 3 + axis] * depth) * v
                        + (positions[c * 3 + axis] - normals[c * 3 + axis] * depth) * w) / n;
                    const cell = engineToVoxel(at(0), at(1), at(2), dim);
                    if (cell < 0) continue;
                    const key = cell * REGION_TABLE_ROWS + label;
                    votes.set(key, (votes.get(key) ?? 0) + weight);
                }
            }
        }
    }
    const out = new Uint8Array(voxelCountFor(dim));
    const most = new Float64Array(out.length);
    for (const [key, weight] of [...votes].sort((a, b) => a[0] - b[0])) {
        const cell = Math.floor(key / REGION_TABLE_ROWS);
        if (weight > most[cell]) {
            most[cell] = weight;
            out[cell] = key % REGION_TABLE_ROWS;
        }
    }
    return out;
}
