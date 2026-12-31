// wasm/tests/golden_step_test.cpp
// [Tensor Physics] Cross-implementation golden test for the C++ neural field.
//
// Runs BrainTensorEngine over each scenario defined in ../../tests/golden-scenario.js
// and compares the result against the matching ../../tests/fixtures/*.bin, which
// the JavaScript reference stepper produced. If the two implementations of
// docs/tensor-physics.md have drifted, this is what catches it.
//
// Deliberately plain C++17 with no Emscripten dependency, so the contract is
// checked in CI on a machine that has only a host compiler:
//
//   bash scripts/test_golden.sh
//
// Every run also prints `hash=` — FNV-1a over the output field's bytes — so
// scripts/test_golden.sh can require *bit-identical* results across builds
// that must not differ at all: -DBTE_THREADS=1/2/3/4 on the host (Phase D
// z-slabs), and the wasm build with and without -msimd128 and with pthreads
// (GOLDEN_WASM=1). The fixture epsilon cannot catch a slab or a SIMD lane that
// is off by an ulp; the hash can. An optional second argument sets the thread
// count at runtime (bte_set_thread_count) — the wasm pthreads build uses it.
//
// apply_scenario() below mirrors GOLDEN_SCENARIO / NEUROMOD_SCENARIO /
// ATLAS_SCENARIO in tests/golden-scenario.js. They
// are small and explicit on purpose: a scenario loaded from JSON would need a
// JSON parser in the test binary, and a scenario baked into the fixture would
// let a silent renaming pass.
//
// §3.1 Each scenario steps with a region atlas, which this test cannot build:
// the engine has no atlas generator (the procedural rules live only in
// src/anatomy/procedural-atlas.js). It uploads the labels and table from
// tests/fixtures/region-atlas-<id>-<dim>.nwra (format: tests/golden-atlases.js)
// through bte_set_region_atlas(), exactly as the JS bridge does at runtime.

#include "../brain_tensor_engine.h"

#include <cmath>
#include <cstddef>
#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <string>
#include <vector>

