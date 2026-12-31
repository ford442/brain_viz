// @ts-check
// src/anatomy/cortex-glb.js
// [Anatomy] A .glb file → a cortex in engine space (docs/anatomy.md → *Loading a
// cortex*). Runs in the import worker. The file is untrusted: its size, its JSON
// and every count in it are checked before glTF Transform sees them, and it may
// not point at anything outside itself.
//
// Read: POSITION, NORMAL (computed when any part lacks it), _SULCAL_DEPTH and _REGION.
// Materials, textures and animations are dropped.

import { WebIO } from '@gltf-transform/core';
import { EXTMeshoptCompression, KHRMeshQuantization } from '@gltf-transform/extensions';
import { MeshoptDecoder } from 'meshoptimizer/decoder';
import { MeshoptSimplifier } from 'meshoptimizer/simplifier';

import { SUPPORTED_VOXEL_DIMS } from '../voxel-dim.js';
import { DEFAULT_REGION } from '../physics/tensor-field.js';
import { AXIS_FRAMES } from './axis-frames.js';
import { labelVolumeFromSurface } from './cortex-mesh.js';
import { zoneFromName } from './label-table.js';
import { idFromFileName } from './parcellation.js';
import { PROCEDURAL_REGIONS, proceduralRegionLabel } from './procedural-atlas.js';
import { REGION_TABLE_ROWS, REGION_ZONE_COUNT } from './region-table.js';
import { mniToEngine } from './space.js';

const GLB_LIMITS = Object.freeze({
    fileBytes: 128 * 1024 ** 2,
    jsonBytes: 8 * 1024 ** 2,
    vertices: 4_000_000,
    triangles: 8_000_000,
    /** Nodes, accessors and buffer views. */
    entries: 10_000,
});

/** Extensions we decode. Anything else a file *requires* is refused. */
const DECODED_EXTENSIONS = ['EXT_meshopt_compression', 'KHR_mesh_quantization'];

/** glTF attribute names for the two optional per-vertex values, ours first. */
const DEPTH_ATTRIBUTES = ['_SULCAL_DEPTH', '_SULC', '_CURVATURE'];
const REGION_ATTRIBUTES = ['_REGION', '_LABEL', '_PARCEL'];

/** `asset.extras` key our own build script writes (scripts/build_anatomy_assets.mjs). */
export const ANATOMY_EXTRAS = 'neuroWeaver';

/** The MNI cerebrum's bounding box in mm, for a mesh with other coordinates: its centre and its length front to back. */
const MNI_BOX = Object.freeze({ center: [0, -16, 6], length: 176 });
/** How far a mesh's centre may be from that and still count as being in MNI space. */
const MNI_TOLERANCE_MM = 25;

/**
 * @typedef {Object} ImportedCortex
 * @property {string} id
 * @property {Float32Array} positions
 * @property {Float32Array} normals
 * @property {Uint32Array} indices
 * @property {Float32Array|null} sulcalDepth
 * @property {{ volumes: Record<number, Uint8Array>, regions: import('./parcellation.js').ImportedRegion[] }|null} parcellation From the mesh's own labels.
 * @property {string} frame The AXIS_FRAMES key that was used.
 * @property {import('./parcellation.js').ImportReport} report
 */

/** @param {unknown} value @returns {any[]} */
const list = (value) => (Array.isArray(value) ? value : []);

/**
 * The two chunks of a GLB, checked.
 * @param {Uint8Array<ArrayBuffer>} bytes
 * @param {string} name
 * @returns {{ json: any, bin: Uint8Array<ArrayBuffer> }}
 */
