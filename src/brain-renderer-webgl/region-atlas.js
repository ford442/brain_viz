// @ts-check
// src/brain-renderer-webgl/region-atlas.js
// [Anatomy] The region atlas on the WebGL2 fallback — docs/tensor-physics.md
// §3.1. This backend steps the CPU reference (tensor-sim.js), which reads the
// atlas directly, so there is nothing to upload: setting it is assigning it.
// Mirrors src/brain-renderer/region-atlas.js; both go through
// src/anatomy/atlas-state.js, so `null` and a resolution mismatch mean the
// same thing on either backend.

import { regionAtlasAt } from '../anatomy/atlas-state.js';

/** @param {import('./types.js').WebGLRendererClass} Klass */
export function applyRegionAtlasMethods(Klass) {
    Object.assign(Klass.prototype, /** @satisfies {import('./types.js').WebGLMixin} */ ({
        /**
         * Replaces the region atlas the field steps with. Mirrors
         * `BrainRenderer#setRegionAtlas` (see src/renderer-contract.js).
         *
         * @param {import('../anatomy/region-atlas.js').RegionAtlas|null} atlas
         * @returns {Readonly<import('../anatomy/region-atlas.js').RegionAtlas>} the atlas now in effect, at voxelDim
         */
        setRegionAtlas(atlas) {
            this.regionAtlas = regionAtlasAt(atlas, this.voxelDim);
            this.fieldStats.invalidate();
            return this.regionAtlas;
        },

        /** @returns {Readonly<import('../anatomy/region-atlas.js').RegionAtlas>} The atlas in effect, at voxelDim. */
        getRegionAtlas() {
            return this.regionAtlas;
        },
    }));
}
