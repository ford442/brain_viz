// wasm/src/engine.h
// [Tensor Physics] Internal header for BrainTensorEngine: the engine state, the
// §4 samplers, and the entry points the C ABI in ../brain_tensor_engine.cpp
// calls. Nothing here is visible to JavaScript — the ABI is
// ../brain_tensor_engine.h.
//
// The engine is split along docs/tensor-physics.md:
//   field_math.h   §1 constants, §2 helpers, §4.1, §8.1 hash
//   region.h       §3 region / hypoxia / criticality / neuromodulation
//   atlas.cpp      §3.1 the region atlas upload (bte_set_region_atlas)
//   stencil.cpp    §6.2 neighbourhood — the explicit-SIMD kernel
//   gather.cpp     §6.3/§6.4 fiber-tract samples — the explicit-SIMD gathers
//   step.cpp       §6 the step, as z-slabs
//   thread_pool.*  Phase D: the fixed pool the slabs run on
//   stimulus.cpp   §6.9 one-shot stimulus (bte_inject_stimulus)
//   affinity.cpp   §7 fiber affinities
// The golden fixture (npm run test:golden) is the acceptance test for every
// file here; a split or a kernel that moves a single ulp shows up in it.
#pragma once

#include "../brain_tensor_engine.h"
#include "field_math.h"
#include "region.h"
#include "thread_pool.h"

#include <algorithm>
#include <vector>

namespace bte {

// §6.2 Per-row stencil outputs, one float per x. Filled by stencil_row(),
// consumed by step(). Lives in the engine so the step allocates nothing.
struct StencilRow {
    float* avg;        // mean of the clamped 6-neighbourhood
    float* gradX;      // central differences
    float* gradY;
    float* gradZ;
    float* gnx;        // (grad + 1e-4) / |grad + 1e-4|
    float* gny;
    float* gnz;
    float* nbrPeak;    // max of the 6 neighbours (the cascade's localPeak, minus the centre)
};
constexpr uint32_t kStencilRowFields = 8u;

// §6.3/§6.4 Per-row fiber-tract samples, one float per x. Filled by
// gather_fiber_row(), consumed by the step. §6.4's up/down samples are §6.3's
// backward/forward ones — the same §4.2 read at the same `w ∓ f·voxelStep` of
// the same field — so they are taken once here and read by both stages, which
// removes two of the five nearest-voxel reads per active slot without moving a
// bit of the result.
struct FiberRow {
    float* center;              // §4.3 sample(tensor, w) — slot-independent
    float* fwd[FIBER_SLOTS];    // sample(tensor, w + f·step): §6.3 forward, §6.4 downVal
    float* bwd[FIBER_SLOTS];    // sample(tensor, w − f·step): §6.3 backward, §6.4 upVal
    float* aiFwd[FIBER_SLOTS];  // the same two points on aiTensor (§6.4 SynaptiX)
    float* aiBwd[FIBER_SLOTS];
};
constexpr uint32_t kFiberRowFields = 1u + 4u * FIBER_SLOTS;

// Everything one slab writes besides its slice of the output: each thread owns
// one, so slabs share no scratch. (The old single `row` was shared, which is
// why a threaded step could not simply call the serial one on a z-range.)
struct SlabScratch {
    StencilRow row;
    FiberRow fiber;
};
constexpr uint32_t kSlabScratchFields = kStencilRowFields + kFiberRowFields;

// Per-step tables of terms that depend on one axis only, filled once per step
// by step.cpp instead of once per voxel. Each entry is the exact expression the
// per-voxel code evaluated, on the exact same inputs, so hoisting it changes no
// bit of the result — it removes dim³ libm calls in favour of dim. (Measured:
// libm sin/cos/exp, not the stencil, are most of a wasm step; docs/wasm-engine.md.)
struct AxisTables {
    float* fluidSinY3;   // §6.8 sin(wy * 3 + ts)
    float* fluidCosY3;   //      cos(wy * 3 - ts)
    float* fluidCosZ2;   //      cos(wz * 2 - ts)
    float* fluidSinZ2;   //      sin(wz * 2 + ts)
    float* fluidCosX3;   //      cos(wx * 3 - ts)
    float* fluidSinX2;   //      sin(wx * 2 + ts)
    float* waveY;        // §6.6 the no-tract traveling wave, a function of y alone
    float* world;        // §4.1 voxel_to_world(i, dim) — fixed per engine, filled at create
};
constexpr uint32_t kAxisTableFields = 8u;

struct BrainTensorEngine {
    uint32_t voxelDim;
    uint32_t voxelCount;
    uint32_t frame;
    BrainTensorParams params;
    std::vector<float> tensor;    // current step
    std::vector<float> scratch;   // destination (never aliases `tensor`)
    std::vector<float> fibers;    // voxelCount * FIBER_STRIDE, empty = isotropic
    std::vector<float> aiTensor;  // voxelCount, empty = no SynaptiX partner
    // §3.1 The region atlas (set_region_atlas). `regionLabels` is empty — every
    // voxel label 0 — or voxelCount bytes, each a valid index into
    // `regionTable`, which always has at least one row: default_region_row()
    // until an atlas is uploaded. Both are replaced together or not at all.
    std::vector<uint8_t> regionLabels;
    std::vector<RegionRow> regionTable;
    // kSlabScratchFields * voxelDim per slab thread, backs `slab`. Sized for
    // kMaxSlabThreads at create and never resized: `slab` points into it.
    std::vector<float> slabStorage;
    SlabScratch slab[kMaxSlabThreads];
    std::vector<float> axisStorage; // kAxisTableFields * voxelDim, backs `axis`
    AxisTables axis;
    uint32_t threads;  // threads a step uses (resolve_thread_count; bte_set_thread_count)

