// @ts-check
// src/anatomy/nifti.js
// [Anatomy] Reading NIfTI-1 and NIfTI-2 files (.nii, .nii.gz) that a person
// picked. The files are untrusted, so the order matters:
//
//   1. at most 544 bytes are read (and inflated) for the header;
//   2. the header is checked — dimensions, data type, declared size, affine;
//   3. only then is the image read, and never past the size the header declared.
//
// So a truncated file, a header that declares a petabyte and a gzip bomb all end
// in an Error written for the person who picked the file. Runs in the import
// worker (src/anatomy/import-worker.js) and, unchanged, under Node for the tests.
//
// nifti-reader-js parses the header fields. The affine is chosen here, not by the
// library: like nibabel and ITK, the sform wins whenever it is set.

import { NIFTI1, NIFTI2 } from 'nifti-reader-js';

/** What one file may make the page hold or stream, in bytes and voxels. */
export const NIFTI_LIMITS = Object.freeze({
    /** Voxels along one axis. */
    axis: 2048,
    /** The inflated image of a 3D volume, which is held whole. */
    volumeBytes: 256 * 1024 ** 2,
    /** One time point of a recording, which is held whole. */
    frameBytes: 64 * 1024 ** 2,
    frameVoxels: 16 * 1024 ** 2,
    /** The inflated image of a recording, which is streamed. */
    recordingBytes: 8 * 1024 ** 3,
    /** Time points in a recording. */
    frames: 20000,
    /** Header extensions, which are skipped. */
    extensionBytes: 16 * 1024 ** 2,
});

/**
 * @typedef {'uint8'|'int8'|'int16'|'uint16'|'int32'|'uint32'|'float32'|'float64'|'int64'|'uint64'} NiftiType
 * @typedef {Uint8Array|Int8Array|Int16Array|Uint16Array|Int32Array|Uint32Array|Float32Array|Float64Array|BigInt64Array|BigUint64Array} NiftiValues
 */

/** @type {Readonly<Record<number, { type: NiftiType, bytes: number }>>} NIfTI datatype code → what we read. */
const DATATYPES = Object.freeze({
    2: { type: 'uint8', bytes: 1 },
    4: { type: 'int16', bytes: 2 },
    8: { type: 'int32', bytes: 4 },
    16: { type: 'float32', bytes: 4 },
    64: { type: 'float64', bytes: 8 },
    256: { type: 'int8', bytes: 1 },
    512: { type: 'uint16', bytes: 2 },
    768: { type: 'uint32', bytes: 4 },
    1024: { type: 'int64', bytes: 8 },
    1280: { type: 'uint64', bytes: 8 },
});

const ARRAYS = Object.freeze({
    uint8: Uint8Array, int8: Int8Array, int16: Int16Array, uint16: Uint16Array, int32: Int32Array,
    uint32: Uint32Array, float32: Float32Array, float64: Float64Array, int64: BigInt64Array, uint64: BigUint64Array,
});

/** Codes for types that are not a number per voxel, named in the rejection. */
const UNSUPPORTED = Object.freeze(/** @type {Record<number, string>} */ ({
    1: 'bitmap', 32: 'complex', 128: 'RGB colour', 1536: 'float128', 1792: 'complex', 2048: 'complex', 2304: 'RGBA colour',
}));

/** What sform_code / qform_code say the coordinates mean. */
const SPACE_NAMES = Object.freeze(['unknown', 'scanner', 'aligned', 'Talairach', 'MNI152', 'template']);

/**
 * @typedef {Object} NiftiHeader
 * @property {1|2} version
 * @property {boolean} littleEndian
 * @property {[number, number, number]} dims Voxels along i, j, k.
 * @property {number} frames Time points; 1 for a volume.
 * @property {NiftiType} type
 * @property {number} bytesPerVoxel
 * @property {number} offset Where the image starts in the inflated file.
 * @property {number} imageBytes What the header declares, all time points.
 * @property {number} slope Applied to every value: `value · slope + intercept`.
 * @property {number} intercept
 * @property {Float64Array} affine 12 numbers, rows of (i, j, k, 1) → (R, A, S) mm. Voxel centres.
 * @property {'sform'|'qform'} affineSource
 * @property {string} space What the header says the coordinates are.
 * @property {[number, number, number]} voxelSize mm
 * @property {string} orientation Where i, j, k increase towards, e.g. 'RAS' or 'LPI'.
 * @property {number} frameSeconds Seconds between time points; 0 when the header does not say.
 */

