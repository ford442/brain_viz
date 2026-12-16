// @ts-check
// [Personality] Applies personality records to a live renderer through the
// existing paths only (CLAUDE.md §3a/§3b — no new uniforms, no new field
// effect, nothing backend-specific beyond what the facade offers):
//
//   human / avatar A  — setVoxelData(seed field) + setParams(neuromodulator
//                       profile) + a sustain driver that keeps re-exciting the
//                       record's lobes with injectStimulus(), so the field
//                       settles into the personality's shape instead of
//                       decaying back to the default
//   partner / AI side — a looping resting-state frame sequence played by
//                       SynaptiXEngine (loadFrameSequence + playFrames)
//
// The human side is what Organic, Cyber, Connectome and Heatmap draw; style 4
// (SynaptiX) draws both, so "captured user on the left, character on the
// right" is loadHuman(user) + loadPartner(character).

import { neuromodulatorProfileToParams } from '../neuromodulators.js';
import {
    expandPersonalityField,
    personalityPartnerFrames,
    personalitySustainTargets,
    resolveNeuromodulatorProfile,
} from './expand.js';

/** @typedef {Readonly<import('./schema.js').PersonalityRecord>} PersonalityRecord */

/**
 * The renderer surface used here: the shared facade plus two optional
 * runtime fields both backends carry (tensor playback flag, WASM engine).
 * @typedef {import('../renderer-contract.js').AppRenderer & {
 *   tensorPlaybackMode?: boolean,
 *   wasmEngine?: {available?: boolean, setTensorData?: (data: Float32Array) => unknown},
 * }} PersonalityRenderer
 */

/**
 * The SynaptiXEngine methods used for the partner side.
 * @typedef {Object} PersonalitySynaptiX
 * @property {(frames: Float32Array[]) => void} loadFrameSequence
 * @property {(index: number) => void} scrubToFrame
 * @property {(rate?: number) => void} playFrames
 * @property {() => void} pauseFrames
 * @property {Float32Array[]} frameSequence
 * @property {Float32Array[]} avatarFrameSequence
 * @property {string} lastSourceInfo
 */

/** Minimum gap between two sustain injections (ms): the stimulus is one uniform slot. */
const MIN_SUSTAIN_INTERVAL_MS = 140;

export class PersonalityController {
    /**
     * @param {PersonalityRenderer} renderer
     * @param {PersonalitySynaptiX|null} [synaptix]
     */
    constructor(renderer, synaptix = null) {
        this.renderer = renderer;
        this.synaptix = synaptix;
        /** @type {PersonalityRecord|null} */
        this.human = null;
        /** @type {PersonalityRecord|null} */
        this.partner = null;
        /** Sustain driver on/off (the panel's checkbox). */
        this.sustainEnabled = true;
        /** @type {Array<{center: [number, number, number], weight: number, radius: number}>} */
        this._targets = [];
        this._targetIndex = 0;
        this._lastInjection = 0;
        this._humanDim = 0;
        this._partnerDim = 0;
        /** @type {Array<(state: ReturnType<PersonalityController['getState']>) => void>} */
        this._listeners = [];
    }

    /** @param {(state: ReturnType<PersonalityController['getState']>) => void} fn */
    onChange(fn) {
        this._listeners.push(fn);
    }

    _emit() {
        const state = this.getState();
        for (const fn of this._listeners) fn(state);
    }

    _atlas() {
        try {
            return this.renderer.getRegionAtlas?.() ?? null;
        } catch {
            return null; // expand.js falls back to the procedural atlas
        }
    }

