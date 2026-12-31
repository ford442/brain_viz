// [SynaptiX] How the human and AI fields' regions move together over a short
// window. Regions are the region atlas's (src/telemetry/field-stats.js), so a
// coupling number is about the same voxels the field's physics calls by that name.
import { FIELD_REGIONS } from './telemetry/field-stats.js';

export const SYNAPTIX_REGIONS = FIELD_REGIONS;

function clamp01(value) {
    return Math.max(0, Math.min(1, value));
}

function positivePearson(samples, region) {
    const count = samples.length;
    if (count < 3) return 0;
    let meanA = 0;
    let meanB = 0;
    for (const sample of samples) {
        meanA += sample.avatarA[region];
        meanB += sample.partner[region];
    }
    meanA /= count;
    meanB /= count;
    let covariance = 0;
    let varianceA = 0;
    let varianceB = 0;
    for (const sample of samples) {
        const da = sample.avatarA[region] - meanA;
        const db = sample.partner[region] - meanB;
        covariance += da * db;
        varianceA += da * da;
        varianceB += db * db;
    }
    if (varianceA < 1e-7 || varianceB < 1e-7) return 0;
    const correlation = covariance / Math.sqrt(varianceA * varianceB);
    // Regional means are diluted across a full anatomical mask; normalize the
    // expected sparse activation range before gating correlation visibility.
    const energyGate = Math.sqrt(clamp01(meanA * 12) * clamp01(meanB * 12));
    return clamp01(Math.max(0, correlation) * energyGate);
}

export class SynaptiXCouplingModel {
    constructor({ windowSeconds = 2, sampleRate = 10 } = {}) {
        this.windowSeconds = windowSeconds;
        this.sampleRate = sampleRate;
        this.samples = [];
        this.lastSampleTime = -Infinity;
        this.enabled = true;
        this.strength = 1;
        this.stats = this.emptyStats();
    }

    emptyStats() {
        return {
            avatarAEnergy: 0,
            partnerEnergy: 0,
            globalCoupling: 0,
            regions: Object.fromEntries(SYNAPTIX_REGIONS.map((name) => [name, 0])),
        };
    }

    /** @param {{enabled?: boolean, strength?: number, windowSeconds?: number}} [options] */
    configure({ enabled, strength, windowSeconds } = {}) {
        if (enabled !== undefined) this.enabled = Boolean(enabled);
        if (strength !== undefined) this.strength = clamp01(Number(strength));
        if (windowSeconds !== undefined) {
            this.windowSeconds = Math.max(0.5, Math.min(10, Number(windowSeconds) || 2));
        }
        this.trim();
    }

    reset() {
        this.samples = [];
        this.lastSampleTime = -Infinity;
        this.stats = this.emptyStats();
    }

    /**
     * Take in one field sample. The window gets at most `sampleRate` of them per
     * simulated second; the energies are always the newest.
     * @param {number} time Simulated seconds. Going back starts a new window.
     * @param {Record<string, number>} avatarAMeans By SYNAPTIX_REGIONS name.
     * @param {Record<string, number>} partnerMeans
     */
    update(time, avatarAMeans, partnerMeans) {
        if (time < this.lastSampleTime) this.reset();
        if (time - this.lastSampleTime >= 0.95 / this.sampleRate) {
            this.lastSampleTime = time;
            this.samples.push({ time, avatarA: avatarAMeans, partner: partnerMeans });
            this.trim();
        }

        const regions = {};
        let couplingSum = 0;
        let energyA = 0;
        let energyB = 0;
        for (const name of SYNAPTIX_REGIONS) {
            regions[name] = this.enabled ? positivePearson(this.samples, name) * this.strength : 0;
            couplingSum += regions[name];
            energyA += avatarAMeans[name];
            energyB += partnerMeans[name];
        }
        this.stats = {
            avatarAEnergy: clamp01(energyA / SYNAPTIX_REGIONS.length) * 100,
            partnerEnergy: clamp01(energyB / SYNAPTIX_REGIONS.length) * 100,
            globalCoupling: couplingSum / SYNAPTIX_REGIONS.length,
            regions,
        };
        return this.stats;
    }

    trim() {
        const maxSamples = Math.max(3, Math.ceil(this.windowSeconds * this.sampleRate));
        while (this.samples.length > maxSamples) this.samples.shift();
    }
}
