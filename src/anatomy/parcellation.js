// @ts-check
// src/anatomy/parcellation.js
// [Anatomy] A NIfTI label volume → a region atlas (docs/anatomy.md → *Loading a
// parcellation*). Runs in the import worker.
//
// The file's label values become rows of the region table: row 0 is everything
// unlabelled, and at most 255 regions follow, because a label is one byte. Each
// field resolution is resampled straight from the file by mode filter, so 64³ is
// never an enlarged 32³.

import { PROCEDURAL_REGIONS, proceduralRegionLabel } from './procedural-atlas.js';
import { DEFAULT_REGION } from '../physics/tensor-field.js';
import { SUPPORTED_VOXEL_DIMS, voxelCountFor } from '../voxel-dim.js';
import { FieldSampling } from './field-sampling.js';
import { sideFromName, zoneFromName } from './label-table.js';
import { readNiftiHeader, readNiftiVolume } from './nifti.js';
import { REGION_TABLE_ROWS, REGION_ZONE_COUNT } from './region-table.js';
import { FIELD_HALF_EXTENT, HEMISPHERE_X, mniToEngine } from './space.js';

/** More distinct values than any parcellation has: the file is an image. */
const MAX_DISTINCT_LABELS = 4096;

/**
 * A cell belongs to a region when at least this share of it is labelled. A cortex
 * is thinner than a cell, so a plain majority would erase most of it.
 */
const MIN_LABELLED_SHARE = 0.25;

/** Most samples along one axis of a cell when mode-filtering. */
const LABEL_SAMPLES = 6;

/**
 * @typedef {Object} ImportedRegion
 * @property {string} name
 * @property {number} zone
 * @property {number} decay
 * @property {number} diffusion
 * @property {number} flowBias
 *
 * @typedef {Object} ImportedParcellation
 * @property {string} id
 * @property {Record<number, Uint8Array>} volumes Labels by field resolution.
 * @property {ImportedRegion[]} regions
 * @property {ImportReport} report
 *
 * @typedef {Object} ImportReport What the panel tells the person.
 * @property {string} file
 * @property {string} summary
 * @property {string[]} notes How the file was read.
 * @property {string[]} warnings
 */

/** @param {string} fileName */
export const idFromFileName = (fileName) => fileName.replace(/\.(nii\.gz|[^.]+)$/i, '').replace(/[^\w\-. ]+/g, '_').slice(0, 80) || 'atlas';

/** One line on where a NIfTI came from and how it is oriented. @param {import('./nifti.js').NiftiHeader} header */
export function describeHeader(header) {
    const size = header.voxelSize.map((v) => +v.toFixed(2));
    const voxels = size[0] === size[1] && size[1] === size[2] ? `${size[0]} mm` : `${size.join(' × ')} mm`;
    return `NIfTI-${header.version}, ${header.dims.join(' × ')} voxels of ${voxels}, ${header.orientation} from its ${header.affineSource}`;
}

/** What to say when a file does not claim to be in MNI space. @param {import('./nifti.js').NiftiHeader} header */
export function spaceWarnings({ space }) {
    return space === 'MNI152' || space === 'template' || space === 'Talairach' ? []
        : [`The header calls its space "${space}", not MNI152. If the preview looks off-centre or tilted, register it to MNI first.`];
}

/**
 * Label values → consecutive indices. 0, negative and NaN are background.
 * @param {import('./nifti.js').NiftiValues} raw
 * @param {import('./nifti.js').NiftiHeader} header
 * @param {string} name
 * @returns {{ indices: Uint16Array, values: number[] }} `values[0]` is the background.
 */
function indexLabels(raw, header, name) {
    const { slope, intercept } = header;
    const indices = new Uint16Array(raw.length);
    const values = [0];
    /** @type {Map<number, number>} */
    const known = new Map([[0, 0]]);
    let fractional = 0, labelled = 0, same = 0;
    let lastValue = NaN, lastIndex = 0;
    for (let v = 0; v < raw.length; v++) {
        const value = Number(raw[v]) * slope + intercept;
        if (value === lastValue) {
            if (lastIndex) { labelled++; same++; }
            indices[v] = lastIndex;
            continue;
        }
        lastValue = value;
        lastIndex = 0;
        if (!(value > 0)) continue;
        labelled++;
        const label = Math.round(value);
        if (Math.abs(value - label) > 1e-3) { fractional++; continue; }
        let index = known.get(label);
        if (index === undefined) {
            index = values.length;
            if (index > MAX_DISTINCT_LABELS) throw new Error(`"${name}" has more than ${MAX_DISTINCT_LABELS} different values, so it is an image, not a parcellation.`);
            values.push(label);
            known.set(label, index);
        }
        indices[v] = lastIndex = index;
    }
    if (!labelled) throw new Error(`"${name}" has no labels: every voxel is 0.`);
    if (fractional > labelled * 1e-3) throw new Error(`"${name}" has fractional values, so it is an image or was interpolated, not a parcellation. Labels must be whole numbers.`);
    // Neighbouring voxels of a region share its label; in a scan they almost never do.
    if (same < labelled * 0.25) throw new Error(`"${name}" looks like a scan, not a parcellation: neighbouring voxels rarely share a value.`);
    return { indices, values };
}