/** @param {number} bytes */
const megabytes = (bytes) => (bytes >= 1024 ** 3 ? `${(bytes / 1024 ** 3).toFixed(1)} GB` : `${Math.max(1, Math.round(bytes / 1024 ** 2))} MB`);

/**
 * Sequential reads from a file, inflated on the way when it is gzip. Only as much
 * as is asked for is ever inflated.
 */
class ByteSource {
    /** @param {Blob} blob @param {boolean} gzip @param {string} name */
    constructor(blob, gzip, name) {
        const raw = /** @type {ReadableStream<Uint8Array<ArrayBuffer>>} */ (blob.stream());
        /** @type {ReadableStream<Uint8Array>} */
        const stream = gzip ? raw.pipeThrough(new DecompressionStream('gzip')) : raw;
        this.reader = stream.getReader();
        this.name = name;
        /** Bytes handed out so far. */
        this.at = 0;
        /** @type {Uint8Array|null} */
        this.rest = null;
    }

    /** @returns {Promise<Uint8Array|null>} The next bytes, at most `want` of them; null at the end. */
    async next(want = Infinity) {
        while (!this.rest?.length) {
            let part;
            try {
                part = await this.reader.read();
            } catch {
                // A bad CRC and a stream that ends early are the same error here.
                throw new Error(`"${this.name}" is not readable gzip data. It may be damaged, or its download may have been cut short.`);
            }
            if (part.done) return null;
            this.rest = part.value;
        }
        const out = this.rest.subarray(0, Math.min(want, this.rest.length));
        this.rest = this.rest.subarray(out.length);
        this.at += out.length;
        return out;
    }

    /** Fills `target`. @param {Uint8Array} target @returns {Promise<number>} Bytes read; fewer than asked for at the end of the file. */
    async read(target) {
        let at = 0;
        while (at < target.length) {
            const bytes = await this.next(target.length - at);
            if (!bytes) break;
            target.set(bytes, at);
            at += bytes.length;
        }
        return at;
    }

    /**
     * Read on until byte `at`. Between chunks, `signal` can stop it.
     * @param {number} at @param {AbortSignal} [signal]
     * @returns {Promise<boolean>} False when the file ends first.
     */
    async skipTo(at, signal) {
        while (this.at < at) {
            signal?.throwIfAborted();
            if (!await this.next(at - this.at)) return false;
        }
        return true;
    }

    /** Stop inflating and let go of the file. */
    close() {
        this.rest = null;
        this.reader.cancel().catch(() => { });
    }
}

/** @param {Blob} blob */
async function isGzip(blob) {
    const magic = new Uint8Array(await blob.slice(0, 2).arrayBuffer());
    return magic[0] === 0x1f && magic[1] === 0x8b;
}

/** @param {ArrayLike<number>} m 12 numbers, row major */
function determinant(m) {
    return m[0] * (m[5] * m[10] - m[6] * m[9]) - m[1] * (m[4] * m[10] - m[6] * m[8]) + m[2] * (m[4] * m[9] - m[5] * m[8]);
}

/**
 * The inverse of a 3 × 4 affine.
 * @param {ArrayLike<number>} m
 * @returns {Float64Array}
 */
export function invertAffine(m) {
    const det = determinant(m);
    const r = [
        m[5] * m[10] - m[6] * m[9], m[2] * m[9] - m[1] * m[10], m[1] * m[6] - m[2] * m[5],
        m[6] * m[8] - m[4] * m[10], m[0] * m[10] - m[2] * m[8], m[2] * m[4] - m[0] * m[6],
        m[4] * m[9] - m[5] * m[8], m[1] * m[8] - m[0] * m[9], m[0] * m[5] - m[1] * m[4],
    ].map((v) => v / det);
    const shift = (/** @type {number} */ row) => -(r[row * 3] * m[3] + r[row * 3 + 1] * m[7] + r[row * 3 + 2] * m[11]);
    return Float64Array.of(r[0], r[1], r[2], shift(0), r[3], r[4], r[5], shift(1), r[6], r[7], r[8], shift(2));
}

/** Length of column `c`: the voxel size along that axis. @param {ArrayLike<number>} m @param {number} c */
const columnLength = (m, c) => Math.hypot(m[c], m[4 + c], m[8 + c]);

/**
 * Where each voxel axis points, as nibabel's aff2axcodes: 'RAS', 'LPI', …
 * @param {ArrayLike<number>} m
 */
