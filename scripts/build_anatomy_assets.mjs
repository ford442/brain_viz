#!/usr/bin/env node
// scripts/build_anatomy_assets.mjs
// [Anatomy] Build a cortex for the Anatomy panel, reproducibly, from volumes you
// supply: a surface at a level of one or more NIfTI volumes, decimated, with
// sulcal depth and the labels of a parcellation at its vertices. Writes one
// meshopt-compressed .glb in glTF axes and metres.
//
//   node scripts/build_anatomy_assets.mjs --out cortex.glb \
//     --volume GM_probseg.nii.gz --volume WM_probseg.nii.gz --iso 0.5 \
//     --labels parcels_dseg.nii.gz --names parcels_dseg.tsv \
//     --source "Where it is from" --license "Its licence"
//
//   --volume <file>[=weight]   Volumes to add up; the surface is where the sum is --iso.
//   --iso <level>              Default 0.5.
//   --labels <file>            A parcellation on the same space. Optional.
//   --names <file>             Its label table (.tsv, .csv, .txt, .json).
//   --triangles <n>            Default 120000.
//   --smooth <passes>          Default 4.
//   --source, --license        Written into the file. Required: a derived file
//                              without its terms must not be committed.
//
// The volumes must be in MNI152 space (mm). The same inputs give the same bytes.
// The shipped file, its inputs and their licences: public/anatomy/LICENSES.md.
import { createHash } from 'node:crypto';
import { openAsBlob } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { basename, dirname } from 'node:path';
import { parseArgs } from 'node:util';

import { Document, Logger, NodeIO } from '@gltf-transform/core';
import { EXTMeshoptCompression, KHRMeshQuantization } from '@gltf-transform/extensions';
import { MeshoptDecoder, MeshoptEncoder, MeshoptSimplifier } from 'meshoptimizer';

import { ANATOMY_EXTRAS } from '../src/anatomy/cortex-glb.js';
import { readLabelTable } from '../src/anatomy/label-table.js';
import { invertAffine, readNiftiHeader, readNiftiVolume } from '../src/anatomy/nifti.js';
import { fillCore, isosurface, labelsAt, largestPiece, smooth, sulcalDepth, vertexNormals } from './lib/cortex-surface.mjs';

/** How far under the surface to start looking for its label, mm: at the surface, the nearest may be across a sulcus or the midline. */
const LABEL_START_MM = 1.5;
/** How far from there a label may be, mm: half the thickness of the cortex, and a voxel. */
const LABEL_REACH_MM = 4;
/** Relaxation passes that unfold the surface for sulcal depth. */
const UNFOLD_PASSES = 150;
/** Below this depth, mm, there is no cortex to show, only ventricles. The cingulate gyrus reaches about 30 mm. */
const CORE_DEPTH_MM = 34;

/** A file as the importer sees one. @param {string} path */
const openFile = async (path) => Object.assign(await openAsBlob(path), { name: basename(path) });

/** @param {string} path */
async function readVolume(path) {
    const file = await openFile(path);
    const header = await readNiftiHeader(file);
    return { header, values: await readNiftiVolume(file, header) };
}

/**
 * @param {{ volumes: { path: string, weight: number }[], iso?: number, labels?: string|null, names?: string|null, triangles?: number, smoothPasses?: number, source: string, license: string }} options
 * @returns {Promise<{ glb: Uint8Array, triangles: number, vertices: number, regions: number }>}
 */
export async function buildCortex({ volumes, iso = 0.5, labels = null, names = null, triangles = 120000, smoothPasses = 4, source, license }) {
    await Promise.all([MeshoptSimplifier.ready, MeshoptEncoder.ready, MeshoptDecoder.ready]);
    const parts = await Promise.all(volumes.map(({ path }) => readVolume(path)));
    const { header } = parts[0];
    for (const part of parts) {
        if (String(part.header.dims.slice(0, 3)) !== String(header.dims.slice(0, 3)) || part.header.affine.some((v, i) => Math.abs(v - header.affine[i]) > 1e-3)) {
            throw new Error('The volumes are on different grids. Resample them to one grid first.');
        }
    }
    const sum = new Float32Array(parts[0].values.length);
    parts.forEach(({ values }, p) => { for (let i = 0; i < sum.length; i++) sum[i] += values[i] * volumes[p].weight; });
    fillCore(sum, header.dims, header.voxelSize, iso, CORE_DEPTH_MM);
    const dense = smooth(largestPiece(isosurface(sum, header.dims, header.affine, iso)), smoothPasses);
    if (!dense.indices.length) throw new Error(`Nothing crosses the level ${iso}.`);
    const depth = sulcalDepth(dense, UNFOLD_PASSES);

    const normals = vertexNormals(dense);
    const [kept] = MeshoptSimplifier.simplifyWithAttributes(dense.indices, dense.positions, 3, normals, 3, [0.5, 0.5, 0.5], null, triangles * 3, 1);
    const indices = kept.slice();
    const [remap, vertices] = MeshoptEncoder.reorderMesh(indices, true, true);
    const order = new Uint32Array(vertices);
    remap.forEach((to, from) => { if (to !== 0xffffffff) order[to] = from; });
    const pick = (values, size) => Float32Array.from({ length: vertices * size }, (_, i) => values[order[Math.floor(i / size)] * size + (i % size)]);
    const mesh = { positions: pick(dense.positions, 3), normals: pick(normals, 3), depth: pick(depth, 1), indices };

    /** @type {Uint16Array|null} */
    let regions = null;
    /** @type {{ value: number, name: string }[]} */
    let table = [];
    if (labels) {
        const volume = await readVolume(labels);
        regions = labelsAt(mesh.positions.map((p, i) => p - mesh.normals[i] * LABEL_START_MM), { values: volume.values, dims: volume.header.dims, inverse: invertAffine(volume.header.affine) }, LABEL_REACH_MM, 1);
        const byValue = names ? await readLabelTable(await openFile(names)) : new Map();
        table = [...new Set(regions)].filter(Boolean).sort((a, b) => a - b).map((value) => ({ value, name: byValue.get(value) ?? `Label ${value}` }));
    }
    const files = [...volumes.map(({ path }) => path), labels, names].filter((path) => path !== null);
    const sources = await Promise.all(files.map(async (path) => ({ file: basename(path), sha256: createHash('sha256').update(await readFile(path)).digest('hex') })));
    return { glb: await writeGlb(mesh, regions, { source, license, sources, regions: table }), triangles: indices.length / 3, vertices, regions: table.length };
}

