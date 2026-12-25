// @ts-check
// [Neuro-Weaver] Parsing for the tensor files a person can import: .npy, .bin
// and .csv, for both the BCI tab (src/tensor-player.js) and SynaptiX
// (src/synaptix-engine.js).
//
// Every rejection is a plain Error whose text is written for that person: the
// import panels show it as is (`userFacingMessage()` in src/ui/toast.js). Nothing
// is loaded from a file that fails a check — a NaN in the field would spread to
// every voxel through diffusion and stay there.
import { voxelCountFor } from './voxel-dim.js';

/** The most an import may expand to in memory. */
const MAX_IMPORT_BYTES = 1024 ** 3;

/** @param {Float32Array} values @param {string} name */
function assertFinite(values, name) {
    for (let i = 0; i < values.length; i++) {
        if (!Number.isFinite(values[i])) throw new Error(`"${name}" contains NaN or infinite values (first at position ${i}). Replace them with numbers, then import it again.`);
    }
    return values;
}

/** @param {Blob & { name: string }} file */
async function readBytes(file) {
    if (file.size === 0) throw new Error(`"${file.name}" is empty.`);
    if (file.size > MAX_IMPORT_BYTES) throw new Error(`"${file.name}" is too large to import: the limit is 1 GB.`);
    return file.arrayBuffer();
}

/**
 * Raw little-endian float32 values.
 * @param {Blob & { name: string }} file
 * @returns {Promise<Float32Array>}
 */
export async function readBinTensor(file) {
    const buffer = await readBytes(file);
    if (buffer.byteLength % 4 !== 0) throw new Error(`"${file.name}" is not a float32 .bin file: its size is not a whole number of 4-byte values. It may be truncated.`);
    return assertFinite(new Float32Array(buffer), file.name);
}

/**
 * NumPy .npy, float32 or float64, C order.
 * @param {Blob & { name: string }} file
 * @returns {Promise<Float32Array>}
 */
export async function readNpyTensor(file) {
    const { name } = file;
    const buffer = await readBytes(file);
    const bytes = new Uint8Array(buffer);
    const truncated = () => new Error(`"${name}" is truncated: the .npy file ends before its data does.`);
    if (String.fromCharCode(...bytes.subarray(0, 6)) !== '\x93NUMPY') throw new Error(`"${name}" is not a valid .npy file.`);
    // Version 1 has a 2-byte header length, versions 2 and 3 a 4-byte one.
    const lengthBytes = bytes[6] >= 2 ? 4 : 2;
    const headerStart = 8 + lengthBytes;
    if (bytes.length < headerStart) throw truncated();
    const view = new DataView(buffer);
    const headerLength = lengthBytes === 4 ? view.getUint32(8, true) : view.getUint16(8, true);
    const dataStart = headerStart + headerLength;
    if (dataStart > bytes.length) throw truncated();

    const header = new TextDecoder().decode(bytes.subarray(headerStart, dataStart));
    const dtype = /'descr':\s*'([^']+)'/.exec(header)?.[1];
    const shapeText = /'shape':\s*\(([^)]*)\)/.exec(header)?.[1];
    if (!dtype || shapeText === undefined) throw new Error(`"${name}" has a damaged .npy header.`);
    if (dtype !== '<f4' && dtype !== '<f8') throw new Error(`"${name}" stores ${dtype} values; save it as float32 (array.astype('float32')).`);
    const shape = shapeText.split(',').map((s) => s.trim()).filter(Boolean).map(Number);
    if (shape.length > 1 && /'fortran_order':\s*True/.test(header)) throw new Error(`"${name}" is in Fortran order; save it in C order (numpy.ascontiguousarray).`);

    const count = shape.reduce((n, d) => n * d, 1);
    const itemBytes = dtype === '<f8' ? 8 : 4;
    if (!Number.isSafeInteger(count) || count < 1) throw new Error(`"${name}" contains no values.`);
    if (dataStart + count * itemBytes > bytes.length) throw truncated();
    const data = buffer.slice(dataStart, dataStart + count * itemBytes);
    return assertFinite(itemBytes === 8 ? new Float32Array(new Float64Array(data)) : new Float32Array(data), name);
}

/**
 * Every number in a comma-separated file, in reading order; text cells (a header row) are skipped.
 * @param {Blob & { name: string }} file
 * @returns {Promise<Float32Array>}
 */
export async function readCsvValues(file) {
    const text = new TextDecoder().decode(await readBytes(file));
    /** @type {number[]} */
    const values = [];
    for (const cell of text.split(/[,\r\n]+/)) {
        const value = parseFloat(cell);
        if (!Number.isNaN(value)) values.push(value);
    }
    if (!values.length) throw new Error(`"${file.name}" contains no numbers.`);
    return assertFinite(new Float32Array(values), file.name);
}

/**
 * Cut contiguous values into voxelDim³ frames.
 * @param {Float32Array} values
 * @param {number} dim
 * @param {string} name the file, for the message
 * @returns {Float32Array[]}
 */
export function splitFrames(values, dim, name) {
    const size = voxelCountFor(dim);
    if (values.length === 0 || values.length % size !== 0) {
        throw new Error(`"${name}" holds ${values.length} values, which is not a whole number of ${dim}³ frames (${size} values each) at the current field resolution.`);
    }
    return Array.from({ length: values.length / size }, (_, i) => values.slice(i * size, (i + 1) * size));
}

/** The columns a region time series may have, besides `time`. */
const REGION_COLUMNS = ['frontal', 'parietal', 'occipital', 'temporal', 'deep'];

/**
 * A region time series: a header row with `time` (seconds, increasing) and at least one region column.
 * @param {Blob & { name: string }} file
 * @param {number} fps the rate it will be synthesised at
 * @param {number} dim the grid it will be synthesised on
 * @returns {Promise<Record<string, number>[]>}
 */
export async function readRegionSeries(file, fps, dim) {
    const { name } = file;
    const lines = new TextDecoder().decode(await readBytes(file)).split(/\r?\n/).filter((l) => l.trim());
    const headers = lines[0].split(',').map((h) => h.trim().toLowerCase());
    if (!headers.includes('time') || !REGION_COLUMNS.some((r) => headers.includes(r))) {
        throw new Error(`"${name}" needs a header row with a "time" column and at least one of: ${REGION_COLUMNS.join(', ')}.`);
    }
    if (lines.length < 3) throw new Error(`"${name}" needs at least 2 time points.`);
    const rows = lines.slice(1).map((line, i) => {
        const cells = line.split(',');
        /** @type {Record<string, number>} */
        const row = {};
        headers.forEach((h, c) => {
            if (h !== 'time' && !REGION_COLUMNS.includes(h)) return;
            row[h] = Number(cells[c]?.trim() || NaN);
            if (!Number.isFinite(row[h])) throw new Error(`"${name}", line ${i + 2}: "${h}" is not a number.`);
        });
        return row;
    });
    if (rows.some((row, i) => row.time < 0 || (i > 0 && row.time <= rows[i - 1].time))) {
        throw new Error(`"${name}": the "time" column must start at 0 or later and increase from row to row.`);
    }
    const seconds = rows[rows.length - 1].time;
    const maxSeconds = Math.floor(MAX_IMPORT_BYTES / (voxelCountFor(dim) * 4) / fps);
    if (seconds > maxSeconds) throw new Error(`"${name}" covers ${Math.round(seconds)} s; at ${dim}³ the longest series is ${maxSeconds} s.`);
    return rows;
}