function orientationCodes(m) {
    const codes = ['', '', ''];
    const free = new Set([0, 1, 2]);
    // The strongest alignment picks first, so an oblique volume still gets three different letters.
    const pairs = [0, 1, 2].flatMap((c) => [0, 1, 2].map((r) => ({ c, r, weight: Math.abs(m[r * 4 + c]) / columnLength(m, c) })));
    for (const { c, r } of pairs.sort((a, b) => b.weight - a.weight)) {
        if (codes[c] || !free.has(r)) continue;
        codes[c] = (m[r * 4 + c] > 0 ? 'RAS' : 'LPI')[r];
        free.delete(r);
    }
    return codes.join('');
}

/**
 * NIfTI method 2: pixdim, a unit quaternion and an offset (nifti1.h).
 * @param {NIFTI1|NIFTI2} raw
 */
function qformAffine(raw) {
    let { quatern_b: b, quatern_c: c, quatern_d: d } = raw;
    let a = 1 - (b * b + c * c + d * d);
    if (a < 1e-7) {
        const norm = 1 / Math.sqrt(b * b + c * c + d * d);
        b *= norm; c *= norm; d *= norm; a = 0;
    } else {
        a = Math.sqrt(a);
    }
    const [dx, dy, size] = [raw.pixDims[1], raw.pixDims[2], raw.pixDims[3]].map((v) => Math.abs(v) || 1);
    // pixdim[0] is qfac: −1 flips the third axis, anything else does not.
    const dz = raw.pixDims[0] < 0 ? -size : size;
    return Float64Array.of(
        (a * a + b * b - c * c - d * d) * dx, 2 * (b * c - a * d) * dy, 2 * (b * d + a * c) * dz, raw.qoffset_x,
        2 * (b * c + a * d) * dx, (a * a + c * c - b * b - d * d) * dy, 2 * (c * d - a * b) * dz, raw.qoffset_y,
        2 * (b * d - a * c) * dx, 2 * (c * d + a * b) * dy, (a * a + d * d - c * c - b * b) * dz, raw.qoffset_z,
    );
}

/** NIfTI method 3: the rows as stored. @param {DataView} view @param {1|2} version @param {boolean} littleEndian */
function sformAffine(view, version, littleEndian) {
    const affine = new Float64Array(12);
    for (let i = 0; i < 12; i++) {
        affine[i] = version === 1 ? view.getFloat32(280 + i * 4, littleEndian) : view.getFloat64(400 + i * 8, littleEndian);
    }
    return affine;
}

/**
 * The header of a .nii or .nii.gz file, checked. Reads (and inflates) at most 544 bytes.
 * @param {Blob & { name: string }} file
 * @returns {Promise<NiftiHeader>}
 */
export async function readNiftiHeader(file) {
    const { name } = file;
    if (file.size === 0) throw new Error(`"${name}" is empty.`);
    const bytes = new Uint8Array(544);
    const source = new ByteSource(file, await isGzip(file), name);
    let length;
    try {
        length = await source.read(bytes);
    } finally {
        source.close();
    }
    return parseNiftiHeader(bytes.subarray(0, length), name);
}

/**
 * @param {Uint8Array} bytes The first 544 bytes of the inflated file, or all of it if it is shorter.
 * @param {string} name For the messages.
 * @returns {NiftiHeader}
 */
