// @ts-check
// src/anatomy/loaded-atlas.js
// [Anatomy] A region atlas made from an imported parcellation, and what the
// region-table editor does to one: change a row, export the rows as JSON, and
// apply an exported table to an atlas again.

import { createRegionAtlas, REGION_ROW_LIMITS } from './region-atlas.js';
import { REGION_ZONE_COUNT } from './region-table.js';

/** @typedef {Readonly<import('./region-atlas.js').RegionAtlas>} RegionAtlas */

/** Zone names by number, as the editor and the JSON spell them. */
export const ZONE_NAMES = Object.freeze(['none', 'frontal', 'occipital', 'temporal', 'parietal']);

const TABLE_FORMAT = 'neuro-weaver-region-table';

/**
 * An atlas over label volumes that exist at several resolutions. Each was made
 * from the source file, so changing the field's resolution picks one instead of
 * resampling the current one.
 *
 * @param {{ id: string, volumes: Record<number, Uint8Array>, regions: RegionAtlas['regions'] }} parts
 * @param {number} dim
 * @returns {RegionAtlas}
 */
export function atlasFromVolumes({ id, volumes, regions }, dim) {
    return createRegionAtlas({ id, dim, labels: volumes[dim], regions, generator: (to) => atlasFromVolumes({ id, volumes, regions }, to) });
}

/**
 * The same labels with another table, at every resolution. Throws on a row the
 * field could not step with.
 * @param {RegionAtlas} atlas
 * @param {RegionAtlas['regions']} regions
 * @returns {RegionAtlas}
 */
export function withRegions(atlas, regions) {
    const { id, dim, labels, generator } = atlas;
    return createRegionAtlas({ id, dim, labels, regions, generator: generator && ((to) => withRegions(generator(to), regions)) });
}

/**
 * @param {RegionAtlas} atlas
 * @returns {string} The table, for a person to keep, edit or share. It holds no label volume.
 */
export function exportRegionTable(atlas) {
    return `${JSON.stringify({
        format: TABLE_FORMAT,
        version: 1,
        atlas: atlas.id,
        regions: atlas.regions.map(({ name, zone, decay, diffusion, flowBias }, label) => ({ label, name, zone: ZONE_NAMES[zone], decay, diffusion, flowBias })),
    }, null, 2)}\n`;
}

/** @param {string} text @returns {boolean} Whether this is a table exportRegionTable() wrote. */
export const isRegionTable = (text) => text.slice(0, 200).includes(`"${TABLE_FORMAT}"`);

/**
 * Apply an exported table to `atlas`, row by row: the row with the same name, or
 * the same label when the name is not in the atlas. Untrusted input.
 * @param {RegionAtlas} atlas
 * @param {string} text
 * @returns {{ atlas: RegionAtlas, applied: number, skipped: number }}
 */
export function importRegionTable(atlas, text) {
    let table;
    try {
        table = JSON.parse(text);
    } catch {
        throw new Error('This region table is not valid JSON.');
    }
    if (table?.format !== TABLE_FORMAT || !Array.isArray(table.regions)) throw new Error('This JSON file is not a region table exported from the Anatomy panel.');
    if (table.version !== 1) throw new Error('This region table was exported by a newer version of the app.');
    const rows = atlas.regions.map((row) => ({ ...row }));
    const byName = new Map(rows.map((row, label) => [row.name, label]));
    const sameAtlas = table.atlas === atlas.id;
    let applied = 0;
    for (const entry of table.regions) {
        const label = byName.get(entry?.name) ?? (sameAtlas && Number.isInteger(entry?.label) ? entry.label : -1);
        const row = rows[label];
        if (!row) continue;
        const zone = ZONE_NAMES.indexOf(entry.zone);
        if (zone < 0 || zone >= REGION_ZONE_COUNT) throw new Error(`Region "${row.name}": the zone must be one of ${ZONE_NAMES.join(', ')}.`);
        for (const [key, [low, high]] of Object.entries(REGION_ROW_LIMITS)) {
            const value = entry[key];
            if (typeof value !== 'number' || !(value >= low && value <= high)) throw new Error(`Region "${row.name}": ${key} must be a number from ${low} to ${high}.`);
            /** @type {Record<string, any>} */ (row)[key] = value;
        }
        row.zone = zone;
        applied++;
    }
    if (!applied) throw new Error('No region in this table matches the atlas that is loaded.');
    return { atlas: withRegions(atlas, rows), applied, skipped: table.regions.length - applied };
}
