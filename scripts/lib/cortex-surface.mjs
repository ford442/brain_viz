// scripts/lib/cortex-surface.mjs
// [Anatomy] From a volume to a cortex: isosurface, largest piece, smoothing,
// sulcal depth, labels at the vertices. Plain functions over typed arrays in MNI
// millimetres (R, A, S), for scripts/build_anatomy_assets.mjs.

/**
 * Squared distance in mm from each voxel to the nearest one with `zero[voxel]`
 * (Felzenszwalb & Huttenlocher, one axis after the other).
 * @param {Uint8Array} zero
 * @param {number[]} dims
 * @param {number[]} voxelSize
 */
function squaredDistance(zero, dims, voxelSize) {
    const out = Float32Array.from(zero, (z) => (z ? 0 : 1e9));
    const step = [1, dims[0], dims[0] * dims[1]];
    for (let axis = 0; axis < 3; axis++) {
        const n = dims[axis], size = voxelSize[axis] ** 2;
        const line = new Float64Array(n), hull = new Int32Array(n), from = new Float64Array(n + 1);
        for (let start = 0; start < out.length; start++) {
            if (Math.floor(start / step[axis]) % n) continue;
            for (let q = 0; q < n; q++) line[q] = out[start + q * step[axis]] / size;
            let k = 0;
            hull[0] = 0;
            from[0] = -Infinity;
            from[1] = Infinity;
            for (let q = 1; q < n; q++) {
                let s;
                while ((s = (line[q] + q * q - line[hull[k]] - hull[k] ** 2) / (2 * q - 2 * hull[k])) <= from[k]) k--;
                hull[++k] = q;
                from[k] = s;
                from[k + 1] = Infinity;
            }
            k = 0;
            for (let q = 0; q < n; q++) {
                while (from[k + 1] < q) k++;
                out[start + q * step[axis]] = ((q - hull[k]) ** 2 + line[hull[k]]) * size;
            }
        }
    }
    return out;
}

/**
 * Make everything deeper than `depth` mm under the outer surface solid, in place:
 * the ventricles open to the outside through narrow passages, so they would
 * otherwise be part of the surface. The outer surface is where a ball too wide
 * for a sulcus stops.
 * @param {Float32Array} values
 * @param {number[]} dims
 * @param {number[]} voxelSize
 * @param {number} iso
 * @param {number} depth
 */
export function fillCore(values, dims, voxelSize, iso, depth) {
    const BALL_MM = 6;
    const toBrain = squaredDistance(Uint8Array.from(values, (v) => (v >= iso ? 1 : 0)), dims, voxelSize);
    const outside = new Uint8Array(values.length);
    const [ni, nj, nk] = dims;
    const queue = [0];
    outside[0] = 1;
    while (queue.length) {
        const at = /** @type {number} */ (queue.pop());
        const i = at % ni, j = Math.floor(at / ni) % nj, k = Math.floor(at / (ni * nj));
        for (const [next, valid] of /** @type {[number, boolean][]} */ ([
            [at - 1, i > 0], [at + 1, i < ni - 1], [at - ni, j > 0], [at + ni, j < nj - 1], [at - ni * nj, k > 0], [at + ni * nj, k < nk - 1],
        ])) {
            if (!valid || outside[next] || toBrain[next] <= BALL_MM ** 2) continue;
            outside[next] = 1;
            queue.push(next);
        }
    }
    const toOutside = squaredDistance(outside, dims, voxelSize);
    for (let v = 0; v < values.length; v++) if (toOutside[v] > (BALL_MM + depth) ** 2) values[v] = Math.max(values[v], iso * 2);
}

/**
 * Naive surface nets: one vertex per cell the surface crosses, at the mean of its
 * edge crossings, one quad per crossed edge.
 * @param {ArrayLike<number>} values
 * @param {number[]} dims
 * @param {ArrayLike<number>} affine Row-major 3×4, voxel index → mm.
 * @param {number} iso
 * @returns {{ positions: Float32Array, indices: Uint32Array }} Wound counter-clockwise seen from below `iso`.
 */
