// wasm/src/atlas.cpp
// [Tensor Physics] §3.1 The region atlas upload of docs/tensor-physics.md.
//
// The engine knows no anatomy: the label volume and region table arrive from
// JavaScript (src/anatomy/region-atlas.js → regionAtlasPayload()), where the
// built-in procedural atlas is generated. This file only checks an upload
// against the bounds the spec gives a row — the same ones
// createRegionAtlas() enforces in JS — so the step can index the table with
// a label without a bounds check per voxel.

#include "engine.h"

namespace bte {

namespace {

// §3.1 row bounds (REGION_ROW_LIMITS in src/anatomy/region-atlas.js). Every
// bound is exactly representable, so a JS value inside one rounds to a float
// inside it: the two validators cannot disagree about a row.
bool row_in_bounds(const float* r)
{
    const float decay = r[0], diffusion = r[1], flowBias = r[2], zone = r[3];
    if (!(decay >= 0.5f && decay <= 1.0f)) return false;
    if (!(diffusion >= 0.0f && diffusion <= 0.25f)) return false;
    if (!(flowBias >= -1.0f && flowBias <= 1.0f)) return false;
    if (!(zone >= 0.0f && zone < static_cast<float>(BTE_REGION_ZONE_COUNT))) return false;
    return std::floor(zone) == zone;
}

} // namespace

bool set_region_atlas(BrainTensorEngine& eng, const uint8_t* labels, uint32_t labelCount,
                      const float* table, uint32_t rows)
{
    if (labelCount == 0u && rows == 0u) {
        eng.regionLabels.clear();
        eng.regionTable.assign(1u, default_region_row());
        return true;
    }
    if (!labels || !table || labelCount != eng.voxelCount) return false;
    if (rows < 1u || rows > BTE_REGION_TABLE_ROWS) return false;
    for (uint32_t i = 0u; i < rows; ++i) {
        if (!row_in_bounds(table + static_cast<size_t>(i) * BTE_REGION_ROW_FLOATS)) return false;
    }
    for (uint32_t i = 0u; i < labelCount; ++i) {
        if (labels[i] >= rows) return false;
    }

    std::vector<RegionRow> next(rows);
    for (uint32_t i = 0u; i < rows; ++i) {
        const float* r = table + static_cast<size_t>(i) * BTE_REGION_ROW_FLOATS;
        next[i] = RegionRow{r[0], r[1], r[2], static_cast<uint32_t>(r[3])};
    }
    eng.regionTable.swap(next);
    eng.regionLabels.assign(labels, labels + labelCount);
    return true;
}

} // namespace bte
