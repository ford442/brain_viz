// @ts-check
// src/anatomy/field-sampling.js
// [Anatomy] Which voxels of a file each cell of the field covers. Labels and
// recordings are both resampled from this: labels take the most common value of
// a cell (a label is a name, never interpolated), recordings take the mean.
//
// A cell is sampled on a small regular grid, fine enough that a cell bigger than
// the file's voxels meets each of them, and each sample reads its nearest voxel.

import { invertAffine } from './nifti.js';
import { FIELD_HALF_EXTENT, MM_PER_UNIT, engineToMni } from './space.js';

/** Side of one field cell in mm. @param {number} dim */
const cellMillimetres = (dim) => (2 * FIELD_HALF_EXTENT * MM_PER_UNIT) / dim;

export class FieldSampling {
    /**
     * @param {Pick<import('./nifti.js').NiftiHeader, 'dims'|'affine'|'voxelSize'>} header
     * @param {number} dim Field resolution.
     * @param {number} maxSamples Most samples along one axis of a cell.
     */
    constructor({ dims, affine, voxelSize }, dim, maxSamples) {
        this.dim = dim;
        this.dims = dims;
        /** Samples along one axis of a cell. */
        this.samples = Math.max(2, Math.min(maxSamples, Math.ceil(cellMillimetres(dim) / Math.min(...voxelSize))));
        const inverse = invertAffine(affine);
        const n = this.samples * dim;
        // Engine x is R alone, y is S alone and z is A alone, so a sample's voxel
        // index is a sum of one term per axis.
        const terms = () => new Float64Array(n * 3);
        this.x = terms();
        this.y = terms();
        this.z = terms();
        for (let s = 0; s < n; s++) {
            const p = (((s + 0.5) / n) * 2 - 1) * FIELD_HALF_EXTENT;
            const [r, a, up] = engineToMni(p, p, p);
            for (let c = 0; c < 3; c++) {
                this.x[s * 3 + c] = inverse[c * 4] * r;
                this.z[s * 3 + c] = inverse[c * 4 + 1] * a;
                // The constant term, and a half so that flooring rounds to the nearest centre.
                this.y[s * 3 + c] = inverse[c * 4 + 2] * up + inverse[c * 4 + 3] + 0.5;
            }
        }
        /** Voxels the current cell samples; −1 is outside the file. */
        this.voxels = new Int32Array(this.samples ** 3);
    }

    /** Fills `voxels` for the cell at (cx, cy, cz). @param {number} cx @param {number} cy @param {number} cz */
    cell(cx, cy, cz) {
        const { samples: n, x, y, z, voxels, dims: [ni, nj, nk] } = this;
        let at = 0;
        for (let c = cz * n; c < (cz + 1) * n; c++) {
            for (let b = cy * n; b < (cy + 1) * n; b++) {
                const i0 = z[c * 3] + y[b * 3], j0 = z[c * 3 + 1] + y[b * 3 + 1], k0 = z[c * 3 + 2] + y[b * 3 + 2];
                for (let a = cx * n; a < (cx + 1) * n; a++) {
                    const i = Math.floor(i0 + x[a * 3]), j = Math.floor(j0 + x[a * 3 + 1]), k = Math.floor(k0 + x[a * 3 + 2]);
                    voxels[at++] = i >= 0 && j >= 0 && k >= 0 && i < ni && j < nj && k < nk ? (k * nj + j) * ni + i : -1;
                }
            }
        }
        return voxels;
    }

    /** Calls `visit(cell, voxels)` for every cell, in label order. @param {(cell: number, voxels: Int32Array) => void} visit */
    forEachCell(visit) {
        const { dim } = this;
        let cell = 0;
        for (let z = 0; z < dim; z++) {
            for (let y = 0; y < dim; y++) {
                for (let x = 0; x < dim; x++) visit(cell++, this.cell(x, y, z));
            }
        }
    }
}