export function readGlbChunks(bytes, name) {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    if (bytes.length < 20 || view.getUint32(0, true) !== 0x46546c67) throw new Error(`"${name}" is not a binary glTF file (.glb).`);
    if (view.getUint32(4, true) !== 2) throw new Error(`"${name}" is glTF ${view.getUint32(4, true)}; only glTF 2.0 files can be imported.`);
    const truncated = () => new Error(`"${name}" is truncated: it ends before its contents do.`);
    if (view.getUint32(8, true) > bytes.length) throw truncated();
    const jsonLength = view.getUint32(12, true);
    if (view.getUint32(16, true) !== 0x4e4f534a || jsonLength > GLB_LIMITS.jsonBytes) throw new Error(`"${name}" has a damaged header.`);
    if (20 + jsonLength > bytes.length) throw truncated();
    let json;
    try {
        json = JSON.parse(new TextDecoder().decode(bytes.subarray(20, 20 + jsonLength)));
    } catch {
        throw new Error(`"${name}" has a damaged header.`);
    }
    if (!json || typeof json !== 'object' || Array.isArray(json)) throw new Error(`"${name}" has a damaged header.`);
    let bin = new Uint8Array(0);
    const binStart = 20 + jsonLength;
    if (bytes.length >= binStart + 8) {
        const binLength = view.getUint32(binStart, true);
        if (view.getUint32(binStart + 4, true) !== 0x004e4942) throw new Error(`"${name}" has a damaged header.`);
        if (binStart + 8 + binLength > bytes.length) throw truncated();
        bin = bytes.slice(binStart + 8, binStart + 8 + binLength);
    }
    return { json, bin };
}

/** @type {Record<number, number>} */
const COMPONENT_BYTES = { 5120: 1, 5121: 1, 5122: 2, 5123: 2, 5125: 4, 5126: 4 };
/** @type {Record<string, number>} */
const COMPONENTS = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4, MAT2: 4, MAT3: 9, MAT4: 16 };

/** Refuse what the library could be made to loop, allocate or fetch on. @param {any} json @param {number} binLength @param {string} name */
function checkDocument(json, binLength, name) {
    const damaged = () => new Error(`"${name}" is damaged: its contents do not fit together.`);
    const required = list(json.extensionsRequired).filter((extension) => !DECODED_EXTENSIONS.includes(extension));
    if (required.includes('KHR_draco_mesh_compression')) throw new Error(`"${name}" uses Draco compression, which is not supported. Export it without compression, or with meshopt.`);
    if (required.length) throw new Error(`"${name}" needs glTF features that are not supported: ${required.map(String).join(', ').slice(0, 100)}.`);
    if (list(json.buffers).some((buffer) => buffer?.uri !== undefined)) throw new Error(`"${name}" keeps its data in other files. Export it as one .glb file.`);
    for (const key of ['nodes', 'accessors', 'bufferViews', 'meshes', 'scenes', 'buffers']) {
        if (list(json[key]).length > GLB_LIMITS.entries) throw new Error(`"${name}" has too many parts to import (${list(json[key]).length} ${key}).`);
    }
    const count = (/** @type {unknown} */ n) => Number.isInteger(n) && /** @type {number} */ (n) >= 0;
    let decoded = 0;
    const views = list(json.bufferViews).map((viewSpec) => {
        const packed = viewSpec?.extensions?.EXT_meshopt_compression;
        const { byteOffset = 0, byteLength } = packed ?? viewSpec ?? {};
        if (!count(byteOffset) || !count(byteLength) || byteOffset + byteLength > binLength) throw damaged();
        if (packed) {
            if (!count(packed.count) || !count(packed.byteStride) || packed.byteStride > 256) throw damaged();
            decoded += packed.count * packed.byteStride;
        }
        return { length: packed ? packed.count * packed.byteStride : byteLength, stride: viewSpec.byteStride };
    });
    let elements = 0;
    for (const accessor of list(json.accessors)) {
        if (!count(accessor?.count)) throw damaged();
        elements += accessor.count;
        if (accessor.bufferView === undefined) continue;
        const view = views[accessor.bufferView];
        const size = (COMPONENT_BYTES[accessor.componentType] ?? NaN) * (COMPONENTS[accessor.type] ?? NaN);
        const { byteOffset = 0 } = accessor;
        if (!view || !count(byteOffset) || !(accessor.count === 0 || byteOffset + (accessor.count - 1) * (view.stride ?? size) + size <= view.length)) throw damaged();
    }
    if (decoded > GLB_LIMITS.fileBytes * 4 || elements > GLB_LIMITS.vertices * 4 + GLB_LIMITS.triangles * 3) {
        throw new Error(`"${name}" is too large to import: the limit is ${GLB_LIMITS.vertices / 1e6} million vertices.`);
    }
    // Every node has one parent at most, and following parents ends.
    const nodes = list(json.nodes);
    const parent = new Int32Array(nodes.length).fill(-1);
    nodes.forEach((node, i) => list(node?.children).forEach((child) => {
        if (!count(child) || child >= nodes.length || parent[child] !== -1) throw damaged();
        parent[child] = i;
    }));
    for (let i = 0; i < nodes.length; i++) {
        let at = i;
        for (let steps = 0; at !== -1; steps++) {
            if (steps > nodes.length) throw damaged();
            at = parent[at];
        }
    }
}

