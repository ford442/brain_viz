// @ts-check
// src/anatomy/surface.js
// [Anatomy] What both renderers draw of a brain: the generated geometry, or a
// loaded cortex (cortex-mesh.js) with what fits inside it. Kept apart from
// cortex-mesh.js so that the first load carries only this.

/** Added to the sulcal depth in w of a cortex normal, so that 0 is left for the procedural surface. Repeated in src/shaders/mesh.js. */
export const CORTEX_NORMAL_W = 2;

/**
 * `geometry`, seen through a loaded cortex: its surface is the cortex, and its
 * tracts and cells are the ones inside. Drawing only — the field keeps every
 * tract (getFiberAffinityData()).
 * @param {Readonly<import('./cortex-mesh.js').CortexMesh>|null} cortex
 * @param {any} geometry BrainGeometry; its getters come from mixins.
 * @returns {any} The same getters.
 */
export function drawnGeometry(cortex, geometry) {
    if (!cortex) return geometry;
    const inside = (/** @type {ArrayLike<number>} */ data, /** @type {number} */ at) => (
        Math.hypot(data[at], data[at + 1], data[at + 2]) <= cortex.radiusAt(data[at], data[at + 1], data[at + 2]));
    // A segment's vertices all carry its two ends, so primitives stay whole.
    const paths = geometry.getFiberPathData();
    const fiberKept = (/** @type {number} */ v) => inside(paths, v * 6) && inside(paths, v * 6 + 3);
    /** @param {Float32Array} data @param {number} stride @param {(item: number) => boolean} [kept] By default, by the position each item starts with. */
    const filtered = (data, stride, kept = (item) => inside(data, item * stride)) => {
        const out = new Float32Array(data.length);
        let length = 0;
        for (let item = 0; item * stride < data.length; item++) {
            if (!kept(item)) continue;
            out.set(data.subarray(item * stride, (item + 1) * stride), length);
            length += stride;
        }
        return out.slice(0, length);
    };
    const fibers = filtered(geometry.getFiberData(), 3, fiberKept);
    return Object.assign(Object.create(geometry), {
        getVertexData: () => cortex.positions,
        getNormalData: () => cortex.normals,
        getIndexData: () => cortex.indices,
        getIndexCount: () => cortex.indices.length,
        getFiberData: () => fibers,
        getFiberVertexCount: () => fibers.length / 3,
        getFiberNormalData: () => filtered(geometry.getFiberNormalData(), 4, fiberKept),
        getFiberDataWithMetadata: () => filtered(geometry.getFiberDataWithMetadata(), 4, fiberKept),
        getFiberPathData: () => filtered(paths, 6, fiberKept),
        getPathwayMetadata: () => filtered(geometry.getPathwayMetadata(), 4, fiberKept),
        getSomaInstanceData: () => filtered(geometry.getSomaInstanceData(), 9),
        getPointCloudData: () => filtered(geometry.getPointCloudData(), 8),
        getSparkSourceData: () => filtered(geometry.getSparkSourceData(), 12),
    });
}
