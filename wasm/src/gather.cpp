// wasm/src/gather.cpp
// [Tensor Physics] §6.3/§6.4 fiber-tract samples of docs/tensor-physics.md —
// every §4.2 nearest-voxel read the tract stages make, for one row (fixed
// y, z; all x) at a time, before the per-voxel step consumes them.
//
// Two things here, both bit-identical to the per-voxel reads they replaced:
//
//  1. **One read where there were two.** §6.4's upVal/downVal sample
//     `w ∓ f·voxelStep` of eng.tensor — exactly §6.3's backward/forward taps
//     (§4.3), on the same field, from the same expression. They are taken once
//     (fwd/bwd) and read by both stages: 3 reads per active slot, not 5, plus
//     one slot-independent centre read per voxel instead of one per slot.
//
//  2. **SIMD address arithmetic.** Under __wasm_simd128__ four voxels' sample
//     positions, cube tests and indices are computed per instruction; the loads
//     themselves stay scalar (baseline simd128 has no gather) and are
//     assembled with wasm_f32x4_make. The tract inputs are four vec4 loads and
//     a 4×4 transpose, since fibers are stored per voxel (dir.xyz, weight).
//
// ***The SIMD and scalar paths are bit-identical, by construction*** — the
// same argument as src/stencil.cpp:
//   - each lane evaluates BrainTensorEngine::sample_index() with the same
//     operations in the same order: (w / BRAIN_RANGE) * 0.5 + 0.5, the six
//     ordered compares, truncation of n · dim, min with dim − 1;
//   - f32x4 add/sub/mul/div are correctly rounded like the scalar ops, and
//     baseline simd128 has no FMA (-mrelaxed-simd stays off);
//   - u32x4.trunc_sat equals static_cast<uint32_t> on [0, dim], the only range
//     an in-cube lane can produce; an out-of-cube lane's index is clamped into
//     the grid (a safe load) and its value replaced by +0.0f, which is what
//     sample() returns there;
//   - a slot is "active" exactly when the scalar loop would not `continue`:
//     !(weight < 0.01f), NaN included.
// Entries of an inactive slot may hold anything (a quad writes all four lanes
// when any one is active); the step never reads them.
//
// The host golden build runs the scalar path; GOLDEN_WASM=1 npm run test:golden
// builds the test with and without -msimd128 against one libm and requires the
// same hash, which pins this file and stencil.cpp together.

#include "engine.h"

#if defined(__wasm_simd128__)
#include <wasm_simd128.h>
#endif