/** Only the geometry. @param {any} json */
function geometryOnly(json) {
    const kept = { ...json };
    for (const key of ['materials', 'textures', 'images', 'samplers', 'animations', 'skins', 'cameras', 'extensions']) delete kept[key];
    const known = (/** @type {unknown} */ extension) => DECODED_EXTENSIONS.includes(String(extension));
    kept.extensionsUsed = list(json.extensionsUsed).filter(known);
    kept.nodes = list(json.nodes).map(({ mesh, children, matrix, translation, rotation, scale }) => (
        Object.fromEntries(Object.entries({ mesh, children, matrix, translation, rotation, scale }).filter(([, value]) => value !== undefined))));
    kept.meshes = list(json.meshes).map((mesh) => ({
        primitives: list(mesh?.primitives).map(({ attributes, indices, mode }) => (indices === undefined ? { attributes, mode } : { attributes, indices, mode })),
    }));
    return kept;
}

/**
 * All triangles of the scene in one mesh, in the file's own axes.
 * @param {import('@gltf-transform/core').Document} document
 * @param {string} name
 */
function mergeTriangles(document, name) {
    const parts = document.getRoot().listNodes().flatMap((node) => {
        const mesh = node.getMesh();
        const matrix = node.getWorldMatrix();
        return mesh ? mesh.listPrimitives().filter((p) => p.getMode() === 4 && p.getAttribute('POSITION')).map((primitive) => ({ primitive, matrix })) : [];
    });
    let vertices = 0, corners = 0;
    for (const { primitive } of parts) {
        const count = /** @type {import('@gltf-transform/core').Accessor} */ (primitive.getAttribute('POSITION')).getCount();
        vertices += count;
        corners += primitive.getIndices()?.getCount() ?? count;
    }
    if (!corners || !vertices) throw new Error(`"${name}" has no triangles to show.`);
    if (vertices > GLB_LIMITS.vertices || corners / 3 > GLB_LIMITS.triangles) throw new Error(`"${name}" is too large to import: ${Math.round(corners / 3e6)} million triangles.`);
    const positions = new Float32Array(vertices * 3);
    const indices = new Uint32Array(corners - (corners % 3));
    const optional = (/** @type {string[]} */ names) => (
        parts.some(({ primitive }) => names.some((key) => primitive.getAttribute(key))) ? new Float32Array(vertices) : null);
    const depth = optional(DEPTH_ATTRIBUTES), region = optional(REGION_ATTRIBUTES);
    const normals = parts.every(({ primitive }) => primitive.getAttribute('NORMAL')?.getCount() === primitive.getAttribute('POSITION')?.getCount())
        ? new Float32Array(vertices * 3) : null;
    let base = 0, at = 0;
    for (const { primitive, matrix: m } of parts) {
        const position = /** @type {import('@gltf-transform/core').Accessor} */ (primitive.getAttribute('POSITION'));
        const count = position.getCount();
        const p = [0, 0, 0];
        for (let v = 0; v < count; v++) {
            position.getElement(v, p);
            for (let row = 0; row < 3; row++) {
                const value = m[row] * p[0] + m[4 + row] * p[1] + m[8 + row] * p[2] + m[12 + row];
                if (!Number.isFinite(value)) throw new Error(`"${name}" is damaged: some of its positions are not numbers.`);
                positions[(base + v) * 3 + row] = value;
            }
        }
        for (const [names, target] of /** @type {const} */ ([[DEPTH_ATTRIBUTES, depth], [REGION_ATTRIBUTES, region]])) {
            const attribute = names.map((key) => primitive.getAttribute(key)).find(Boolean);
            if (!target || !attribute) continue;
            for (let v = 0; v < Math.min(count, attribute.getCount()); v++) target[base + v] = attribute.getElement(v, p)[0] || 0;
        }
        // The matrix of cofactors is what turns normals; its length is dropped later.
        const cofactor = [
            m[5] * m[10] - m[6] * m[9], m[2] * m[9] - m[1] * m[10], m[1] * m[6] - m[2] * m[5],
            m[6] * m[8] - m[4] * m[10], m[0] * m[10] - m[2] * m[8], m[2] * m[4] - m[0] * m[6],
            m[4] * m[9] - m[5] * m[8], m[1] * m[8] - m[0] * m[9], m[0] * m[5] - m[1] * m[4],
        ];
        for (let v = 0; normals && v < count; v++) {
            /** @type {import('@gltf-transform/core').Accessor} */ (primitive.getAttribute('NORMAL')).getElement(v, p);
            for (let row = 0; row < 3; row++) normals[(base + v) * 3 + row] = cofactor[row] * p[0] + cofactor[3 + row] * p[1] + cofactor[6 + row] * p[2];
        }
        const index = primitive.getIndices();
        const corner = index?.getCount() ?? count;
        // A mirroring node turns every triangle inside out.
        const flip = m[0] * cofactor[0] + m[4] * cofactor[3] + m[8] * cofactor[6] < 0;
        for (let i = 0; i + 2 < corner; i += 3) {
            const [a, b, c] = [0, 1, 2].map((k) => (index ? index.getScalar(i + k) : i + k));
            if (a >= count || b >= count || c >= count) throw new Error(`"${name}" is damaged: its contents do not fit together.`);
            indices[at++] = base + a;
            indices[at++] = base + (flip ? c : b);
            indices[at++] = base + (flip ? b : c);
        }
        base += count;
    }
    return { positions, normals, indices: indices.slice(0, at), depth, region };
}