    explicit BrainTensorEngine(uint32_t dim);

    inline uint32_t idx(uint32_t x, uint32_t y, uint32_t z) const
    {
        return z * voxelDim * voxelDim + y * voxelDim + x;
    }

    // §4.2 The voxel a world-space point reads, or kOutside beyond the cube.
    // gather.cpp's SIMD quad is this function, lane for lane.
    static constexpr uint32_t kOutside = 0xffffffffu;
    inline uint32_t sample_index(float wx, float wy, float wz) const
    {
        const float nx = (wx / BRAIN_RANGE) * 0.5f + 0.5f;
        const float ny = (wy / BRAIN_RANGE) * 0.5f + 0.5f;
        const float nz = (wz / BRAIN_RANGE) * 0.5f + 0.5f;
        if (nx < 0.0f || ny < 0.0f || nz < 0.0f || nx > 1.0f || ny > 1.0f || nz > 1.0f) return kOutside;
        const uint32_t x = std::min(voxelDim - 1u, static_cast<uint32_t>(nx * static_cast<float>(voxelDim)));
        const uint32_t y = std::min(voxelDim - 1u, static_cast<uint32_t>(ny * static_cast<float>(voxelDim)));
        const uint32_t z = std::min(voxelDim - 1u, static_cast<uint32_t>(nz * static_cast<float>(voxelDim)));
        return idx(x, y, z);
    }

    // §4.2 Nearest-voxel world-space sample; outside the cube reads as 0.
    inline float sample(const std::vector<float>& f, float wx, float wy, float wz) const
    {
        const uint32_t i = sample_index(wx, wy, wz);
        return i == kOutside ? 0.0f : f[i];
    }

