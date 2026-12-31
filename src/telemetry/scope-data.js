// @ts-check
// src/telemetry/scope-data.js
// [Telemetry] What the Scope tab computes from field samples. No DOM.
import { csvCell } from '../csv.js';
import { powerSpectrum } from '../bci/eeg-dsp.js';
import { FIELD_REGIONS } from './field-stats.js';

/** @typedef {import('./field-stats.js').FieldStats} FieldStats */
/** @typedef {import('./field-stats.js').RegionStats} RegionStats */
/** @typedef {'mean'|'variance'|'peak'|'active'} ScopeStat */
/** @typedef {'lobes'|'labels'} ScopeGrouping */

/**
 * One row of the scope: a lobe, or a label of the atlas.
 * @typedef {Object} ScopeRow
 * @property {string} name
 * @property {{ region: string }|{ label: number }} target For setRegionHighlight().
 * @property {(sample: FieldStats) => RegionStats} read
 */

/** The last `seconds` of samples, all of one atlas. */
export class ScopeHistory {
    /** @param {number} [seconds] */
    constructor(seconds = 10) {
        this.seconds = seconds;
        /** @type {FieldStats[]} */
        this.samples = [];
    }

    /** @param {FieldStats} sample */
    push(sample) {
        const last = this.samples.at(-1);
        // Another atlas, a restarted clock or a pause in sampling: not the same recording.
        if (last && (last.atlasId !== sample.atlasId || last.labels.length !== sample.labels.length
            || sample.time < last.time || sample.time - last.time > 1)) this.samples = [];
        else if (last && last.time === sample.time) this.samples.pop();
        this.samples.push(sample);
        while (sample.time - this.samples[0].time > this.seconds) this.samples.shift();
    }
}

/**
 * The rows to draw. An atlas can have 256 labels; `limit` keeps the ones that
 * were most active, in the atlas's order.
 * @param {FieldStats[]} samples
 * @param {ScopeGrouping} grouping
 * @param {number} [limit]
 * @returns {ScopeRow[]}
 */
export function scopeRows(samples, grouping, limit = Infinity) {
    if (grouping === 'lobes') {
        return FIELD_REGIONS.map((region) => ({ name: region, target: { region }, read: (sample) => sample.regions[region] }));
    }
    const labels = samples.at(-1)?.labels ?? [];
    const used = labels.map((_, label) => label).filter((label) => labels[label].count > 0);
    if (used.length > limit) {
        /** @type {Map<number, number>} */
        const activity = new Map(used.map((label) => [label, samples.reduce((sum, s) => sum + s.labels[label].human.mean + s.labels[label].ai.mean, 0)]));
        used.sort((a, b) => (activity.get(b) ?? 0) - (activity.get(a) ?? 0));
        used.length = limit;
        used.sort((a, b) => a - b);
    }
    return used.map((label) => ({ name: labels[label].name, target: { label }, read: (sample) => sample.labels[label] }));
}

/**
 * Values at even intervals: samples follow field steps, so theirs are not.
 * @param {number[]} times Rising.
 * @param {number[]} values
 * @param {number} rate Per second.
 * @param {number} count How many, ending at the last sample.
 */
function resampleEvenly(times, values, rate, count) {
    const out = new Float64Array(count);
    const end = times[times.length - 1];
    let i = 0;
    for (let n = 0; n < count; n++) {
        const t = Math.max(times[0], end - (count - 1 - n) / rate);
        while (i < times.length - 2 && times[i + 1] < t) i++;
        const span = times[i + 1] - times[i];
        const mix = span > 0 ? Math.max(0, Math.min(1, (t - times[i]) / span)) : 0;
        out[n] = values[i] + ((values[i + 1] ?? values[i]) - values[i]) * mix;
    }
    return out;
}

/**
 * Amplitude spectrum of a trace, up to half the rate it was sampled at.
 * @param {number[]} times
 * @param {number[]} values
 * @returns {{ hz: number, amplitude: Float64Array }|null} `hz` between bins; null while the trace is too short.
 */
export function traceSpectrum(times, values) {
    const span = times[times.length - 1] - times[0];
    if (times.length < 32 || !(span > 0)) return null;
    const rate = (times.length - 1) / span;
    const count = 2 ** Math.floor(Math.log2(times.length));
    const { hz, power } = powerSpectrum(resampleEvenly(times, values, rate, count), rate);
    return { hz, amplitude: power.map(Math.sqrt) };
}

/**
 * Pearson correlation of every pair of traces; 0 where one is flat.
 * @param {number[][]} traces
 * @returns {number[][]}
 */
export function correlationMatrix(traces) {
    const centred = traces.map((trace) => {
        const mean = trace.reduce((sum, v) => sum + v, 0) / Math.max(1, trace.length);
        const values = trace.map((v) => v - mean);
        return { values, norm: Math.sqrt(values.reduce((sum, v) => sum + v * v, 0)) };
    });
    return centred.map((a) => centred.map((b) => {
        const scale = a.norm * b.norm;
        if (!(scale > 1e-10)) return 0;
        const r = a.values.reduce((sum, v, i) => sum + v * b.values[i], 0) / scale;
        return Math.max(-1, Math.min(1, r));
    }));
}

const CSV_FIELDS = /** @type {const} */ (['mean', 'variance', 'peak', 'active']);

/**
 * Every sample of every region, one per line, and the whole field as `field`.
 * @param {FieldStats[]} samples
 * @param {ScopeGrouping} grouping
 */
export function scopeCsv(samples, grouping) {
    const rows = [...scopeRows(samples, grouping), { name: 'field', read: (/** @type {FieldStats} */ sample) => sample.field }];
    const header = ['simulated_time_s', 'region', ...['human', 'ai'].flatMap((field) => CSV_FIELDS.map((stat) => `${field}_${stat}`)), 'human_ai_cross', 'human_ai_correlation'];
    const lines = samples.flatMap((sample) => rows.map(({ name, read }) => {
        const stats = read(sample);
        return [sample.time, name, ...CSV_FIELDS.map((s) => stats.human[s]), ...CSV_FIELDS.map((s) => stats.ai[s]), stats.cross, stats.correlation].map(csvCell).join(',');
    }));
    return [header.join(','), ...lines].join('\r\n');
}