/** @param {Float32Array} positions */
function boundsOf(positions) {
    const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
    for (let i = 0; i < positions.length; i++) {
        if (positions[i] < min[i % 3]) min[i % 3] = positions[i];
        if (positions[i] > max[i % 3]) max[i % 3] = positions[i];
    }
    return { center: min.map((v, i) => (v + max[i]) / 2), size: min.map((v, i) => max[i] - v) };
}

/**
 * Work out the axes and units, and move the mesh to engine space in place.
 * @param {{ positions: Float32Array, normals: Float32Array|null }} mesh
 * @param {{ frame: string, exact: boolean }} hint `exact`: the file says it is MNI, in metres.
 */
function placeInEngineSpace({ positions, normals }, { frame, exact }) {
    /** @type {string[]} */
    const notes = [], warnings = [];
    const { size } = boundsOf(positions);
    let chosen = frame;
    if (!AXIS_FRAMES[chosen]) {
        // A brain is longest from front to back: +Z in glTF's convention, +Y in raw RAS.
        const longest = size.indexOf(Math.max(...size));
        chosen = longest === 1 ? 'ras' : 'gltf';
        if (!exact) warnings.push(longest === 0
            ? 'The mesh is widest along X, so its axes could not be recognised. Check the preview and set them if needed.'
            : `The axes were recognised from the mesh's shape. Check left and right in the preview.`);
    }
    const { toRas, label, mirrors } = AXIS_FRAMES[chosen];
    for (let i = 0; i < positions.length; i += 3) positions.set(toRas(positions[i], positions[i + 1], positions[i + 2]), i);
    const box = boundsOf(positions);
    const length = Math.max(...box.size);
    if (!(length > 0)) throw new Error('This mesh has no size.');
    // Millimetres, metres, or anything else.
    const unit = exact || (length > 0.1 && length < 0.25) ? 1000 : length > 100 && length < 250 ? 1 : 0;
    const offset = box.center.map((c, i) => c * unit - MNI_BOX.center[i]);
    const inPlace = unit > 0 && (exact || Math.hypot(...offset) < MNI_TOLERANCE_MM);
    const scale = unit || MNI_BOX.length / length;
    const shift = inPlace ? [0, 0, 0] : box.center.map((c, i) => MNI_BOX.center[i] - c * scale);
    for (let i = 0; i < positions.length; i += 3) {
        positions.set(mniToEngine(positions[i] * scale + shift[0], positions[i + 1] * scale + shift[1], positions[i + 2] * scale + shift[2]), i);
    }
    const origin = mniToEngine(0, 0, 0);
    for (let i = 0; normals && i < normals.length; i += 3) {
        normals.set(mniToEngine(...toRas(normals[i], normals[i + 1], normals[i + 2])).map((v, axis) => v - origin[axis]), i);
    }
    notes.push(`${label}.`);
    if (inPlace) notes.push(exact ? 'MNI152 coordinates, stated by the file.' : 'Coordinates taken as MNI millimetres.');
    else warnings.push(unit ? 'The mesh is not centred where MNI152 is; it was moved there, so it only roughly matches a parcellation.'
        : 'The mesh has no recognisable units; it was scaled and moved to fit, so it only roughly matches a parcellation.');
    return { frame: chosen, mirrors, notes, warnings };
}