    /**
     * Seed the human field (avatar A) with `record` and put the field under
     * its neuromodulator profile.
     * @param {PersonalityRecord} record
     * @param {{applyProfile?: boolean}} [options]
     * @returns {Float32Array} the seed field written
     */
    loadHuman(record, { applyProfile = true } = {}) {
        const r = this.renderer;
        const dim = r.voxelDim;
        const atlas = this._atlas();
        const field = expandPersonalityField(record, { dim, atlas });

        // A paired phantom or BCI/tensor playback would overwrite the seed on
        // its next frame; hand the field back to the stepper.
        if (this.synaptix && this.synaptix.avatarFrameSequence.length) this.synaptix.avatarFrameSequence = [];
        r.tensorPlaybackMode = false;

        r.setVoxelData(field);
        // In WASM mode the C++ engine owns the field and would step the old
        // one; seed it too (same thing enableWasmMode() does on a switch).
        if (r.wasmMode && r.wasmEngine?.available) r.wasmEngine.setTensorData?.(field);

        if (applyProfile) r.setParams(neuromodulatorProfileToParams(resolveNeuromodulatorProfile(record)));

        this.human = record;
        this._humanDim = dim;
        this._targets = personalitySustainTargets(record, { dim, atlas });
        this._targetIndex = 0;
        this._lastInjection = 0;
        this._emit();
        return field;
    }

    /**
     * Play `record` as the SynaptiX partner (AI side).
     * @param {PersonalityRecord} record
     * @returns {boolean} false when there is no SynaptiX engine
     */
    loadPartner(record) {
        const sx = this.synaptix;
        if (!sx) return false;
        const dim = this.renderer.voxelDim;
        const { frames, framesPerSecond } = personalityPartnerFrames(record, { dim, atlas: this._atlas() });
        sx.loadFrameSequence(frames);
        sx.scrubToFrame(0);
        sx.playFrames(framesPerSecond);
        sx.lastSourceInfo = `Personality: ${record.name}`;
        this.partner = record;
        this._partnerDim = dim;
        this._emit();
        return true;
    }

    /** Stop driving the human side (the field keeps evolving on its own). */
    clearHuman() {
        this.human = null;
        this._targets = [];
        this._emit();
    }

    /** Stop the partner sequence and blank the partner tensor. */
    clearPartner() {
        if (this.partner && this.synaptix) {
            this.synaptix.pauseFrames();
            this.synaptix.loadFrameSequence([]);
            this.renderer.setPartnerTensorData(new Float32Array(this.renderer.voxelCount));
            this.synaptix.lastSourceInfo = 'No partner tensor loaded';
        }
        this.partner = null;
        this._emit();
    }

    /**
     * Per-frame tick from the main update loop: follows a field-resolution
     * change, and runs the sustain driver.
     * @param {number} timestamp - rAF timestamp (ms)
     */
    update(timestamp) {
        const dim = this.renderer.voxelDim;
        if (this.partner && this._partnerDim !== dim) this.loadPartner(this.partner);
        if (this.human && this._humanDim !== dim) {
            // setVoxelDim() resampled the live field already; only the
            // driver's targets depend on the atlas resolution.
            this._humanDim = dim;
            this._targets = personalitySustainTargets(this.human, { dim, atlas: this._atlas() });
        }

        const record = this.human;
        if (!record || !this.sustainEnabled || this._targets.length === 0) return;
        const { sustain, rhythm } = record.seed;
        if (sustain <= 0) return;
        if (this.renderer.tensorPlaybackMode) return; // something else is driving the field

        // One sweep over every target per rhythm cycle.
        const interval = Math.max(MIN_SUSTAIN_INTERVAL_MS, 1000 / (rhythm.hz * this._targets.length));
        if (timestamp - this._lastInjection < interval) return;
        this._lastInjection = timestamp;

        const target = this._targets[this._targetIndex % this._targets.length];
        this._targetIndex++;
        const phase = Math.sin((timestamp / 1000) * rhythm.hz * Math.PI * 2);
        const intensity = sustain * target.weight * (1.2 + 0.6 * rhythm.depth * phase);
        if (intensity <= 0.02) return;
        const [x, y, z] = target.center;
        this.renderer.injectStimulus(x, y, z, intensity, 0.5, target.radius);
    }

    getState() {
        return {
            human: this.human ? { id: this.human.id, name: this.human.name } : null,
            partner: this.partner ? { id: this.partner.id, name: this.partner.name } : null,
            sustainEnabled: this.sustainEnabled,
            sustainTargets: this._targets.length,
        };
    }
}
