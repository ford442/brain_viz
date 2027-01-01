// tests/cortex-builder.js
// Synthetic cortex meshes and GLB files for the importer's tests and
// verification/verify_anatomy.mjs: two folded hemispheres in MNI millimetres, with a
// sulcal depth and a region label per vertex.
import { Document, Logger, WebIO } from '@gltf-transform/core';
import { EXTMeshoptCompression, KHRMeshQuantization } from '@gltf-transform/extensions';
import { MeshoptDecoder, MeshoptEncoder } from 'meshoptimizer';

/** (R, A, S) mm → a file's own axes and units. */
export const FILE_FRAMES = {
    gltf: ([r, a, s]) => [-r / 1000, s / 1000, a / 1000],
    ras: (p) => p,
    lps: ([r, a, s]) => [-r, -a, s],
    mirrored: ([r, a, s]) => [r / 1000, s / 1000, a / 1000],
};

/**
 * @param {number} detail Rows per hemisphere.
 * @returns {{ positions: number[][], normals: number[][], indices: number[], depth: number[], region: number[] }}
 *   Region 1–4 is left front, left back, right front, right back.
 */
export function makeCortex(detail = 40) {
    const mesh = { positions: [], normals: [], indices: [], depth: [], region: [] };
    for (const side of [-1, 1]) {
        const base = mesh.positions.length;
        const columns = detail * 2;
        for (let r = 0; r <= detail; r++) {
            const phi = (r / detail) * Math.PI;
            for (let c = 0; c < columns; c++) {
                const theta = (c / columns) * Math.PI * 2;
                const d = [Math.sin(phi) * Math.cos(theta), Math.sin(phi) * Math.sin(theta), Math.cos(phi)];
                const fold = Math.sin(d[0] * 14) * Math.sin(d[1] * 16) * Math.sin(d[2] * 14);
                const scale = 1 + 0.05 * fold;
                const p = [side * 35 + d[0] * 32 * scale, -17 + d[1] * 85 * scale, 10 + d[2] * 62 * scale];
                mesh.positions.push(p);
                mesh.normals.push(d);
                mesh.depth.push(-fold * 9);
                mesh.region.push((side < 0 ? 1 : 3) + (p[1] < -17 ? 1 : 0));
            }
        }
        for (let r = 0; r < detail; r++) {
            for (let c = 0; c < columns; c++) {
                const a = base + r * columns + c, b = base + r * columns + (c + 1) % columns;
                mesh.indices.push(a, a + columns, b, b, a + columns, b + columns);
            }
        }
    }
    return mesh;
}

/**
 * @param {ReturnType<typeof makeCortex>} mesh
 * @param {{ frame?: string, normals?: boolean, attributes?: boolean, names?: string[]|null, exact?: boolean, meshopt?: boolean, split?: boolean, matrix?: number[] }} [options]
 *   `split`: one vertex per triangle corner, as flat-shaded exports are.
 */
export async function cortexGlb(mesh, { frame = 'gltf', normals = true, attributes = true, names = null, exact = false, meshopt = false, split = false, matrix } = {}) {
    const document = new Document().setLogger(new Logger(Logger.Verbosity.SILENT));
    const buffer = document.createBuffer();
    const toFile = FILE_FRAMES[frame];
    const order = split ? mesh.indices : mesh.positions.map((_, i) => i);
    const accessor = (type, values, ArrayType = Float32Array) => document.createAccessor().setType(type).setArray(new ArrayType(values)).setBuffer(buffer);
    const primitive = document.createPrimitive()
        .setAttribute('POSITION', accessor('VEC3', order.flatMap((i) => toFile(mesh.positions[i]))))
        .setIndices(accessor('SCALAR', split ? order.map((_, i) => i) : mesh.indices, Uint32Array));
    if (normals) primitive.setAttribute('NORMAL', accessor('VEC3', order.flatMap((i) => {
        const n = toFile(mesh.normals[i]);
        const length = Math.hypot(...n);
        return n.map((v) => v / length);
    })));
    if (attributes) {
        primitive.setAttribute('_SULCAL_DEPTH', accessor('SCALAR', order.map((i) => mesh.depth[i])));
        primitive.setAttribute('_REGION', accessor('SCALAR', order.map((i) => mesh.region[i])));
    }
    const node = document.createNode('cortex').setMesh(document.createMesh('cortex').addPrimitive(primitive));
    if (matrix) node.setMatrix(/** @type {any} */ (matrix));
    document.getRoot().setDefaultScene(document.createScene().addChild(node));
    if (names || exact) {
        document.getRoot().getAsset().extras = { neuroWeaver: { ...(exact && { space: 'MNI152' }), source: 'synthetic', regions: (names ?? []).map((name, i) => ({ value: i + 1, name })) } };
    }
    const io = new WebIO().registerExtensions([EXTMeshoptCompression, KHRMeshQuantization]);
    if (meshopt) {
        await Promise.all([MeshoptEncoder.ready, MeshoptDecoder.ready]);
        io.registerDependencies({ 'meshopt.decoder': MeshoptDecoder, 'meshopt.encoder': MeshoptEncoder });
        document.createExtension(EXTMeshoptCompression).setRequired(true).setEncoderOptions({ method: EXTMeshoptCompression.EncoderMethod.QUANTIZE });
    }
    return io.writeBinary(document);
}

/** A GLB with whatever JSON and data a test wants. @param {any} json @param {Uint8Array} [bin] */
export function rawGlb(json, bin = new Uint8Array(0)) {
    const text = new TextEncoder().encode(typeof json === 'string' ? json : JSON.stringify(json));
    const jsonLength = Math.ceil(text.length / 4) * 4;
    const out = new Uint8Array(20 + jsonLength + 8 + bin.length).fill(0x20, 20, 20 + jsonLength);
    const view = new DataView(out.buffer);
    view.setUint32(0, 0x46546c67, true);
    view.setUint32(4, 2, true);
    view.setUint32(8, out.length, true);
    view.setUint32(12, jsonLength, true);
    view.setUint32(16, 0x4e4f534a, true);
    out.set(text, 20);
    view.setUint32(20 + jsonLength, bin.length, true);
    view.setUint32(24 + jsonLength, 0x004e4942, true);
    out.set(bin, 28 + jsonLength);
    return out;
}
