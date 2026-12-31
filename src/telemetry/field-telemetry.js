// @ts-check
// src/telemetry/field-telemetry.js
// [Telemetry] The telemetry half of the renderer facade, the same on both
// backends (src/renderer-contract.js): the sampler does the work, each backend
// feeds it. Both constructors create `fieldStats` and `regionHighlight`.
import { ZONE_REGIONS } from './field-stats.js';
import { REGION_TABLE_ROWS } from '../anatomy/region-table.js';

/**
 * The highlighted region as one number, which is also the `regionHighlight`
 * render uniform: 0 is none, n > 0 the label n − 1, n < 0 the zone −n − 1.
 * @param {{ label: number }|{ region: string }|null} target
 */
function highlightCode(target) {
    if (!target) return 0;
    if ('region' in target) {
        const zone = ZONE_REGIONS.indexOf(target.region);
        if (zone < 0) throw new Error(`[Field Stats] unknown region "${target.region}".`);
        return -(zone + 1);
    }
    const { label } = target;
    if (!Number.isInteger(label) || label < 0 || label >= REGION_TABLE_ROWS) throw new Error(`[Field Stats] unknown region label ${label}.`);
    return label + 1;
}

/** @param {number} code @param {number} label @param {number} zone */
export function isHighlighted(code, label, zone) {
    return code > 0 ? label === code - 1 : code < 0 && zone === -code - 1;
}

/** @param {{ prototype: any }} Target */
export function applyFieldTelemetryMethods(Target) {
    /** @type {import('../renderer-contract.js').BrainRendererFacade['getFieldStats']} */
    Target.prototype.getFieldStats = function() {
        return this.fieldStats.poll();
    };

    /** @type {import('../renderer-contract.js').BrainRendererFacade['subscribeFieldStats']} */
    Target.prototype.subscribeFieldStats = function(fn, options) {
        return this.fieldStats.subscribe(fn, options);
    };

    /** @type {import('../renderer-contract.js').BrainRendererFacade['setRegionHighlight']} */
    Target.prototype.setRegionHighlight = function(target) {
        this.regionHighlight = highlightCode(target);
    };
}
