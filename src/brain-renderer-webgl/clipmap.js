// @ts-check
// src/brain-renderer-webgl/clipmap.js
// [Clipmap] The shared clipmap/timing facade on the WebGL2 fallback.
//
// The fine brick and the cortical patch are WebGPU-only (docs/webgl-fallback.md
// capability matrix): this backend steps the whole coarse field on the CPU
// every step, and a 64³ fine brick on top would be another 262k voxels of
// scalar JS per frame — the opposite of what a fallback is for. So these
// methods exist (app code calls them without a capability check, like every
// facade method) but report the brick as unsupported, and setClipmapOptions()
// records options without enabling anything. Coarse setVoxelDim() is
// unchanged here.
//
// getFrameTimings() reports what this backend can actually measure: the rAF
// frame interval and the CPU field step, never GPU time.

import { DEFAULT_CLIPMAP_OPTIONS, mergeClipmapOptions } from '../clipmap/clipmap-controller.js';

const UNSUPPORTED_REASON =
    'The fine brick is WebGPU-only: the WebGL2 fallback steps the coarse field on the CPU (docs/webgl-fallback.md).';

/** @param {import('./types.js').WebGLRendererClass} Klass */
export function applyClipmapMethods(Klass) {
    Object.assign(Klass.prototype, /** @satisfies {import('./types.js').WebGLMixin} */ ({
        setClipmapOptions(options = {}) {
            this._clipmapOptions = mergeClipmapOptions(this._clipmapOptions ?? { ...DEFAULT_CLIPMAP_OPTIONS }, options);
            return false;
        },

        getClipmapState() {
            return {
                supported: false,
                reason: UNSUPPORTED_REASON,
                backend: 'webgl',
                active: false,
                mode: 'off',
                options: { ...(this._clipmapOptions ?? DEFAULT_CLIPMAP_OPTIONS) },
            };
        },

        getFrameTimings() {
            return {
                backend: 'webgl',
                gpuTimestamps: false,
                renderMs: null,
                computeMs: null,
                totalMs: null,
                fieldMs: null,
                brickMs: null,
                sceneMs: null,
                postMs: null,
                statsMs: null,
                cpuFrameMs: this._lastIntervalMs ?? null,
                cpuEncodeMs: null,
                // The CPU reference stepper's own cost — the number that scales with voxelDim³ here.
                cpuFieldStepMs: this._lastFieldStepMs ?? null,
                cpuStatsMs: this._lastFieldStatsMs,
                budgetMs: null,
                pressure: 0,
                lodLoad: Math.max(0, Math.min(1, Number(this.params?.cognitiveLoad) || 0)),
                source: 'interval',
            };
        },
    }));
}