function parseNiftiHeader(bytes, name) {
    const notNifti = () => new Error(`"${name}" is not a NIfTI file (.nii or .nii.gz).`);
    if (bytes.length < 348) throw notNifti();
    // A copy, so that the library never sees header extensions: their sizes are untrusted and we skip them.
    const head = new Uint8Array(544);
    head.set(bytes.subarray(0, 544));
    const view = new DataView(head.buffer);
    const littleEndian = [348, 540].includes(view.getInt32(0, true));
    const size = view.getInt32(0, littleEndian);
    if (size !== 348 && size !== 540) throw notNifti();
    const version = size === 348 ? 1 : 2;
    const magic = String.fromCharCode(...head.subarray(version === 1 ? 344 : 4, version === 1 ? 347 : 7));
    if (magic === (version === 1 ? 'ni1' : 'ni2')) {
        throw new Error(`"${name}" is half of a .hdr/.img pair. Convert the pair to one .nii file, then import that.`);
    }
    if (magic !== (version === 1 ? 'n+1' : 'n+2')) throw notNifti();
    if (version === 2 && bytes.length < 540) throw notNifti();
    head.fill(0, version === 1 ? 348 : 540);

    const raw = version === 1 ? new NIFTI1() : new NIFTI2();
    raw.littleEndian = littleEndian;
    raw.readHeader(head.buffer);

    // Dimensions.
    const rank = raw.dims[0];
    if (!Number.isInteger(rank) || rank < 1 || rank > 7) throw new Error(`"${name}" has a damaged header: it declares ${rank} dimensions.`);
    if (rank < 3) throw new Error(`"${name}" has ${rank === 1 ? 'one dimension' : 'two dimensions'}; a brain volume needs three.`);
    const extent = raw.dims.slice(1, rank + 1).map(Number);
    if (extent.some((n) => !Number.isInteger(n) || n < 1)) throw new Error(`"${name}" has a damaged header: its dimensions are ${extent.join(' × ')}.`);
    if (extent.slice(4).some((n) => n > 1)) throw new Error(`"${name}" stores several values per voxel (${extent.join(' × ')}). Only volumes and time series can be imported.`);
    const dims = /** @type {[number, number, number]} */ (extent.slice(0, 3));
    if (dims.some((n) => n > NIFTI_LIMITS.axis)) throw new Error(`"${name}" is ${dims.join(' × ')} voxels; the limit is ${NIFTI_LIMITS.axis} along an axis.`);
    const frames = extent[3] ?? 1;

    // Data type.
    const datatype = DATATYPES[raw.datatypeCode];
    if (!datatype) {
        const kind = UNSUPPORTED[raw.datatypeCode];
        throw new Error(kind ? `"${name}" holds ${kind} values. Convert it to one number per voxel, then import it again.` : `"${name}" has a damaged header: ${raw.datatypeCode} is not a NIfTI data type.`);
    }
    if (raw.numBitsPerVoxel !== datatype.bytes * 8) throw new Error(`"${name}" has a damaged header: it declares ${raw.numBitsPerVoxel} bits for ${datatype.type} values.`);
    const imageBytes = dims[0] * dims[1] * dims[2] * frames * datatype.bytes;

    // Where the image starts. 0 means "right after the header".
    const smallest = version === 1 ? 352 : 544;
    const offset = Number(raw.vox_offset) || smallest;
    if (!Number.isInteger(offset) || offset < smallest || offset > smallest + NIFTI_LIMITS.extensionBytes) {
        throw new Error(`"${name}" has a damaged header: its image cannot start at byte ${offset}.`);
    }

    // Orientation. The sform wins when both are set.
    const affineSource = raw.sform_code > 0 ? 'sform' : 'qform';
    const code = raw.sform_code > 0 ? raw.sform_code : raw.qform_code;
    if (!(code > 0)) throw new Error(`"${name}" does not say how it is oriented (its sform and qform codes are both 0), so left and right cannot be told apart. Set one, then import it again.`);
    const affine = affineSource === 'sform' ? sformAffine(view, version, littleEndian) : qformAffine(raw);
    if (affine.some((v) => !Number.isFinite(v))) throw new Error(`"${name}" has a damaged orientation: its ${affineSource} contains values that are not numbers.`);
    const unit = { 1: 1000, 3: 0.001 }[raw.xyzt_units & 7] ?? 1;
    if (unit !== 1) for (let i = 0; i < 12; i++) affine[i] *= unit;
    const voxelSize = /** @type {[number, number, number]} */ ([0, 1, 2].map((c) => columnLength(affine, c)));
    const volume = Math.abs(determinant(affine));
    if (voxelSize.some((v) => v === 0) || volume < 1e-3 * voxelSize[0] * voxelSize[1] * voxelSize[2]) {
        throw new Error(`"${name}" has a damaged orientation: its ${affineSource} flattens the volume, so it cannot be placed in the brain.`);
    }
    if (voxelSize.some((v) => v < 0.05 || v > 50)) {
        throw new Error(`"${name}" has voxels of ${voxelSize.map((v) => +v.toPrecision(3)).join(' × ')} mm, which cannot be a human brain. Its orientation or units may be damaged.`);
    }

    const seconds = raw.pixDims[4] * ({ 16: 1e-3, 24: 1e-6 }[raw.xyzt_units & 56] ?? 1);
    // A slope of 0 means "not scaled" (nifti1.h); nibabel writes NaN for the same.
    const scaled = Number.isFinite(raw.scl_slope) && raw.scl_slope !== 0;
    return {
        version,
        littleEndian,
        dims,
        frames,
        type: datatype.type,
        bytesPerVoxel: datatype.bytes,
        offset,
        imageBytes,
        slope: scaled ? raw.scl_slope : 1,
        intercept: scaled && Number.isFinite(raw.scl_inter) ? raw.scl_inter : 0,
        affine,
        affineSource,
        space: SPACE_NAMES[code] ?? 'unknown',
        voxelSize,
        orientation: orientationCodes(affine),
        frameSeconds: Number.isFinite(seconds) && seconds > 0 ? seconds : 0,
    };
}