    // §4.4 Trilinear world-space sample — fluid advection only. See spec §8.3:
    // its coordinate comes out of sin/cos, and a nearest-voxel read would turn a
    // 1-ulp libm difference into a whole-voxel difference in the value.
    inline float sample_trilinear(const std::vector<float>& f, float wx, float wy, float wz) const
    {
        const float fdim = static_cast<float>(voxelDim);
        const float gx = ((wx / BRAIN_RANGE) * 0.5f + 0.5f) * fdim - 0.5f;
        const float gy = ((wy / BRAIN_RANGE) * 0.5f + 0.5f) * fdim - 0.5f;
        const float gz = ((wz / BRAIN_RANGE) * 0.5f + 0.5f) * fdim - 0.5f;
        const float fx0 = std::floor(gx), fy0 = std::floor(gy), fz0 = std::floor(gz);
        const float tx = gx - fx0, ty = gy - fy0, tz = gz - fz0;
        const int32_t hi = static_cast<int32_t>(voxelDim) - 1;
        auto cl = [hi](float v) { const int32_t i = static_cast<int32_t>(v); return static_cast<uint32_t>(i < 0 ? 0 : (i > hi ? hi : i)); };
        const uint32_t x0 = cl(fx0), x1 = cl(fx0 + 1.0f);
        const uint32_t y0 = cl(fy0), y1 = cl(fy0 + 1.0f);
        const uint32_t z0 = cl(fz0), z1 = cl(fz0 + 1.0f);
        const float x00 = mixf(f[idx(x0, y0, z0)], f[idx(x1, y0, z0)], tx);
        const float x10 = mixf(f[idx(x0, y1, z0)], f[idx(x1, y1, z0)], tx);
        const float x01 = mixf(f[idx(x0, y0, z1)], f[idx(x1, y0, z1)], tx);
        const float x11 = mixf(f[idx(x0, y1, z1)], f[idx(x1, y1, z1)], tx);
        return mixf(mixf(x00, x10, ty), mixf(x01, x11, ty), tz);
    }
};

// §6.2 Fill `out` for the row (y, z) of `data` (dim³ floats). SIMD under
// __wasm_simd128__, scalar otherwise; the two are bit-identical (see
// stencil.cpp), which is what lets the host-compiled golden test stand in for
// the SIMD build.
void stencil_row(const float* data, uint32_t dim, uint32_t y, uint32_t z, const StencilRow& out);

// §4.3 sampleDirectionalActivity() — the biased 3-tap read along a fiber, from
// samples already taken (gather_fiber_row): `center` at w, `forward` at
// w + f·step and `backward` at w − f·step. The tap order and weights are the
// spec's; the samples' provenance does not change a bit of the result.
inline float directional_mix(float center, float forward, float backward)
{
    return center * 0.34f + std::max(forward, backward) * 0.46f + std::min(forward, backward) * 0.20f;
}

// §6.3/§6.4 Fill `out` with the fiber-tract samples of row (y, z) of
// eng.tensor (and of eng.aiTensor when `withAi`). Explicit SIMD under
// __wasm_simd128__, scalar otherwise, bit-identical (see gather.cpp). Requires
// fibers (eng.fibers sized voxelCount * FIBER_STRIDE). Entries for a slot whose
// weight is < 0.01 may be left unwritten: the step never reads them.
void gather_fiber_row(const BrainTensorEngine& eng, uint32_t y, uint32_t z,
                      float voxelStep, bool withAi, const FiberRow& out);

// §6 Advance the field one step: the per-step prologue, then the voxels as
// min(eng.threads, voxelDim) z-slabs on the slab pool, then the serial
// epilogue (swap, frame += 1). Bit-identical at every thread count.
void step(BrainTensorEngine& eng);

// §6.9 One-shot Gaussian stimulus applied to the current field.
void inject_stimulus(BrainTensorEngine& eng, float x, float y, float z,
                     float intensity, float radius, float erase, float mitochondrialFn);

// §3.1 Replace the engine's region atlas with `labelCount` labels and `rows`
// table rows of BTE_REGION_ROW_FLOATS floats. Validates everything first and
// returns false — changing nothing — on a label count other than voxelCount,
// a row count outside [1, BTE_REGION_TABLE_ROWS], a row outside the §3.1
// bounds, or a label with no row. labelCount == 0 && rows == 0 clears it.
bool set_region_atlas(BrainTensorEngine& eng, const uint8_t* labels, uint32_t labelCount,
                      const float* table, uint32_t rows);

// §7.1 Normalise affinity directions in place (once, at upload).
void normalize_fiber_affinities(std::vector<float>& fibers);

// §7.2 Fill eng.fibers with the deterministic reference tract field.
void fill_reference_fiber_affinities(BrainTensorEngine& eng);

} // namespace bte