/** Unit length, in place. @param {Float32Array} normals */
function normalise(normals) {
    for (let i = 0; i < normals.length; i += 3) {
        const length = Math.hypot(normals[i], normals[i + 1], normals[i + 2]);
        if (length > 0) for (let axis = 0; axis < 3; axis++) normals[i + axis] /= length;
        else normals[i + 1] = 1;
    }
    return normals;
}

/** Normals from the triangles, weighted by area. @param {Float32Array} positions @param {Uint32Array} indices */
function computeNormals(positions, indices) {
    const normals = new Float32Array(positions.length);
    for (let i = 0; i < indices.length; i += 3) {
        const [a, b, c] = [indices[i] * 3, indices[i + 1] * 3, indices[i + 2] * 3];
        const ux = positions[b] - positions[a], uy = positions[b + 1] - positions[a + 1], uz = positions[b + 2] - positions[a + 2];
        const vx = positions[c] - positions[a], vy = positions[c + 1] - positions[a + 1], vz = positions[c + 2] - positions[a + 2];
        const n = [uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx];
        for (const corner of [a, b, c]) for (let axis = 0; axis < 3; axis++) normals[corner + axis] += n[axis];
    }
    return normalise(normals);
}

/** Six times the volume the triangles enclose; negative when they are inside out. @param {Float32Array} p @param {Uint32Array} indices */
function signedVolume(p, indices) {
    let sum = 0;
    for (let i = 0; i < indices.length; i += 3) {
        const [a, b, c] = [indices[i] * 3, indices[i + 1] * 3, indices[i + 2] * 3];
        sum += p[a] * (p[b + 1] * p[c + 2] - p[b + 2] * p[c + 1]) + p[a + 1] * (p[b + 2] * p[c] - p[b] * p[c + 2]) + p[a + 2] * (p[b] * p[c + 1] - p[b + 1] * p[c]);
    }
    return sum;
}

/** @param {Uint32Array} indices */
function turnInsideOut(indices) {
    for (let i = 0; i < indices.length; i += 3) [indices[i + 1], indices[i + 2]] = [indices[i + 2], indices[i + 1]];
}

/**
 * @typedef {Object} RawCortex
 * @property {Float32Array} positions
 * @property {Float32Array|null} normals
 * @property {Uint32Array} indices
 * @property {Float32Array|null} depth
 * @property {Float32Array|null} region
 */

