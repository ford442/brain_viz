// @ts-check
// src/telemetry/region-shapes.js
// [Anatomy] Where an atlas's regions are: the centre and extent of each of the
// five FIELD_REGIONS, per hemisphere. For what needs a place rather than a set
// of voxels — BCI projection, the SynaptiX projector and phantoms.
//
// Coordinates are normalised, −1 to 1 across the field: (i / dim) · 2 − 1 (§4.1).

import { HEMISPHERE_X } from '../anatomy/space.js';
import { FIELD_REGIONS, ZONE_REGIONS } from './field-stats.js';

/**
 * @typedef {Object} RegionShape
 * @property {number} count Voxels; 0 leaves the rest at the origin.
 * @property {[number, number, number]} center
 * @property {[number, number, number]} min
 * @property {[number, number, number]} max
 */

/** @typedef {{ left: RegionShape, right: RegionShape, both: RegionShape }} RegionSides `left` is the subject's left: x > 0 (src/anatomy/space.js). */

/** @type {WeakMap<object, Record<string, RegionSides>>} */
const SHAPES = new WeakMap();

/** @returns {RegionShape} */
const emptyShape = () => ({ count: 0, center: [0, 0, 0], min: [1, 1, 1], max: [-1, -1, -1] });

/**
 * @param {Readonly<import('../anatomy/region-atlas.js').RegionAtlas>} atlas
 * @returns {Record<string, RegionSides>} By FIELD_REGIONS name. Cached per atlas; read-only.
 */
export function regionShapes(atlas) {
    const cached = SHAPES.get(atlas);
    if (cached) return cached;
    /** @type {Record<string, RegionSides>} */
    const shapes = Object.fromEntries(FIELD_REGIONS.map((name) => [name, { left: emptyShape(), right: emptyShape(), both: emptyShape() }]));
    const byLabel = atlas.regions.map((row) => shapes[ZONE_REGIONS[row.zone]]);
    const { dim, labels } = atlas;
    let i = 0;
    for (let z = 0; z < dim; z++) {
        for (let y = 0; y < dim; y++) {
            for (let x = 0; x < dim; x++) {
                const p = [x, y, z].map((c) => (c / dim) * 2 - 1);
                const sides = byLabel[labels[i++]];
                // The x = 0 plane is neither hemisphere: counting it as one would pull that centre inwards.
                const shapesHere = p[0] === 0 ? [sides.both] : [sides.both, p[0] * HEMISPHERE_X.left > 0 ? sides.left : sides.right];
                for (const shape of shapesHere) {
                    shape.count++;
                    for (let axis = 0; axis < 3; axis++) {
                        shape.center[axis] += p[axis];
                        if (p[axis] < shape.min[axis]) shape.min[axis] = p[axis];
                        if (p[axis] > shape.max[axis]) shape.max[axis] = p[axis];
                    }
                }
            }
        }
    }
    for (const sides of Object.values(shapes)) {
        for (const shape of [sides.left, sides.right, sides.both]) {
            if (shape.count) shape.center = /** @type {[number, number, number]} */ (shape.center.map((c) => c / shape.count));
            else Object.assign(shape, { min: [0, 0, 0], max: [0, 0, 0] });
        }
    }
    SHAPES.set(atlas, shapes);
    return shapes;
}
