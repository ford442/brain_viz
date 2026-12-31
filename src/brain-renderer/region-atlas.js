// @ts-check
// src/brain-renderer/region-atlas.js
// [Anatomy] The region atlas on the WebGPU backend — docs/tensor-physics.md §3.1.
//
// Two GPU resources carry it:
//   - regionLabelTexture: an r8uint 3D texture, voxelDim³, one label per voxel.
//     Its size is a function of voxelDim, so it is created by
//     createTensorStorageBuffers() and rebuilt by setVoxelDim() (CLAUDE.md §3c);
//   - regionTableBuffer: a uniform array of REGION_TABLE_ROWS vec4 rows
//     (decay, diffusion, flowBias, zone), dim-independent.
// The coarse step (bindings 5/6), the brick step (7/8) and the render
// pipelines (7/8 — the mesh and fiber vertex shaders) all bind both. A
// texture and a uniform rather than two storage buffers: the coarse step
// already binds the 4 storage buffers compatibility mode allows per stage, and
// the vertex stage cannot read storage there (docs/webgl-fallback.md).
//
// Changing the atlas at the same resolution only rewrites the two resources'
// contents, so no bind group is rebuilt. The WASM engine, when on, gets the
// same atlas through bte_set_region_atlas().

import { regionAtlasAt } from '../anatomy/atlas-state.js';
import { packRegionTable, regionAtlasPayload } from '../anatomy/region-atlas.js';
import { REGION_TABLE_BYTE_SIZE } from '../anatomy/region-table.js';

export function applyRegionAtlasMethods(Target) {
    /**
     * [Field Resolution] (Re)creates the voxelDim³ label texture and uploads
     * the current atlas's labels. Called from createTensorStorageBuffers().
     */
    Target.prototype.createRegionLabelTexture = function() {
        const dim = this.voxelDim;
        this.regionLabelTexture = this.device.createTexture({
            label: 'region-labels',
            size: [dim, dim, dim],
            dimension: '3d',
            format: 'r8uint',
            usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
        });
        this.writeRegionLabels();
    };

    /** Creates the region table uniform and uploads the current atlas's rows. */
    Target.prototype.createRegionTableBuffer = function() {
        this.regionTableBuffer = this.device.createBuffer({
            label: 'region-table',
            size: REGION_TABLE_BYTE_SIZE,
            usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
        });
        this.writeRegionTable();
    };

    Target.prototype.writeRegionLabels = function() {
        const dim = this.voxelDim;
        this.device.queue.writeTexture(
            { texture: this.regionLabelTexture },
            this.regionAtlas.labels,
            { bytesPerRow: dim, rowsPerImage: dim },
            [dim, dim, dim]
        );
    };

    Target.prototype.writeRegionTable = function() {
        this.device.queue.writeBuffer(this.regionTableBuffer, 0, packRegionTable(this.regionAtlas.regions));
    };

    /**
     * Replaces the region atlas every stepper and the render shaders read
     * (§3.1). `null` restores the procedural default. An atlas at another
     * resolution is brought to the field's (regenerated or mode-filtered); an
     * invalid one throws before anything changes.
     *
     * @param {import('../anatomy/region-atlas.js').RegionAtlas|null} atlas
     * @returns {Readonly<import('../anatomy/region-atlas.js').RegionAtlas>} the atlas now in effect, at voxelDim
     */
    Target.prototype.setRegionAtlas = function(atlas) {
        const next = regionAtlasAt(atlas, this.voxelDim);
        this.regionAtlas = next;
        this.fieldStats.invalidate();
        if (this.device && this.regionLabelTexture && this.regionTableBuffer) {
            this.writeRegionLabels();
            this.writeRegionTable();
        }
        if (this.wasmEngine?.available) this.wasmEngine.setRegionAtlas(regionAtlasPayload(next));
        return next;
    };

    /** @returns {Readonly<import('../anatomy/region-atlas.js').RegionAtlas>} The atlas in effect, at voxelDim. */
    Target.prototype.getRegionAtlas = function() {
        return this.regionAtlas;
    };
}