/**
 * Where each label is.
 * @typedef {Object} RegionSite
 * @property {number} count Voxels.
 * @property {[number, number, number]} center Engine space.
 * @property {number} left Voxels in the left hemisphere.
 * @property {number[]} votes Voxels per §3.4 zone of the built-in lobes.
 */

/**
 * @param {Uint16Array} indices
 * @param {import('./nifti.js').NiftiHeader} header
 * @param {number} labels
 * @returns {{ sites: RegionSite[], outside: number }}
 */
function locateRegions(indices, { dims: [ni, nj, nk], affine: m }, labels) {
    const sites = Array.from({ length: labels }, () => /** @type {RegionSite} */ ({ count: 0, center: [0, 0, 0], left: 0, votes: new Array(REGION_ZONE_COUNT).fill(0) }));
    let outside = 0;
    let v = 0;
    for (let k = 0; k < nk; k++) {
        for (let j = 0; j < nj; j++) {
            for (let i = 0; i < ni; i++) {
                const index = indices[v++];
                if (!index) continue;
                const [x, y, z] = mniToEngine(
                    m[0] * i + m[1] * j + m[2] * k + m[3],
                    m[4] * i + m[5] * j + m[6] * k + m[7],
                    m[8] * i + m[9] * j + m[10] * k + m[11],
                );
                const site = sites[index];
                site.count++;
                site.center[0] += x;
                site.center[1] += y;
                site.center[2] += z;
                if (x * HEMISPHERE_X.left > 0) site.left++;
                site.votes[PROCEDURAL_REGIONS[proceduralRegionLabel(x, y, z)].zone]++;
                if (Math.max(Math.abs(x), Math.abs(y), Math.abs(z)) > FIELD_HALF_EXTENT) outside++;
            }
        }
    }
    for (const site of sites) if (site.count) for (let axis = 0; axis < 3; axis++) site.center[axis] /= site.count;
    return { sites, outside };
}

/**
 * Join the smallest regions to the nearest one of the same lobe and hemisphere
 * until the table fits.
 * @param {Array<{ name: string, zone: number, site: RegionSite, joined: number }>} regions Index 0 is label 1.
 * @param {number} most
 * @returns {number[]} The surviving region each region went to.
 */
function joinSmallest(regions, most) {
    const target = regions.map((_, i) => i);
    const alive = new Set(target);
    const side = (/** @type {RegionSite} */ { left, count }) => Math.round((left / count) * 2);
    const bySize = [...target].sort((a, b) => regions[a].site.count - regions[b].site.count || b - a);
    for (const small of bySize) {
        if (alive.size <= most) break;
        const from = regions[small];
        let best = -1, bestDistance = Infinity;
        for (const other of alive) {
            if (other === small) continue;
            const to = regions[other];
            const penalty = (to.zone === from.zone ? 0 : 10) + (side(to.site) === side(from.site) ? 0 : 100);
            const distance = penalty + Math.hypot(...to.site.center.map((c, axis) => c - from.site.center[axis]));
            if (distance < bestDistance) { best = other; bestDistance = distance; }
        }
        alive.delete(small);
        const to = regions[best].site;
        const total = to.count + from.site.count;
        for (let axis = 0; axis < 3; axis++) to.center[axis] = (to.center[axis] * to.count + from.site.center[axis] * from.site.count) / total;
        to.count = total;
        to.left += from.site.left;
        regions[best].joined += 1 + from.joined;
        for (let i = 0; i < target.length; i++) if (target[i] === small) target[i] = best;
    }
    return target;
}

/**
 * The label of every cell of a `dim³` field: the most common one among the cell's
 * samples, or 0 when too little of the cell is labelled. A tie goes to the lower label.
 * @param {Uint8Array} labels Per voxel of the file.
 * @param {import('./nifti.js').NiftiHeader} header
 * @param {number} dim
 */
function modeFilter(labels, header, dim) {
    const out = new Uint8Array(voxelCountFor(dim));
    const counts = new Uint16Array(REGION_TABLE_ROWS);
    /** @type {number[]} */
    const seen = [];
    new FieldSampling(header, dim, LABEL_SAMPLES).forEachCell((cell, voxels) => {
        let labelled = 0;
        for (let s = 0; s < voxels.length; s++) {
            const label = voxels[s] < 0 ? 0 : labels[voxels[s]];
            if (!label) continue;
            if (!counts[label]++) seen.push(label);
            labelled++;
        }
        let best = 0;
        for (const label of seen) {
            if (counts[label] > counts[best] || (counts[label] === counts[best] && label < best)) best = label;
        }
        if (labelled >= voxels.length * MIN_LABELLED_SHARE) out[cell] = best;
        for (const label of seen) counts[label] = 0;
        seen.length = 0;
    });
    return out;
}