/** glTF axes and metres, quantised, meshopt-compressed. */
async function writeGlb(mesh, regions, extras) {
    const document = new Document().setLogger(new Logger(Logger.Verbosity.WARN));
    document.createExtension(KHRMeshQuantization).setRequired(true);
    document.createExtension(EXTMeshoptCompression).setRequired(true).setEncoderOptions({ method: EXTMeshoptCompression.EncoderMethod.QUANTIZE });
    const buffer = document.createBuffer();
    const accessor = (type, array, normalized = false) => document.createAccessor().setType(type).setArray(array).setNormalized(normalized).setBuffer(buffer);
    const snorm = (values, ArrayType, top, scale = 1) => ArrayType.from(values, (v) => Math.round(Math.max(-1, Math.min(1, v / scale)) * top));
    const reach = mesh.positions.reduce((most, v) => Math.max(most, Math.abs(v)), 0);
    const toGltf = (values) => values.map((_, i) => (i % 3 === 0 ? -values[i] : i % 3 === 1 ? values[i + 1] : values[i - 1]));
    const steepest = Float32Array.from(mesh.depth, Math.abs).sort()[Math.floor(mesh.depth.length * 0.98)] || 1;
    const primitive = document.createPrimitive()
        .setAttribute('POSITION', accessor('VEC3', snorm(toGltf(mesh.positions), Int16Array, 32767, reach), true))
        .setAttribute('NORMAL', accessor('VEC3', snorm(toGltf(mesh.normals), Int8Array, 127), true))
        .setAttribute('_SULCAL_DEPTH', accessor('SCALAR', snorm(mesh.depth, Int8Array, 127, steepest), true))
        .setIndices(accessor('SCALAR', mesh.positions.length / 3 > 65535 ? mesh.indices : Uint16Array.from(mesh.indices)));
    if (regions) primitive.setAttribute('_REGION', accessor('SCALAR', regions));
    const scale = reach / 1000;
    const node = document.createNode('cortex').setScale([scale, scale, scale]).setMesh(document.createMesh('cortex').addPrimitive(primitive));
    document.getRoot().setDefaultScene(document.createScene().addChild(node));
    const asset = document.getRoot().getAsset();
    asset.generator = 'neuro-weaver build_anatomy_assets';
    asset.extras = { [ANATOMY_EXTRAS]: { space: 'MNI152', ...extras } };
    return new NodeIO().registerExtensions([EXTMeshoptCompression, KHRMeshQuantization])
        .registerDependencies({ 'meshopt.decoder': MeshoptDecoder, 'meshopt.encoder': MeshoptEncoder }).writeBinary(document);
}

async function main() {
    const { values } = parseArgs({
        options: {
            volume: { type: 'string', multiple: true }, iso: { type: 'string', default: '0.5' }, labels: { type: 'string' }, names: { type: 'string' },
            triangles: { type: 'string', default: '120000' }, smooth: { type: 'string', default: '4' },
            source: { type: 'string' }, license: { type: 'string' }, out: { type: 'string' },
        },
    });
    if (!values.volume?.length || !values.out || !values.source || !values.license) {
        console.error('Usage: node scripts/build_anatomy_assets.mjs --volume <nii.gz>[=weight] … --out <glb> --source <text> --license <text> [--labels <nii.gz> --names <tsv>] [--iso 0.5] [--triangles 120000] [--smooth 4]');
        process.exit(2);
    }
    const volumes = values.volume.map((item) => {
        const [, path, weight] = /** @type {RegExpMatchArray} */ (item.match(/^(.*?)(?:=(-?[\d.]+))?$/));
        return { path, weight: weight ? Number(weight) : 1 };
    });
    const { glb, ...counts } = await buildCortex({
        volumes, iso: Number(values.iso), labels: values.labels ?? null, names: values.names ?? null,
        triangles: Number(values.triangles), smoothPasses: Number(values.smooth), source: values.source, license: values.license,
    });
    await mkdir(dirname(values.out), { recursive: true });
    await writeFile(values.out, glb);
    console.log(`[anatomy] ${values.out}: ${(glb.length / 1024).toFixed(0)} kB, ${counts.triangles} triangles, ${counts.vertices} vertices, ${counts.regions} regions, sha256 ${createHash('sha256').update(glb).digest('hex')}`);
}

if (process.argv[1] && import.meta.url.endsWith(basename(process.argv[1]))) await main();