namespace {

constexpr uint32_t kVoxelDim = 32u;
constexpr uint32_t kSteps = 24u;
constexpr float kDt = 0.016f;
constexpr float kEpsilon = 2e-3f;  // GOLDEN_EPSILON in tests/golden-scenario.js

enum class Scenario { Baseline, Neuromod, Stimuli, Parcellation };

// `atlas` is the region-atlas fixture stem the scenario steps with (its
// `atlas` id in golden-scenario.js; the procedural one when it names none).
struct Fixture { Scenario scenario; const char* name; const char* stem; const char* atlas; };

constexpr Fixture kFixtures[] = {
    {Scenario::Baseline, "baseline-v1", "tensor-field-golden", "region-atlas-procedural-32"},
    {Scenario::Neuromod, "neuromod-v1", "tensor-field-golden-neuromod", "region-atlas-procedural-32"},
    // ATLAS_SCENARIO: the neuromod parameters over the non-box shells atlas.
    {Scenario::Neuromod, "atlas-v1", "tensor-field-golden-atlas", "region-atlas-shells-v1-32"},
    // STIMULI_SCENARIO: the baseline plus four §6.9 extra stimuli.
    {Scenario::Stimuli, "stimuli-v1", "tensor-field-golden-stimuli", "region-atlas-procedural-32"},
};

void apply_scenario(BrainTensorParams& p, Scenario scenario, uint32_t dim)
{
    p.voxelDim = dim;
    p.frequency = 2.0f;
    p.amplitude = 0.5f;
    p.spikeThreshold = 0.6f;
    p.style = 0.0f;
    p.fiberCoupling = 0.5f;
    p.hypoxiaStress = 0.25f;
    p.metabolicRate = 1.1f;
    p.mitochondrialFunction = 0.85f;
    p.fluidActive = 0.4f;
    p.cognitiveLoad = 0.3f;
    p.stress = 0.2f;
    p.heavyMetal = 0.1f;
    p.electricalActive = 0.02f;
    p.mercuryActive = 0.15f;
    p.stimulusPos[0] = 0.4f;
    p.stimulusPos[1] = -0.2f;
    p.stimulusPos[2] = 0.6f;
    p.stimulusActive = 0.8f;
    p.stimulusRadius = 0.45f;
    p.stimulusErase = 0.0f;
    p.synaptiXActive = 0.0f;
    p.aiInfluence = 0.0f;
    p.resonanceThreshold = 0.2f;

    // §3.4 Neuromodulation. The baseline scenario sets the renderer defaults
    // explicitly — a zeroed struct would mean decayRate 0, not "unchanged".
    p.decayRate = 0.96f;
    p.diffusionRate = 0.1f;
    p.retentionBias[0] = 0.5f;
    p.retentionBias[1] = 0.0f;
    p.retentionBias[2] = 0.2f;
    p.retentionBias[3] = 0.2f;
    if (scenario == Scenario::Neuromod || scenario == Scenario::Parcellation) {
        p.decayRate = 0.93f;
        p.diffusionRate = 0.16f;
        p.retentionBias[0] = 1.1f;   // frontal
        p.retentionBias[1] = -0.3f;  // occipital
        p.retentionBias[2] = 0.9f;   // temporal
        p.retentionBias[3] = -0.4f;  // parietal
    }

    if (scenario == Scenario::Parcellation) p.spikeThreshold = 2.0f;  // §6.5 off

    p.stimulusExtraCount = 0u;
    if (scenario == Scenario::Stimuli) {
        static const float extra[8][4] = {
            {-0.5f, 0.3f, -0.4f, 0.6f}, {0.3f, 0.0f, 0.0f, 0.0f},
            {0.5f, -0.1f, 0.6f, 0.5f},  {0.25f, 1.0f, 0.0f, 0.0f},
            {0.0f, 0.0f, 0.0f, 0.0f},   {0.4f, 0.0f, 0.0f, 0.0f},
            {0.1f, 0.8f, 0.2f, 0.2f},   {0.0f, 0.0f, 0.0f, 0.0f},
        };
        p.spikeThreshold = 2.0f;  // §6.5 off
        p.stimulusExtraCount = 4u;
        std::memcpy(p.stimulusExtra, extra, sizeof extra);
    }
}

std::vector<float> load_fixture(const std::string& path, uint32_t expectedCount)
{
    std::FILE* f = std::fopen(path.c_str(), "rb");
    if (!f) {
        std::fprintf(stderr, "[golden] cannot open fixture '%s'\n", path.c_str());
        std::fprintf(stderr, "[golden] regenerate it with: node scripts/gen_tensor_fixture.mjs\n");
        std::exit(2);
    }
    std::vector<float> data(expectedCount);
    const size_t read = std::fread(data.data(), sizeof(float), expectedCount, f);
    std::fclose(f);
    if (read != expectedCount) {
        std::fprintf(stderr, "[golden] fixture holds %zu floats, expected %u\n", read, expectedCount);
        std::exit(2);
    }
    return data;
}

// §3.1 A region atlas as bte_set_region_atlas() takes it.
struct Atlas {
    uint32_t dim = 0u;
    uint32_t rows = 0u;
    std::vector<float> table;     // rows × BTE_REGION_ROW_FLOATS
    std::vector<uint8_t> labels;  // dim³
};

uint32_t read_u32_le(const unsigned char* p)
{
    return static_cast<uint32_t>(p[0]) | (static_cast<uint32_t>(p[1]) << 8) |
           (static_cast<uint32_t>(p[2]) << 16) | (static_cast<uint32_t>(p[3]) << 24);
}

// NWRA v1, little-endian: 'NWRA', u32 version, u32 dim, u32 rows,
// f32[rows × 4] table, u8[dim³] labels (tests/golden-atlases.js).
Atlas load_atlas(const std::string& path)
{
    std::FILE* f = std::fopen(path.c_str(), "rb");
    if (!f) {
        std::fprintf(stderr, "[golden] cannot open region atlas '%s'\n", path.c_str());
        std::fprintf(stderr, "[golden] regenerate it with: node scripts/gen_tensor_fixture.mjs\n");
        std::exit(2);
    }
    std::vector<unsigned char> bytes;
    unsigned char chunk[4096];
    size_t n = 0;
    while ((n = std::fread(chunk, 1, sizeof chunk, f)) > 0) bytes.insert(bytes.end(), chunk, chunk + n);
    std::fclose(f);

    Atlas atlas;
    if (bytes.size() < 16 || std::memcmp(bytes.data(), "NWRA", 4) != 0 || read_u32_le(&bytes[4]) != 1u) {
        std::fprintf(stderr, "[golden] '%s' is not an NWRA v1 region atlas\n", path.c_str());
        std::exit(2);
    }
    atlas.dim = read_u32_le(&bytes[8]);
    atlas.rows = read_u32_le(&bytes[12]);
    const size_t tableFloats = static_cast<size_t>(atlas.rows) * BTE_REGION_ROW_FLOATS;
    const size_t labelCount = static_cast<size_t>(atlas.dim) * atlas.dim * atlas.dim;
    if (bytes.size() != 16 + tableFloats * 4 + labelCount) {
        std::fprintf(stderr, "[golden] '%s' is %zu bytes, expected %zu\n", path.c_str(), bytes.size(),
                     16 + tableFloats * 4 + labelCount);
        std::exit(2);
    }
    atlas.table.resize(tableFloats);
    std::memcpy(atlas.table.data(), &bytes[16], tableFloats * 4);  // little-endian host assumed, as for the .bin fixtures
    atlas.labels.assign(bytes.begin() + static_cast<std::ptrdiff_t>(16 + tableFloats * 4), bytes.end());
    return atlas;
}

void upload_atlas(void* engine, const Atlas& atlas, const char* what)
{
    if (!bte_set_region_atlas(engine, atlas.labels.data(), static_cast<uint32_t>(atlas.labels.size()),
                              atlas.table.data(), atlas.rows)) {
        std::fprintf(stderr, "[golden] bte_set_region_atlas rejected %s\n", what);
        std::exit(1);
    }
}

// 0 = keep the build's default (BTE_THREADS); else bte_set_thread_count().
uint32_t gThreads = 0u;

void* create_engine(uint32_t dim)
{
    void* engine = bte_create(dim);
    if (gThreads > 0u) bte_set_thread_count(engine, gThreads);
    return engine;
}

// FNV-1a 64 over the field's bytes: equal hashes mean bit-identical fields.
uint64_t field_hash(const std::vector<float>& field)
{
    uint64_t h = 1469598103934665603ull;
    const unsigned char* bytes = reinterpret_cast<const unsigned char*>(field.data());
    for (size_t i = 0; i < field.size() * sizeof(float); ++i) {
        h ^= bytes[i];
        h *= 1099511628211ull;
    }
    return h;
}

// Returns 0 on a match, 1 on drift.
int run_fixture(const Fixture& fixture, const std::string& fixtureDir, uint32_t dim)
{
    void* engine = create_engine(dim);
    bte_fill_reference_fiber_affinities(engine);
    const Atlas atlas = load_atlas(fixtureDir + "/" + fixture.atlas + ".nwra");
    if (atlas.dim != dim) {
        std::fprintf(stderr, "[golden] %s.nwra is %u³, the scenario is %u³\n", fixture.atlas, atlas.dim, dim);
        std::exit(2);
    }
    upload_atlas(engine, atlas, fixture.atlas);

    BrainTensorParams params{};
    apply_scenario(params, fixture.scenario, dim);

    for (uint32_t step = 0; step < kSteps; ++step) {
        params.time = static_cast<float>(step) * kDt;
        bte_set_params(engine, &params);
        bte_update(engine);
    }

    const uint32_t count = bte_get_voxel_count(engine);
    std::vector<float> actual(count);
    bte_get_tensor_data(engine, actual.data(), count);
    bte_destroy(engine);

    const std::vector<float> expected = load_fixture(fixtureDir + "/" + fixture.stem + ".bin", count);

    double sumAbs = 0.0;
    float maxAbs = 0.0f;
    uint32_t worstIndex = 0;
    uint32_t overCount = 0;
    for (uint32_t i = 0; i < count; ++i) {
        const float d = std::fabs(actual[i] - expected[i]);
        sumAbs += d;
        if (d > maxAbs) { maxAbs = d; worstIndex = i; }
        if (d > kEpsilon) ++overCount;
    }
    const double meanAbs = sumAbs / static_cast<double>(count);

    std::printf("[golden] %-12s voxels=%u  meanAbsDiff=%.3e  maxAbsDiff=%.3e  epsilon=%.1e  hash=%016llx\n",
                fixture.name, count, meanAbs, static_cast<double>(maxAbs), static_cast<double>(kEpsilon),
                static_cast<unsigned long long>(field_hash(actual)));

    if (overCount > 0) {
        std::fprintf(stderr,
            "[golden] FAIL %s: %u/%u voxels exceed epsilon (worst index %u: C++ %.9f vs JS %.9f).\n"
            "[golden] The C++ engine and src/physics/tensor-field.js have drifted. Both\n"
            "[golden] implement docs/tensor-physics.md — fix the one that left the spec,\n"
            "[golden] and only regenerate the fixture when the spec itself changed.\n",
            fixture.name, overCount, count, worstIndex,
            static_cast<double>(actual[worstIndex]), static_cast<double>(expected[worstIndex]));
        return 1;
    }
    return 0;
}

// No fixture: a 48³ run with every gather path on — fibers, the §6.4 SynaptiX
// reads (the fixtures have synaptiXActive = 0), fluid — and a one-shot
// stimulus mid-run. Only its hash is printed; test_golden.sh compares it across
// thread counts and SIMD/scalar builds, which must agree bit for bit. 48 also
// does not split evenly into 3 slabs, so the uneven partition is exercised.
// §3.1: the labels are a libm-free hash over six rows, so every slab reads a
// different mix of rows (and both flow-bias paths).
void run_invariance()
{
    constexpr uint32_t dim = 48u;
    void* engine = create_engine(dim);
    bte_fill_reference_fiber_affinities(engine);
    const uint32_t count = bte_get_voxel_count(engine);
    {
        Atlas atlas;
        atlas.dim = dim;
        atlas.rows = 6u;
        atlas.table = {
            0.96f, 0.10f, 0.0f, 0.0f,
            0.998f, 0.15f, -1.0f, 1.0f,
            0.92f, 0.04f, 0.0f, 2.0f,
            0.95f, 0.10f, 0.0f, 3.0f,
            0.94f, 0.12f, -0.6f, 4.0f,
            0.975f, 0.20f, 0.5f, 1.0f,
        };
        atlas.labels.resize(count);
        for (uint32_t i = 0; i < count; ++i) atlas.labels[i] = static_cast<uint8_t>(((i * 2246822519u) >> 13) % atlas.rows);
        upload_atlas(engine, atlas, "the invariance atlas");
    }
    std::vector<float> ai(count);
    for (uint32_t i = 0; i < count; ++i) {
        // Deterministic and libm-free, so host and wasm see the same input.
        ai[i] = static_cast<float>((i * 2654435761u) >> 8) / 16777216.0f;
    }
    bte_set_ai_tensor(engine, ai.data(), count);

    BrainTensorParams params{};
    apply_scenario(params, Scenario::Baseline, dim);
    params.synaptiXActive = 1.0f;
    params.aiInfluence = 0.4f;
    params.fiberCoupling = 0.7f;
    for (uint32_t step = 0; step < 12u; ++step) {
        params.time = static_cast<float>(step) * kDt;
        bte_set_params(engine, &params);
        bte_update(engine);
        if (step == 4u) bte_inject_stimulus(engine, -0.3f, 0.2f, 0.1f, 1.2f, 0.3f, 0.0f, 0.9f);
    }
    std::vector<float> actual(count);
    bte_get_tensor_data(engine, actual.data(), count);
    bte_destroy(engine);
    std::printf("[golden] %-12s voxels=%u  (thread/SIMD invariance only — no fixture)  hash=%016llx\n",
                "invariance-48", count, static_cast<unsigned long long>(field_hash(actual)));
}

} // namespace