export function isosurface(values, [ni, nj, nk], affine, iso) {
    const at = (i, j, k) => values[(k * nj + j) * ni + i] - iso;
    const vertexOf = new Int32Array(ni * nj * nk).fill(-1);
    const points = [];
    for (let k = 0; k < nk - 1; k++) {
        for (let j = 0; j < nj - 1; j++) {
            for (let i = 0; i < ni - 1; i++) {
                const corner = [];
                let inside = 0;
                for (let c = 0; c < 8; c++) {
                    corner[c] = at(i + (c & 1), j + ((c >> 1) & 1), k + (c >> 2));
                    if (corner[c] >= 0) inside++;
                }
                if (inside === 0 || inside === 8) continue;
                const sum = [0, 0, 0];
                let crossings = 0;
                for (let a = 0; a < 8; a++) {
                    for (const bit of [1, 2, 4]) {
                        const b = a | bit;
                        if (a & bit || (corner[a] >= 0) === (corner[b] >= 0)) continue;
                        const t = corner[a] / (corner[a] - corner[b]);
                        for (let axis = 0; axis < 3; axis++) sum[axis] += ((a >> axis) & 1) + (bit === 1 << axis ? t : 0);
                        crossings++;
                    }
                }
                vertexOf[(k * nj + j) * ni + i] = points.length / 3;
                const v = [i + sum[0] / crossings, j + sum[1] / crossings, k + sum[2] / crossings];
                for (let row = 0; row < 3; row++) points.push(affine[row * 4] * v[0] + affine[row * 4 + 1] * v[1] + affine[row * 4 + 2] * v[2] + affine[row * 4 + 3]);
            }
        }
    }
    const step = [1, ni, ni * nj];
    const mirrored = affine[0] * (affine[5] * affine[10] - affine[6] * affine[9]) - affine[1] * (affine[4] * affine[10] - affine[6] * affine[8]) + affine[2] * (affine[4] * affine[9] - affine[5] * affine[8]) < 0;
    const indices = [];
    for (let k = 1; k < nk - 1; k++) {
        for (let j = 1; j < nj - 1; j++) {
            for (let i = 1; i < ni - 1; i++) {
                const here = (k * nj + j) * ni + i;
                const inside = values[here] >= iso;
                for (let axis = 0; axis < 3; axis++) {
                    if (inside === values[here + step[axis]] >= iso) continue;
                    // The four cells around this edge.
                    const u = step[(axis + 1) % 3], v = step[(axis + 2) % 3];
                    const quad = [vertexOf[here - u - v], vertexOf[here - v], vertexOf[here], vertexOf[here - u]];
                    if (inside === mirrored) quad.reverse();
                    indices.push(quad[0], quad[1], quad[2], quad[0], quad[2], quad[3]);
                }
            }
        }
    }
    return { positions: Float32Array.from(points), indices: Uint32Array.from(indices) };
}

/** Only the piece with the most triangles: no ventricles, no stray specks. @param {{ positions: Float32Array, indices: Uint32Array }} mesh */
export function largestPiece({ positions, indices }) {
    const parent = Uint32Array.from({ length: positions.length / 3 }, (_, i) => i);
    const root = (v) => {
        while (parent[v] !== v) v = parent[v] = parent[parent[v]];
        return v;
    };
    for (let i = 0; i < indices.length; i += 3) {
        parent[root(indices[i])] = root(indices[i + 1]);
        parent[root(indices[i + 1])] = root(indices[i + 2]);
    }
    const size = new Uint32Array(parent.length);
    for (let i = 0; i < indices.length; i += 3) size[root(indices[i])]++;
    const biggest = size.reduce((best, n, v) => (n > size[best] ? v : best), 0);
    return subset({ positions, indices }, indices.filter((_, i) => root(indices[i - (i % 3)]) === biggest));
}

/** `indices` and the vertices they use. @param {{ positions: Float32Array }} mesh @param {Uint32Array} indices */
function subset({ positions }, indices) {
    const renamed = new Int32Array(positions.length / 3).fill(-1);
    const kept = [];
    const out = indices.map((v) => {
        if (renamed[v] < 0) {
            renamed[v] = kept.length / 3;
            kept.push(positions[v * 3], positions[v * 3 + 1], positions[v * 3 + 2]);
        }
        return renamed[v];
    });
    return { positions: Float32Array.from(kept), indices: out };
}

/** @param {number} vertices @param {Uint32Array} indices */
function neighboursOf(vertices, indices) {
    const sets = Array.from({ length: vertices }, () => new Set());
    for (let i = 0; i < indices.length; i += 3) {
        for (let c = 0; c < 3; c++) {
            sets[indices[i + c]].add(indices[i + (c + 1) % 3]);
            sets[indices[i + (c + 1) % 3]].add(indices[i + c]);
        }
    }
    return sets.map((set) => Uint32Array.from(set));
}