/** Only the vertices some triangle uses. @param {RawCortex} mesh `indices` is changed in place. @returns {RawCortex} */
function compact({ positions, normals, indices, depth, region }) {
    const [remap, count] = MeshoptSimplifier.compactMesh(indices);
    const pick = (/** @type {Float32Array|null} */ values, size = 1) => {
        if (!values) return null;
        const out = new Float32Array(count * size);
        for (let v = 0; v < remap.length; v++) {
            if (remap[v] === 0xffffffff) continue;
            for (let c = 0; c < size; c++) out[remap[v] * size + c] = values[v * size + c];
        }
        return out;
    };
    return { positions: /** @type {Float32Array} */ (pick(positions, 3)), normals: pick(normals, 3), indices, depth: pick(depth), region: pick(region) };
}

/** Join vertices at the same position, and drop the triangles that collapse. @param {RawCortex} mesh @returns {RawCortex} */
function weld(mesh) {
    const { positions, normals, indices } = mesh;
    const same = MeshoptSimplifier.generatePositionRemap(positions, 3);
    // Flat-shaded files repeat each vertex per triangle: joined, it gets their average.
    if (normals) for (let v = 0; v < same.length; v++) if (same[v] !== v) for (let c = 0; c < 3; c++) normals[same[v] * 3 + c] += normals[v * 3 + c];
    let at = 0;
    const joined = new Uint32Array(indices.length);
    for (let i = 0; i < indices.length; i += 3) {
        const [a, b, c] = [same[indices[i]], same[indices[i + 1]], same[indices[i + 2]]];
        if (a === b || b === c || a === c) continue;
        joined[at++] = a;
        joined[at++] = b;
        joined[at++] = c;
    }
    return compact({ ...mesh, indices: joined.slice(0, at) });
}

/** At most about `maxTriangles`, keeping the shape. Per-vertex values come along. @param {RawCortex} mesh @param {number} maxTriangles */
function simplify(mesh, maxTriangles) {
    const { positions, indices } = mesh;
    if (indices.length / 3 <= maxTriangles) return mesh;
    let [kept] = MeshoptSimplifier.simplify(indices, positions, 3, maxTriangles * 3, 1);
    // It stops at what the shape's topology allows; past that, shape matters less than frame rate.
    if (kept.length / 3 > maxTriangles * 1.2) [kept] = MeshoptSimplifier.simplifySloppy(kept, positions, 3, null, maxTriangles * 3, 1);
    return compact({ ...mesh, indices: kept });
}

/** Sulcal depth of any scale → −1 to 1. @param {Float32Array|null} depth */
function normaliseDepth(depth) {
    if (!depth) return null;
    const sorted = depth.map(Math.abs).sort();
    const top = sorted[Math.floor(sorted.length * 0.98)];
    return top > 0 ? depth.map((v) => Math.max(-1, Math.min(1, v / top))) : null;
}

/**
 * The mesh's own labels as a region table and label volumes.
 * @param {{ positions: Float32Array, normals: Float32Array, indices: Uint32Array, region: Float32Array|null }} mesh
 * @param {unknown} names `[{ value, name }]` from the file.
 */
function parcellationOf(mesh, names) {
    const { region } = mesh;
    if (!region) return null;
    /** @type {Map<number, number[]>} */
    const byValue = new Map();
    region.forEach((value, v) => {
        const label = Math.round(value);
        if (label <= 0) return;
        let votes = byValue.get(label);
        if (!votes) byValue.set(label, votes = new Array(REGION_ZONE_COUNT).fill(0));
        votes[PROCEDURAL_REGIONS[proceduralRegionLabel(mesh.positions[v * 3], mesh.positions[v * 3 + 1], mesh.positions[v * 3 + 2])].zone]++;
    });
    // A handful of distinct values at least, and no more than a byte can name.
    if (!byValue.size || byValue.size >= REGION_TABLE_ROWS) return null;
    const nameOf = new Map(list(names).filter((row) => typeof row?.name === 'string').map((row) => [Number(row.value), row.name.slice(0, 80)]));
    const values = [...byValue.keys()].sort((a, b) => a - b);
    const regions = [{ ...DEFAULT_REGION, name: 'Unlabelled' }, ...values.map((value) => {
        const name = nameOf.get(value) ?? `Label ${value}`;
        const votes = /** @type {number[]} */ (byValue.get(value));
        const zone = zoneFromName(name) ?? votes.indexOf(Math.max(...votes));
        const { decay, diffusion, flowBias } = /** @type {import('./parcellation.js').ImportedRegion} */ (PROCEDURAL_REGIONS.find((row) => row.zone === zone));
        return { name, zone, decay, diffusion, flowBias };
    })];
    const rowOf = new Map(values.map((value, i) => [value, i + 1]));
    const labels = Uint8Array.from(region, (value) => rowOf.get(Math.round(value)) ?? 0);
    return { regions, volumes: Object.fromEntries(SUPPORTED_VOXEL_DIMS.map((dim) => [dim, labelVolumeFromSurface(mesh, labels, dim)])) };
}