/** Bytes to native byte order, in place. @param {Uint8Array} bytes @param {number} size */
function swapBytes(bytes, size) {
    for (let i = 0; i < bytes.length; i += size) {
        for (let a = i, b = i + size - 1; a < b; a++, b--) {
            const t = bytes[a];
            bytes[a] = bytes[b];
            bytes[b] = t;
        }
    }
}

/** @param {Uint8Array<ArrayBuffer>} bytes @param {NiftiHeader} header @returns {NiftiValues} */
function valuesOf(bytes, header) {
    if (!header.littleEndian && header.bytesPerVoxel > 1) swapBytes(bytes, header.bytesPerVoxel);
    return new ARRAYS[header.type](bytes.buffer, 0, bytes.length / header.bytesPerVoxel);
}

/** @param {Blob & { name: string }} file */
const truncated = (file) => new Error(`"${file.name}" is truncated: it ends before the image its header describes does.`);

/** Refuse a file that cannot hold its image, before anything is read. @param {Blob & { name: string }} file @param {NiftiHeader} header @param {boolean} gzip */
function assertHoldsImage(file, header, gzip) {
    if (!gzip && file.size < header.offset + header.imageBytes) throw truncated(file);
}

/**
 * The whole image of a 3D file, as stored: apply `header.slope` and `header.intercept`.
 * @param {Blob & { name: string }} file
 * @param {NiftiHeader} header
 * @returns {Promise<NiftiValues>}
 */
export async function readNiftiVolume(file, header) {
    if (header.imageBytes > NIFTI_LIMITS.volumeBytes) {
        throw new Error(`"${file.name}" expands to ${megabytes(header.imageBytes)}; the limit for a volume is ${megabytes(NIFTI_LIMITS.volumeBytes)}. Resample it to 1 mm, then import it again.`);
    }
    const gzip = await isGzip(file);
    assertHoldsImage(file, header, gzip);
    const source = new ByteSource(file, gzip, file.name);
    try {
        if (!await source.skipTo(header.offset)) throw truncated(file);
        const bytes = new Uint8Array(header.imageBytes);
        if (await source.read(bytes) < bytes.length) throw truncated(file);
        return valuesOf(bytes, header);
    } finally {
        source.close();
    }
}

/**
 * The time points of a 4D file, one at a time. An uncompressed file is read where
 * the frame is. A gzip file can only be inflated forwards, so going back starts
 * again from its beginning: ask in ascending order where possible.
 */
export class NiftiFrames {
    /** @param {Blob & { name: string }} file @param {NiftiHeader} header */
    constructor(file, header) {
        const frameBytes = header.imageBytes / header.frames;
        const frameVoxels = frameBytes / header.bytesPerVoxel;
        if (header.frames > NIFTI_LIMITS.frames) throw new Error(`"${file.name}" has ${header.frames} time points; the limit is ${NIFTI_LIMITS.frames}.`);
        if (frameBytes > NIFTI_LIMITS.frameBytes || frameVoxels > NIFTI_LIMITS.frameVoxels || header.imageBytes > NIFTI_LIMITS.recordingBytes) {
            throw new Error(`"${file.name}" expands to ${megabytes(header.imageBytes)} (${megabytes(frameBytes)} per time point); the limits are ${megabytes(NIFTI_LIMITS.recordingBytes)} and ${megabytes(NIFTI_LIMITS.frameBytes)}.`);
        }
        this.file = file;
        this.header = header;
        this.frameBytes = frameBytes;
        this.bytes = new Uint8Array(frameBytes);
        /** @type {boolean|null} */
        this.gzip = null;
        /** @type {ByteSource|null} */
        this.source = null;
    }

    /**
     * Frame `index` as stored. The array is reused by the next read.
     * @param {number} index
     * @param {AbortSignal} [signal] Stops the inflating on the way to a far frame.
     * @returns {Promise<NiftiValues>}
     */
    async read(index, signal) {
        const { file, header, bytes, frameBytes } = this;
        if (this.gzip === null) {
            this.gzip = await isGzip(file);
            assertHoldsImage(file, header, this.gzip);
        }
        const start = header.offset + index * frameBytes;
        if (!this.gzip) {
            bytes.set(new Uint8Array(await file.slice(start, start + frameBytes).arrayBuffer()));
            return valuesOf(bytes, header);
        }
        if (this.source && this.source.at > start) this.close();
        this.source ??= new ByteSource(file, true, file.name);
        if (!await this.source.skipTo(start, signal) || await this.source.read(bytes) < bytes.length) throw truncated(file);
        return valuesOf(bytes, header);
    }

    close() {
        this.source?.close();
        this.source = null;
    }
}