/**
 * @param {Blob & { name: string }} file
 * @param {{ names?: Map<number, string>|null, progress?: (share: number) => void }} [options]
 * @returns {Promise<ImportedParcellation>}
 */
export async function importParcellation(file, { names = null, progress = () => { } } = {}) {
    const header = await readNiftiHeader(file);
    if (header.frames > 1) throw new Error(`"${file.name}" is a time series of ${header.frames} volumes. A parcellation is one volume; import this as a recording.`);
    const raw = await readNiftiVolume(file, header);
    progress(0.4);
    const { indices, values } = indexLabels(raw, header, file.name);
    const { sites, outside } = locateRegions(indices, header, values.length);
    progress(0.6);

    // Label index → region, in the order of the file's values so that the table reads like its source.
    const order = values.map((_, index) => index).slice(1).sort((a, b) => values[a] - values[b]);
    let named = 0, placedByName = 0;
    const found = order.map((index) => {
        const given = names?.get(values[index]);
        if (given) named++;
        const name = given ?? `Label ${values[index]}`;
        const byName = given ? zoneFromName(given) : null;
        if (byName !== null) placedByName++;
        const { votes } = sites[index];
        return { name, zone: byName ?? votes.indexOf(Math.max(...votes)), site: sites[index], joined: 0 };
    });
    const swapped = found.filter(({ name, site }) => {
        const side = sideFromName(name);
        return side && (site.left > site.count / 2 ? 'left' : 'right') !== side;
    }).length;
    const sided = found.filter(({ name }) => sideFromName(name)).length;

    const target = joinSmallest(found, REGION_TABLE_ROWS - 1);
    const kept = [...new Set(target)].sort((a, b) => a - b);
    const rowOf = new Map(kept.map((region, i) => [region, i + 1]));
    /** @type {ImportedRegion[]} */
    const regions = [{ ...DEFAULT_REGION, name: 'Unlabelled' }, ...kept.map((i) => {
        const { name, zone, joined } = found[i];
        const { decay, diffusion, flowBias } = /** @type {ImportedRegion} */ (PROCEDURAL_REGIONS.find((row) => row.zone === zone));
        return { name: joined ? `${name} (+${joined} joined)` : name, zone, decay, diffusion, flowBias };
    })];
    const rowOfIndex = new Uint8Array(values.length);
    order.forEach((index, i) => { rowOfIndex[index] = /** @type {number} */ (rowOf.get(target[i])); });
    const labels = Uint8Array.from(indices, (index) => rowOfIndex[index]);

    /** @type {Record<number, Uint8Array>} */
    const volumes = {};
    SUPPORTED_VOXEL_DIMS.forEach((dim, i) => {
        volumes[dim] = modeFilter(labels, header, dim);
        progress(0.6 + (0.4 * (i + 1)) / SUPPORTED_VOXEL_DIMS.length);
    });
    const coarse = SUPPORTED_VOXEL_DIMS[0];
    if (!volumes[coarse].some((label) => label > 0)) {
        throw new Error(`"${file.name}" does not overlap the brain: its labels lie outside MNI space. Register it to MNI152, then import it again.`);
    }
    const shown = new Set(volumes[coarse]);
    const missing = regions.length - regions.filter((_, row) => row === 0 || shown.has(row)).length;

    const notes = [describeHeader(header)];
    if (names) notes.push(`${named} of ${found.length} regions have a name in the table.`);
    notes.push(`Lobes: ${placedByName} from region names, ${found.length - placedByName} from position.`);
    const warnings = spaceWarnings(header);
    if (swapped > sided / 2) warnings.push(`Left and right look swapped: ${swapped} of ${sided} regions named for a side lie on the other one. Check the file's orientation.`);
    if (kept.length < found.length) warnings.push(`${found.length} regions, and the field holds ${REGION_TABLE_ROWS - 1}: the ${found.length - kept.length} smallest were joined to the nearest region of the same lobe and side.`);
    if (missing) warnings.push(`${missing} ${missing === 1 ? 'region is' : 'regions are'} too small to show at ${coarse}³. A higher field resolution shows more.`);
    const total = sites.reduce((sum, site) => sum + site.count, 0);
    if (outside > total * 0.05) warnings.push(`${Math.round((100 * outside) / total)}% of the labelled voxels lie outside the field.`);
    return {
        id: idFromFileName(file.name),
        volumes,
        regions,
        report: { file: file.name, summary: `${kept.length} regions`, notes, warnings },
    };
}