/**
 * @param {Blob & { name: string }} file
 * @param {{ frame?: string, maxTriangles: number, progress?: (share: number) => void }} options `frame`: an
 *   AXIS_FRAMES key, or anything else to work it out. `maxTriangles`: what the renderer draws comfortably.
 * @returns {Promise<ImportedCortex>}
 */
export async function importCortex(file, { frame = 'auto', maxTriangles, progress = () => { } }) {
    const { name } = file;
    if (file.size > GLB_LIMITS.fileBytes) throw new Error(`"${name}" is too large to import: the limit for a mesh is ${GLB_LIMITS.fileBytes / 1024 ** 2} MB.`);
    const { json, bin } = readGlbChunks(new Uint8Array(await file.arrayBuffer()), name);
    checkDocument(json, bin.length, name);
    const extras = json.asset?.extras?.[ANATOMY_EXTRAS];
    progress(0.2);
    let document;
    try {
        await MeshoptDecoder.ready;
        document = await new WebIO().registerExtensions([EXTMeshoptCompression, KHRMeshQuantization])
            .registerDependencies({ 'meshopt.decoder': MeshoptDecoder })
            .readJSON({ json: geometryOnly(json), resources: { '@glb.bin': bin } });
    } catch (error) {
        console.warn('[Anatomy] glTF decoding failed:', error);
        throw new Error(`"${name}" is damaged: its contents do not fit together.`);
    }
    progress(0.4);
    const merged = mergeTriangles(document, name);
    const before = merged.indices.length / 3;
    const placed = placeInEngineSpace(merged, { frame, exact: extras?.space === 'MNI152' });
    if (placed.mirrors) turnInsideOut(merged.indices);
    progress(0.6);
    await MeshoptSimplifier.ready;
    const full = weld(merged);
    if (!full.indices.length) throw new Error(`"${name}" has no triangles to show.`);
    if (signedVolume(full.positions, full.indices) < 0) turnInsideOut(full.indices);
    const computed = computeNormals(full.positions, full.indices);
    const normals = full.normals ? normalise(full.normals) : computed;
    // Normals that point inwards, against the triangles they belong to.
    if (normals.reduce((sum, n, i) => sum + n * computed[i], 0) < 0) for (let i = 0; i < normals.length; i++) normals[i] = -normals[i];
    // The labels come from the full surface, so both backends get the same atlas whatever they draw.
    const parcellation = parcellationOf({ ...full, normals }, extras?.regions);
    progress(0.8);
    const { positions, indices, depth, normals: kept } = simplify({ ...full, normals }, maxTriangles);
    const sulcalDepth = normaliseDepth(depth);
    const triangles = indices.length / 3;
    const notes = [...placed.notes];
    if (triangles < before * 0.99) notes.push(`Simplified from ${before.toLocaleString('en')} triangles, to keep the frame rate.`);
    notes.push(sulcalDepth ? 'Sulcal depth shades the folds.' : 'No sulcal depth in the file.');
    if (parcellation) notes.push(`${parcellation.regions.length - 1} labelled regions.`);
    if (typeof extras?.source === 'string') notes.push(`Source: ${extras.source.slice(0, 200)}`);
    return {
        id: idFromFileName(name), positions, normals: /** @type {Float32Array} */ (kept), indices, sulcalDepth, parcellation, frame: placed.frame,
        report: { file: name, summary: `${triangles.toLocaleString('en')} triangles`, notes, warnings: placed.warnings },
    };
}
