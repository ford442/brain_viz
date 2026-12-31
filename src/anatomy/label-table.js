// @ts-check
// src/anatomy/label-table.js
// [Anatomy] The names that go with a parcellation's numbers: a BIDS or
// TemplateFlow .tsv, a .csv, a FreeSurfer colour table (.txt / .lut) or a .json.
// And what a name says about where the region is: its lobe and its hemisphere.

import { ZONE_DEFAULT, ZONE_FRONTAL, ZONE_OCCIPITAL, ZONE_PARIETAL, ZONE_TEMPORAL } from '../physics/tensor-field.js';

const MAX_TABLE_BYTES = 4 * 1024 ** 2;
const MAX_NAME_LENGTH = 80;

/** Columns a header row may use, in order of preference. */
const VALUE_COLUMNS = ['index', 'value', 'label', 'id', 'intensity', 'parcel'];
const NAME_COLUMNS = ['name', 'region', 'structure', 'labelname', 'label_name', 'label'];

/** @param {string} text */
const clean = (text) => text.trim().replace(/^"(.*)"$/, '$1').replace(/\s+/g, ' ').slice(0, MAX_NAME_LENGTH);

/** @param {string} text @returns {Map<number, string>|null} */
function parseJson(text) {
    let data;
    try {
        data = JSON.parse(text);
    } catch {
        return null;
    }
    if (!data || typeof data !== 'object') return null;
    /** @type {Array<[unknown, unknown]>} */
    const entries = Array.isArray(data)
        ? data.map((row) => [row?.index ?? row?.value ?? row?.id, row?.name ?? row?.label])
        : Object.entries(data);
    return new Map(entries.filter(([value, name]) => value !== undefined && Number.isInteger(Number(value)) && typeof name === 'string')
        .map(([value, name]) => [Number(value), clean(/** @type {string} */ (name))]));
}

/** @param {string} text @returns {Map<number, string>} */
function parseRows(text) {
    const lines = text.split(/\r?\n/).filter((line) => line.trim() && !line.trimStart().startsWith('#'));
    const separator = lines.some((line) => line.includes('\t')) ? /\t/ : lines.every((line) => line.includes(',')) ? /,/ : null;
    /** @type {Map<number, string>} */
    const names = new Map();
    if (!separator) {
        // FreeSurfer: "17  Left-Hippocampus  220 216 20 0", or just "17 Left Hippocampus".
        for (const line of lines) {
            const match = /^\s*(\d+)\s+(.+?)(?:\s+\d+\s+\d+\s+\d+(?:\s+\d+)?)?\s*$/.exec(line);
            if (match) names.set(Number(match[1]), clean(match[2]));
        }
        return names;
    }
    const header = (lines[0] ?? '').split(separator).map((cell) => clean(cell).toLowerCase());
    let value = VALUE_COLUMNS.map((name) => header.indexOf(name)).find((at) => at >= 0) ?? -1;
    let name = NAME_COLUMNS.map((column) => header.indexOf(column)).find((at) => at >= 0 && at !== value) ?? -1;
    const headless = value < 0 || name < 0;
    if (headless) [value, name] = [0, 1];
    for (const line of headless ? lines : lines.slice(1)) {
        const cells = line.split(separator);
        const index = Number(clean(cells[value] ?? '') || NaN);
        if (Number.isInteger(index) && cells[name]?.trim()) names.set(index, clean(cells[name]));
    }
    return names;
}

/**
 * @param {Blob & { name: string }} file
 * @returns {Promise<Map<number, string>>} Label value → name.
 */
export async function readLabelTable(file) {
    if (file.size > MAX_TABLE_BYTES) throw new Error(`"${file.name}" is too large to be a list of region names.`);
    const text = await file.text();
    const names = parseJson(text) ?? parseRows(text);
    if (!names.size) throw new Error(`"${file.name}" has no region names. It needs a number and a name on each line.`);
    return names;
}

/**
 * What a region's name says about its lobe, first match wins. Written for the
 * names in FreeSurfer, Harvard-Oxford, AAL and Schaefer tables. The order puts
 * "precuneus" before "cuneus" and structures outside the cortex first.
 * @type {ReadonlyArray<[RegExp, number]>}
 */
const ZONE_WORDS = Object.freeze([
    [/thalam|caudate|putamen|pallid|accumbens|striat|brain ?stem|midbrain|pons|medulla|cerebell|vermis|ventric|csf|white matter|choroid|chiasm|callos|ventraldc/, ZONE_DEFAULT],
    [/precune|pcun|postcentral|pariet|supramarginal|angular|somatosens|\bpar\b/, ZONE_PARIETAL],
    [/occipital|cune|calcarin|lingual|visual|\bvis\b|\bv[1-6]\b/, ZONE_OCCIPITAL],
    [/tempor|temp ?pole|\btemp\b|fusiform|hippocamp|amygdal|heschl|entorhinal|insul|planum|bankssts/, ZONE_TEMPORAL],
    [/front|precentral|orbit|rectus|opercularis|triangularis|orbitalis|motor|paracentral|\bpfc|\bofc|\bfef\b|\bprcv\b|\bfr ?oper/, ZONE_FRONTAL],
]);

/** Words of a name, lower case: "7Networks_LH_Cont_PFCl_1" → "7networks lh cont pfcl 1". @param {string} name */
const words = (name) => name.replace(/[_\-.]+/g, ' ').toLowerCase();

/** @param {string} name @returns {number|null} A §3.4 zone, or null when the name does not say. */
export function zoneFromName(name) {
    const text = words(name);
    return ZONE_WORDS.find(([pattern]) => pattern.test(text))?.[1] ?? null;
}

/** @param {string} name @returns {'left'|'right'|null} */
export function sideFromName(name) {
    const text = ` ${words(name)} `;
    const left = / (left|lh|l) /.test(text);
    const right = / (right|rh|r) /.test(text);
    return left === right ? null : left ? 'left' : 'right';
}