namespace bte {

namespace {

inline float load_or_zero(const std::vector<float>& f, uint32_t i)
{
    return i == BrainTensorEngine::kOutside ? 0.0f : f[i];
}

// One voxel, scalar: the reference both paths are held to.
inline void gather_point(const BrainTensorEngine& eng, const float* fib,
                         float wx, float wy, float wz, float voxelStep,
                         bool withAi, uint32_t x, const FiberRow& out)
{
    out.center[x] = eng.sample(eng.tensor, wx, wy, wz);
    for (uint32_t slot = 0u; slot < FIBER_SLOTS; ++slot) {
        const float* f = fib + slot * 4u;
        if (f[3] < 0.01f) continue;
        const float fx = f[0], fy = f[1], fz = f[2];
        const uint32_t iFwd = eng.sample_index(wx + fx * voxelStep, wy + fy * voxelStep, wz + fz * voxelStep);
        const uint32_t iBwd = eng.sample_index(wx - fx * voxelStep, wy - fy * voxelStep, wz - fz * voxelStep);
        out.fwd[slot][x] = load_or_zero(eng.tensor, iFwd);
        out.bwd[slot][x] = load_or_zero(eng.tensor, iBwd);
        if (withAi) {
            out.aiFwd[slot][x] = load_or_zero(eng.aiTensor, iFwd);
            out.aiBwd[slot][x] = load_or_zero(eng.aiTensor, iBwd);
        }
    }
}

#if defined(__wasm_simd128__)

struct QuadConsts {
    v128_t range, half, zero, one, fdim, dimMax, dim, dim2, threshold;
};

struct QuadIndex {
    v128_t index;    // u32 per lane, always inside the grid
    v128_t outside;  // all-ones where sample_index() would return kOutside
};

// sample_index(), four lanes at a time.
inline QuadIndex sample_index_quad(const QuadConsts& k, v128_t wx, v128_t wy, v128_t wz)
{
    const v128_t nx = wasm_f32x4_add(wasm_f32x4_mul(wasm_f32x4_div(wx, k.range), k.half), k.half);
    const v128_t ny = wasm_f32x4_add(wasm_f32x4_mul(wasm_f32x4_div(wy, k.range), k.half), k.half);
    const v128_t nz = wasm_f32x4_add(wasm_f32x4_mul(wasm_f32x4_div(wz, k.range), k.half), k.half);
    const v128_t outside = wasm_v128_or(
        wasm_v128_or(wasm_v128_or(wasm_f32x4_lt(nx, k.zero), wasm_f32x4_lt(ny, k.zero)),
                     wasm_v128_or(wasm_f32x4_lt(nz, k.zero), wasm_f32x4_gt(nx, k.one))),
        wasm_v128_or(wasm_f32x4_gt(ny, k.one), wasm_f32x4_gt(nz, k.one)));
    const v128_t ix = wasm_u32x4_min(wasm_u32x4_trunc_sat_f32x4(wasm_f32x4_mul(nx, k.fdim)), k.dimMax);
    const v128_t iy = wasm_u32x4_min(wasm_u32x4_trunc_sat_f32x4(wasm_f32x4_mul(ny, k.fdim)), k.dimMax);
    const v128_t iz = wasm_u32x4_min(wasm_u32x4_trunc_sat_f32x4(wasm_f32x4_mul(nz, k.fdim)), k.dimMax);
    const v128_t index = wasm_i32x4_add(wasm_i32x4_add(wasm_i32x4_mul(iz, k.dim2), wasm_i32x4_mul(iy, k.dim)), ix);
    return QuadIndex{index, outside};
}

inline v128_t load_quad(const float* f, const QuadIndex& q)
{
    const v128_t v = wasm_f32x4_make(f[wasm_u32x4_extract_lane(q.index, 0)],
                                     f[wasm_u32x4_extract_lane(q.index, 1)],
                                     f[wasm_u32x4_extract_lane(q.index, 2)],
                                     f[wasm_u32x4_extract_lane(q.index, 3)]);
    return wasm_v128_andnot(v, q.outside);  // out-of-cube lanes read +0.0f
}

// Voxels [x, x+4) of the row; `fib` points at voxel x's first slot.
inline void gather_quad(const BrainTensorEngine& eng, const QuadConsts& k, const float* fib,
                        v128_t wx, v128_t wy, v128_t wz, v128_t step,
                        bool withAi, uint32_t x, const FiberRow& out)
{
    const float* tensor = eng.tensor.data();
    const float* ai = eng.aiTensor.data();
    wasm_v128_store(out.center + x, load_quad(tensor, sample_index_quad(k, wx, wy, wz)));

    for (uint32_t slot = 0u; slot < FIBER_SLOTS; ++slot) {
        // Four voxels' (dir.xyz, weight), transposed to one vector per component.
        const float* s = fib + slot * 4u;
        const v128_t r0 = wasm_v128_load(s);
        const v128_t r1 = wasm_v128_load(s + FIBER_STRIDE);
        const v128_t r2 = wasm_v128_load(s + 2u * FIBER_STRIDE);
        const v128_t r3 = wasm_v128_load(s + 3u * FIBER_STRIDE);
        const v128_t t0 = wasm_i32x4_shuffle(r0, r1, 0, 4, 1, 5);
        const v128_t t1 = wasm_i32x4_shuffle(r0, r1, 2, 6, 3, 7);
        const v128_t t2 = wasm_i32x4_shuffle(r2, r3, 0, 4, 1, 5);
        const v128_t t3 = wasm_i32x4_shuffle(r2, r3, 2, 6, 3, 7);
        const v128_t weight = wasm_i32x4_shuffle(t1, t3, 2, 3, 6, 7);
        // Active where the scalar loop would not `continue`: !(weight < 0.01f).
        if (!wasm_v128_any_true(wasm_v128_not(wasm_f32x4_lt(weight, k.threshold)))) continue;
        const v128_t fx = wasm_i32x4_shuffle(t0, t2, 0, 1, 4, 5);
        const v128_t fy = wasm_i32x4_shuffle(t0, t2, 2, 3, 6, 7);
        const v128_t fz = wasm_i32x4_shuffle(t1, t3, 0, 1, 4, 5);

        const v128_t ox = wasm_f32x4_mul(fx, step);
        const v128_t oy = wasm_f32x4_mul(fy, step);
        const v128_t oz = wasm_f32x4_mul(fz, step);
        const QuadIndex fwd = sample_index_quad(k, wasm_f32x4_add(wx, ox), wasm_f32x4_add(wy, oy), wasm_f32x4_add(wz, oz));
        const QuadIndex bwd = sample_index_quad(k, wasm_f32x4_sub(wx, ox), wasm_f32x4_sub(wy, oy), wasm_f32x4_sub(wz, oz));
        wasm_v128_store(out.fwd[slot] + x, load_quad(tensor, fwd));
        wasm_v128_store(out.bwd[slot] + x, load_quad(tensor, bwd));
        if (withAi) {
            wasm_v128_store(out.aiFwd[slot] + x, load_quad(ai, fwd));
            wasm_v128_store(out.aiBwd[slot] + x, load_quad(ai, bwd));
        }
    }
}

#endif

} // namespace

void gather_fiber_row(const BrainTensorEngine& eng, uint32_t y, uint32_t z,
                      float voxelStep, bool withAi, const FiberRow& out)
{
    const uint32_t dim = eng.voxelDim;
    const size_t rowBase = (static_cast<size_t>(z) * dim + y) * dim;
    const float* fib = eng.fibers.data() + rowBase * FIBER_STRIDE;
    const float* world = eng.axis.world;
    const float wy = world[y];
    const float wz = world[z];

    uint32_t x = 0u;
#if defined(__wasm_simd128__)
    const QuadConsts k{
        wasm_f32x4_splat(BRAIN_RANGE),
        wasm_f32x4_splat(0.5f),
        wasm_f32x4_splat(0.0f),
        wasm_f32x4_splat(1.0f),
        wasm_f32x4_splat(static_cast<float>(dim)),
        wasm_i32x4_splat(static_cast<int32_t>(dim - 1u)),
        wasm_i32x4_splat(static_cast<int32_t>(dim)),
        wasm_i32x4_splat(static_cast<int32_t>(dim * dim)),
        wasm_f32x4_splat(0.01f),
    };
    const v128_t wyv = wasm_f32x4_splat(wy);
    const v128_t wzv = wasm_f32x4_splat(wz);
    const v128_t step = wasm_f32x4_splat(voxelStep);
    for (; x + 4u <= dim; x += 4u) {
        gather_quad(eng, k, fib + static_cast<size_t>(x) * FIBER_STRIDE,
                    wasm_v128_load(world + x), wyv, wzv, step, withAi, x, out);
    }
#endif
    for (; x < dim; ++x) {
        gather_point(eng, fib + static_cast<size_t>(x) * FIBER_STRIDE,
                     world[x], wy, wz, voxelStep, withAi, x, out);
    }
}

} // namespace bte
