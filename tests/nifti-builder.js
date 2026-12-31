// tests/nifti-builder.js
// Synthetic NIfTI-1/2 files for the importer's tests and verification/verify_anatomy.mjs:
// every orientation, both byte orders, and whatever damage a test asks for.
import { gzipSync } from 'node:zlib';

export const DATATYPES = {
    uint8: { code: 2, bytes: 1, set: 'setUint8' },
    int16: { code: 4, bytes: 2, set: 'setInt16' },
    int32: { code: 8, bytes: 4, set: 'setInt32' },
    float32: { code: 16, bytes: 4, set: 'setFloat32' },
    float64: { code: 64, bytes: 8, set: 'setFloat64' },
    int8: { code: 256, bytes: 1, set: 'setInt8' },
    uint16: { code: 512, bytes: 2, set: 'setUint16' },
    uint32: { code: 768, bytes: 4, set: 'setUint32' },
    int64: { code: 1024, bytes: 8, set: 'setBigInt64' },
};

/**
 * @param {{
 *   dims: number[], affine?: number[][], value?: (index: number[], mm: number[]) => number,
 *   type?: string, version?: 1|2, littleEndian?: boolean, sform?: number, qform?: number,
 *   quaternion?: number[], qoffset?: number[], pixdim?: number[], slope?: number, intercept?: number,
 *   units?: number, seconds?: number, header?: (view: DataView, le: boolean) => void,
 * }} spec `affine` is rows of (i, j, k, 1) → mm; with `quaternion` it is only used for `mm`.
 * @returns {Uint8Array}
 */
export function buildNifti({
    dims, affine = [[1, 0, 0, 0], [0, 1, 0, 0], [0, 0, 1, 0]], value = () => 0, type = 'uint8', version = 1, littleEndian: le = true,
    sform = 4, qform = 0, quaternion = [0, 0, 0], qoffset = [0, 0, 0], pixdim, slope = 0, intercept = 0, units = 2 | 8, seconds = 2, header,
}) {
    const { code, bytes, set } = DATATYPES[type];
    const [ni, nj, nk, nt = 1] = dims;
    const offset = version === 1 ? 352 : 544;
    const out = new Uint8Array(offset + ni * nj * nk * nt * bytes);
    const view = new DataView(out.buffer);
    const size = (c) => Math.hypot(affine[0][c], affine[1][c], affine[2][c]);
    const pix = pixdim ?? [1, size(0), size(1), size(2), nt > 1 ? seconds : 0];
    if (version === 1) {
        view.setInt32(0, 348, le);
        [dims.length, ...dims].forEach((n, i) => view.setInt16(40 + i * 2, n, le));
        view.setInt16(70, code, le);
        view.setInt16(72, bytes * 8, le);
        pix.forEach((n, i) => view.setFloat32(76 + i * 4, n, le));
        view.setFloat32(108, offset, le);
        view.setFloat32(112, slope, le);
        view.setFloat32(116, intercept, le);
        view.setUint8(123, units);
        view.setInt16(252, qform, le);
        view.setInt16(254, sform, le);
        [...quaternion, ...qoffset].forEach((n, i) => view.setFloat32(256 + i * 4, n, le));
        if (sform) affine.flat().forEach((n, i) => view.setFloat32(280 + i * 4, n, le));
        out.set([0x6e, 0x2b, 0x31, 0], 344);
    } else {
        view.setInt32(0, 540, le);
        out.set([0x6e, 0x2b, 0x32, 0, 0x0d, 0x0a, 0x1a, 0x0a], 4);
        view.setInt16(12, code, le);
        view.setInt16(14, bytes * 8, le);
        [dims.length, ...dims].forEach((n, i) => view.setBigInt64(16 + i * 8, BigInt(n), le));
        pix.forEach((n, i) => view.setFloat64(104 + i * 8, n, le));
        view.setBigInt64(168, BigInt(offset), le);
        view.setFloat64(176, slope, le);
        view.setFloat64(184, intercept, le);
        view.setInt32(344, qform, le);
        view.setInt32(348, sform, le);
        [...quaternion, ...qoffset].forEach((n, i) => view.setFloat64(352 + i * 8, n, le));
        if (sform) affine.flat().forEach((n, i) => view.setFloat64(400 + i * 8, n, le));
        view.setInt32(500, units, le);
    }
    let at = offset;
    for (let t = 0; t < nt; t++) {
        for (let k = 0; k < nk; k++) {
            for (let j = 0; j < nj; j++) {
                for (let i = 0; i < ni; i++) {
                    const mm = affine.map((row) => row[0] * i + row[1] * j + row[2] * k + row[3]);
                    const v = value([i, j, k, t], mm);
                    view[set](at, type === 'int64' ? BigInt(v) : v, le);
                    at += bytes;
                }
            }
        }
    }
    header?.(view, le);
    return out;
}

/** @param {Uint8Array} bytes @param {string} name */
export const asFile = (bytes, name) => new File([bytes], name);

/** @param {Uint8Array} bytes @param {string} name */
export const asGzip = (bytes, name) => asFile(gzipSync(bytes), name);

/** A `size` mm grid over the MNI brain, stored in the given direction along each axis. */
export function mniGrid(size, codes = 'RAS') {
    const box = { R: [-90, 90], A: [-126, 90], S: [-72, 108] };
    const opposite = { L: 'R', P: 'A', I: 'S' };
    const rowOf = { R: 0, A: 1, S: 2 };
    const affine = [[0, 0, 0, 0], [0, 0, 0, 0], [0, 0, 0, 0]];
    const dims = [...codes].map((code, c) => {
        const axis = opposite[code] ?? code;
        const [low, high] = box[axis];
        const row = affine[rowOf[axis]];
        row[c] = code in opposite ? -size : size;
        row[3] = code in opposite ? high : low;
        return Math.round((high - low) / size) + 1;
    });
    return { dims, affine };
}
