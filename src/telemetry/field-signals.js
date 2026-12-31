// @ts-check
// src/telemetry/field-signals.js
// [Telemetry] The field's own statistics as Live Input Bus sources, so that a
// routine can branch on what the simulation is doing:
//
//     { time: 4, if: 'live.field.frontal.mean > 0.05', type: 'text', … }
//
// `field.<region>.<stat>` for the five lobes and every named label of the atlas
// in effect; `field.<stat>` for the whole volume.
import { FIELD_REGIONS } from './field-stats.js';

/** @typedef {import('./field-stats.js').RegionStats} RegionStats */

const FEATURES = ['mean', 'variance', 'peak', 'active', 'ai_mean', 'correlation'];

/** @param {RegionStats} stats @returns {Record<string, number>} */
const features = (stats) => ({
    mean: stats.human.mean,
    variance: stats.human.variance,
    peak: stats.human.peak,
    active: stats.human.active,
    ai_mean: stats.ai.mean,
    correlation: stats.correlation,
});

/** A region name as a condition can spell it. @param {string} name */
const regionSlug = (name) => name.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '');

/**
 * @param {import('../live-input-bus.js').LiveInputBus} bus
 * @param {Pick<import('../renderer-contract.js').BrainRendererFacade, 'getFieldStats'|'getRegionAtlas'>} renderer
 * @param {{ isPlaying: boolean }} player
 */
export function registerFieldSignals(bus, renderer, player) {
    /** @type {object|null} */
    let atlasRows = null;
    /** @type {string[]} */
    let labelSources = [];

    // Asking for statistics is what has them computed, so ask only while
    // something can read the answer: a playing routine, or a mapping.
    const wanted = () => player.isPlaying || bus.mappings.some((m) => m.enabled && /^field(\.|$)/.test(m.source));
    const sample = (/** @type {(stats: import('./field-stats.js').FieldStats) => RegionStats|undefined} */ pick) => () => {
        const stats = wanted() ? renderer.getFieldStats() : null;
        const region = stats && pick(stats);
        return region ? features(region) : {};
    };
    /** @param {string} id @param {Parameters<typeof sample>[0]} pick */
    const register = (id, pick) => bus.registerSource(id, { hz: 30, features: FEATURES, sample: sample(pick) });

    const syncLabels = () => {
        const { regions } = renderer.getRegionAtlas();
        if (regions === atlasRows) return;
        const isUpdate = atlasRows !== null;
        atlasRows = regions;
        for (const id of labelSources) bus.unregisterSource(id);
        labelSources = [];
        regions.forEach((row, label) => {
            const id = `field.${regionSlug(row.name ?? '')}`;
            // A label called `frontal` means the lobe; of two alike the first counts.
            if (id === 'field.' || bus.sources.has(id)) return;
            register(id, (stats) => stats.labels[label]);
            labelSources.push(id);
        });
        if (isUpdate) window.dispatchEvent(new Event('live-input-features-changed'));
    };

    const whole = sample((stats) => stats.field);
    bus.registerSource('field', { hz: 30, features: FEATURES, sample: () => { syncLabels(); return whole(); } });
    for (const name of FIELD_REGIONS) register(`field.${name}`, (stats) => stats.regions[name]);
    syncLabels();
}