/** Each vertex moves `share` of the way to the mean of its neighbours. */
function relax(positions, neighbours, share) {
    const out = new Float32Array(positions.length);
    for (let v = 0; v < neighbours.length; v++) {
        const near = neighbours[v];
        for (let axis = 0; axis < 3; axis++) {
            let mean = 0;
            for (const n of near) mean += positions[n * 3 + axis];
            out[v * 3 + axis] = positions[v * 3 + axis] + share * (mean / near.length - positions[v * 3 + axis]);
        }
    }
    return out;
}

/** Taubin smoothing: voxel steps go, volume stays. */
export function smooth({ positions, indices }, passes) {
    const neighbours = neighboursOf(positions.length / 3, indices);
    let out = positions;
    for (let i = 0; i < passes; i++) out = relax(relax(out, neighbours, 0.5), neighbours, -0.53);
    return { positions: out, indices };
}

/** Outward unit normals, weighted by area. */
export function vertexNormals({ positions, indices }) {
    const normals = new Float32Array(positions.length);
    for (let i = 0; i < indices.length; i += 3) {
        const [a, b, c] = [indices[i] * 3, indices[i + 1] * 3, indices[i + 2] * 3];
        const u = [0, 1, 2].map((k) => positions[b + k] - positions[a + k]), v = [0, 1, 2].map((k) => positions[c + k] - positions[a + k]);
        const n = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
        for (const corner of [a, b, c]) for (let k = 0; k < 3; k++) normals[corner + k] += n[k];
    }
    for (let i = 0; i < normals.length; i += 3) {
        const length = Math.hypot(normals[i], normals[i + 1], normals[i + 2]) || 1;
        for (let k = 0; k < 3; k++) normals[i + k] /= length;
    }
    return normals;
}

/**
 * How far below the unfolded surface each vertex lies, in mm: positive on the
 * floor of a sulcus, negative on the crown of a gyrus.
 */
export function sulcalDepth({ positions, indices }, passes) {
    const neighbours = neighboursOf(positions.length / 3, indices);
    let flat = positions;
    for (let i = 0; i < passes; i++) flat = relax(flat, neighbours, 0.5);
    const normals = vertexNormals({ positions: flat, indices });
    const depth = new Float32Array(positions.length / 3);
    for (let v = 0; v < depth.length; v++) for (let k = 0; k < 3; k++) depth[v] += (flat[v * 3 + k] - positions[v * 3 + k]) * normals[v * 3 + k];
    // Smoothing shrinks the whole mesh, which is not depth.
    const middle = Float32Array.from(depth).sort()[depth.length >> 1];
    return depth.map((d) => d - middle);
}

/**
 * The label nearest to each vertex, 0 when none is within `reach` mm.
 * @param {Float32Array} positions
 * @param {{ values: ArrayLike<number>, dims: number[], inverse: ArrayLike<number> }} volume `inverse`: row-major 3×4, mm → voxel index.
 * @param {number} reach
 * @param {number} spacing Of the search, mm.
 */
export function labelsAt(positions, { values, dims: [ni, nj, nk], inverse }, reach, spacing) {
    const offsets = [];
    for (let x = -reach; x <= reach; x += spacing) for (let y = -reach; y <= reach; y += spacing) for (let z = -reach; z <= reach; z += spacing) {
        const d = Math.hypot(x, y, z);
        if (d <= reach) offsets.push([d, x, y, z]);
    }
    offsets.sort((a, b) => a[0] - b[0]);
    const out = new Uint16Array(positions.length / 3);
    for (let v = 0; v < out.length; v++) {
        for (const [, x, y, z] of offsets) {
            const p = [positions[v * 3] + x, positions[v * 3 + 1] + y, positions[v * 3 + 2] + z];
            const [i, j, k] = [0, 4, 8].map((row) => Math.round(inverse[row] * p[0] + inverse[row + 1] * p[1] + inverse[row + 2] * p[2] + inverse[row + 3]));
            if (i < 0 || j < 0 || k < 0 || i >= ni || j >= nj || k >= nk) continue;
            const label = values[(k * nj + j) * ni + i];
            if (label > 0) {
                out[v] = label;
                break;
            }
        }
    }
    return out;
}
