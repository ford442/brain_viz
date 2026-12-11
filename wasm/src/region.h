// wasm/src/region.h
// [Tensor Physics] §3 Region, hypoxia, criticality and neuromodulation physics
// of docs/tensor-physics.md.
//
// Inline for the same reason as field_math.h: region_physics() runs once per
// voxel per step.
#pragma once

#include "brain_tensor_params.h"
#include "field_math.h"

#include <algorithm>

namespace bte {

struct RegionPhysics { float decay; float diffusion; float flowBias; };

// §3.1 zone indices — the §3.4 lobes a region-table row can name. 1–4 index
// retentionBias[] as zone - 1.
enum RegionZone : uint32_t {
    ZONE_DEFAULT = 0u, ZONE_FRONTAL = 1u, ZONE_OCCIPITAL = 2u, ZONE_TEMPORAL = 3u, ZONE_PARIETAL = 4u,
};
static_assert(BTE_REGION_ZONE_COUNT == 5u, "the §3.4 zones are Default plus four retentionBias lobes");

// §3.1 One row of the region table: what a voxel's label means to the field.
// The engine has no idea where any lobe is: it reads each voxel's label from
// the atlas uploaded with bte_set_region_atlas(), and the label's row from
// this table. The stylised lobes are one atlas among others, generated in
// src/anatomy/procedural-atlas.js — the only place their rules are written.
struct RegionRow { float decay; float diffusion; float flowBias; uint32_t zone; };

// §3.1 regionPhysics(row, style) — the cyber-style override on top of a row.
// One signature, no zone tests (do not resurrect the coordinate tests or the
// 4-argument neuromodulator fork here: which row a voxel has is the atlas's
// business, and neuromodulation is §3.4, applied on top of this).
inline RegionPhysics region_physics(const RegionRow& row, float style)
{
    if (std::fabs(style - 1.0f) < 0.1f) {   // Cyber mode: digital signal logic
        return RegionPhysics{0.92f, 0.05f, 0.0f};
    }
    return RegionPhysics{row.decay, row.diffusion, row.flowBias};
}

struct HypoxiaPhysics { float decayMod; float diffusionMod; float freqBoost; };

// §3.2 getHypoxiaPhysics()
inline HypoxiaPhysics get_hypoxia_physics(float hypoxiaStress, float metabolicRate,
                                          float mitochondrialFn)
{
    HypoxiaPhysics h{};
    h.decayMod = 0.96f - hypoxiaStress * 0.08f * metabolicRate * (1.0f - mitochondrialFn);
    h.diffusionMod = std::max(0.01f, 1.0f - hypoxiaStress * 0.5f);
    h.freqBoost = hypoxiaStress * 2.0f * (1.0f - hypoxiaStress * 0.5f);
    return h;
}

// §3.3 avalancheCriticality()
inline float avalanche_criticality(float cognitiveLoad, float stress, float fluidActive)
{
    return clamp01(cognitiveLoad * 0.75f + stress * 0.9f + fluidActive * 0.35f);
}

// §3.4 Neuromodulation baselines — the renderer defaults, at which every scale
// is exactly 1. Mirror DECAY_RATE_BASELINE / DIFFUSION_RATE_BASELINE /
// RETENTION_BASELINE in src/physics/tensor-field.js.
constexpr float kDecayRateBaseline = 0.96f;
constexpr float kDiffusionRateBaseline = 0.1f;
constexpr float kRetentionBaseline[4] = {0.5f, 0.0f, 0.2f, 0.2f};

// §3.1 The Default row: no lobe, the §3.4 baselines as physics. The whole
// table of an engine with no atlas uploaded (every voxel reads label 0),
// mirroring DEFAULT_REGION in src/physics/tensor-field.js.
inline RegionRow default_region_row()
{
    return RegionRow{kDecayRateBaseline, kDiffusionRateBaseline, 0.0f, ZONE_DEFAULT};
}

struct Neuromodulation { float lossScale; float diffusionScale; };

// §3.4 The global scales. (1 - d) / (1 - d) and d / d are exactly 1, which is
// what keeps the pre-§3.4 fixture matching at the defaults.
inline Neuromodulation get_neuromodulation(float decayRate, float diffusionRate)
{
    Neuromodulation n{};
    n.lossScale = clampf((1.0f - decayRate) / (1.0f - kDecayRateBaseline), 0.0f, 8.0f);
    n.diffusionScale = clampf(diffusionRate / kDiffusionRateBaseline, 0.0f, 4.0f);
    return n;
}

// §3.4 regionalLoss = exp2(-retention); the Default zone is never modulated.
inline float retention_loss_scale(uint32_t zone, const float retentionBias[4])
{
    if (zone == ZONE_DEFAULT) return 1.0f;
    const float retention = clampf(retentionBias[zone - 1u] - kRetentionBaseline[zone - 1u], -2.0f, 2.0f);
    return std::exp2(-retention);
}

// §3.4 spread(m, s): scales the odds of mix factor m by s; exactly m at s = 1.
inline float spread(float m, float s)
{
    return (m * s) / (1.0f + m * (s - 1.0f));
}

} // namespace bte
