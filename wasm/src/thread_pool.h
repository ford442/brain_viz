// wasm/src/thread_pool.h
// [Tensor Physics] Phase D: the fixed worker pool that runs the §6 step as
// z-slabs (docs/wasm-engine.md → "Threads", docs/field-resolution.md §9).
//
// The step is embarrassingly parallel: every voxel reads only the previous
// field (eng.tensor), the fiber/AI inputs and per-step constants, and writes
// only its own cell of the next field. There are no global reductions and the
// noise is the stateless hash_voxel(x, y, z, frame + salt). So a slab needs no
// reduction step, and the output is bit-identical at any thread count —
// npm run test:golden builds -DBTE_THREADS=1/2/3/4 and requires one hash.
//
// Keep it that way. A future stage that needs a global statistic must compute
// per-slab partials and reduce them in a fixed slab order on the caller, never
// with an atomic accumulator (whose order depends on scheduling).
//
// Determinism comes before throughput: slab i always runs on the same thread,
// there is no work stealing, and the caller waits at one barrier per step.
#pragma once

#include <cstdint>

// BTE_THREADS: the default number of threads a new engine steps with.
//   0  auto — min(hardware_concurrency - 1, kMaxSlabThreads), at least 1:
//      one core is left for the browser's main thread.
//   N  exactly N (clamped to [1, kMaxSlabThreads]).
// A pthreads wasm build defaults to auto; every other build to 1 (serial), so
// the plain host golden build is the single-threaded step it always was.
// bte_set_thread_count() overrides it per engine at runtime.
#ifndef BTE_THREADS
#  if defined(__EMSCRIPTEN_PTHREADS__)
#    define BTE_THREADS 0
#  else
#    define BTE_THREADS 1
#  endif
#endif

namespace bte {

// The most threads a step uses: the calling thread plus kMaxSlabThreads - 1
// helpers. Must stay <= 1 + PTHREAD_POOL_SIZE (scripts/wasm_flags.sh): a wasm
// pthread beyond the pre-spawned pool only starts once the creating thread
// yields to its event loop, and the step's barrier never yields.
constexpr uint32_t kMaxSlabThreads = 4u;

// False on a wasm build without -pthread, where std::thread cannot start.
bool threads_supported();

// Resolve a requested count (0 = auto, see BTE_THREADS) to what a step will
// use: 1 when threads are unsupported, else clamped to [1, kMaxSlabThreads].
uint32_t resolve_thread_count(uint32_t requested);

// Run task(arg, slab) for every slab in [0, slabs) and return once all have
// finished. Slab 0 runs on the calling thread; slab i (i >= 1) always runs on
// helper i - 1 of a process-wide pool that is created on first use, grows to
// at most kMaxSlabThreads - 1 helpers and is never torn down while the
// program runs. `slabs` above kMaxSlabThreads is clamped; slabs <= 1, or a
// build without threads, runs everything serially on the caller.
//
// Calls are serialised (one step at a time process-wide). Must not be called
// from inside a task.
void run_slabs(uint32_t slabs, void (*task)(void* arg, uint32_t slab), void* arg);

} // namespace bte