int main(int argc, char** argv)
{
    // A directory holding the fixtures. (A path to a .bin, the old interface,
    // is accepted too: its directory is used.)
    std::string fixtureDir = (argc > 1) ? argv[1] : "tests/fixtures";
    if (fixtureDir.size() > 4 && fixtureDir.compare(fixtureDir.size() - 4, 4, ".bin") == 0) {
        const size_t slash = fixtureDir.find_last_of('/');
        fixtureDir = (slash == std::string::npos) ? "." : fixtureDir.substr(0, slash);
    }

    if (argc > 2) gThreads = static_cast<uint32_t>(std::atoi(argv[2]));
    {
        void* probe = create_engine(8u);
        std::printf("[golden] threads=%u\n", bte_get_thread_count(probe));
        bte_destroy(probe);
    }

    // The ABI guards the JS bridge also performs at init.
    if (bte_params_byte_size() != sizeof(BrainTensorParams)) {
        std::fprintf(stderr, "[golden] BrainTensorParams size mismatch\n");
        return 1;
    }
    if (bte_params_layout_hash() != BTE_PARAMS_LAYOUT_HASH) {
        std::fprintf(stderr, "[golden] BrainTensorParams layout hash mismatch\n");
        return 1;
    }

    // §3.1 bte_set_region_atlas() validates an upload as a whole and changes
    // nothing on a refusal — what lets the step index the table unchecked.
    {
        void* probe = create_engine(8u);
        std::vector<uint8_t> labels(512u, 1u);
        const float good[8] = {0.96f, 0.1f, 0.0f, 0.0f, 0.998f, 0.15f, -1.0f, 1.0f};
        const float badZone[8] = {0.96f, 0.1f, 0.0f, 0.0f, 0.998f, 0.15f, -1.0f, 5.0f};
        const float gain[8] = {0.96f, 0.1f, 0.0f, 0.0f, 1.01f, 0.15f, -1.0f, 1.0f};
        const bool ok = bte_set_region_atlas(probe, labels.data(), 512u, good, 2u) == 1u
            && bte_set_region_atlas(probe, labels.data(), 512u, good, 1u) == 0u      // label 1 has no row
            && bte_set_region_atlas(probe, labels.data(), 511u, good, 2u) == 0u      // not voxelDim³ labels
            && bte_set_region_atlas(probe, labels.data(), 512u, badZone, 2u) == 0u   // zone out of range
            && bte_set_region_atlas(probe, labels.data(), 512u, gain, 2u) == 0u      // decay above 1
            && bte_set_region_atlas(probe, nullptr, 0u, nullptr, 0u) == 1u;          // clear
        bte_destroy(probe);
        if (!ok) {
            std::fprintf(stderr, "[golden] bte_set_region_atlas accepted an invalid atlas or refused a valid one\n");
            return 1;
        }
    }

    int failures = 0;
    for (const Fixture& fixture : kFixtures) failures += run_fixture(fixture, fixtureDir, kVoxelDim);
    // §3.1 A loaded parcellation at every resolution (tests/parcellation-scenario.js),
    // from the directory scripts/gen_parcellation_fixture.mjs wrote to.
    if (argc > 3) {
        for (uint32_t dim : {32u, 48u, 64u}) {
            const std::string name = "parcellation-" + std::to_string(dim);
            failures += run_fixture({Scenario::Parcellation, name.c_str(), name.c_str(), name.c_str()}, argv[3], dim);
        }
    }
    run_invariance();
    if (failures > 0) return 1;

    std::printf("[golden] PASS: C++ engine matches the JS reference stepper on every fixture.\n");
    return 0;
}
