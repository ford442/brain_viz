// wasm/src/thread_pool.cpp
// [Tensor Physics] Phase D: the fixed slab pool (see thread_pool.h).
//
// One mutex, two condition variables and a generation counter: run() publishes
// a step by bumping the generation, runs slab 0 itself, and waits until every
// participating helper has decremented `pending_`. That wait is the step's only
// barrier. Nothing here decides *which* voxels a thread computes — slab i is
// always helper i - 1 — so scheduling cannot change the field.
//
// Under Emscripten with -pthread the helpers are wasm pthreads taken from the
// PTHREAD_POOL_SIZE workers spawned at instantiation, and the waits are
// Atomics.wait. The engine is meant to be stepped from a dedicated JS Worker
// (src/wasm-engine-worker.js), where blocking is allowed; on the browser's
// main thread Emscripten would busy-wait instead.

#include "thread_pool.h"

#include <algorithm>

#if defined(__EMSCRIPTEN__) && !defined(__EMSCRIPTEN_PTHREADS__)
#define BTE_POOL_ENABLED 0
#else
#define BTE_POOL_ENABLED 1
#include <condition_variable>
#include <mutex>
#include <thread>
#include <vector>
#endif

namespace bte {

#if BTE_POOL_ENABLED

namespace {

class SlabPool {
public:
    SlabPool() = default;
    SlabPool(const SlabPool&) = delete;
    SlabPool& operator=(const SlabPool&) = delete;

    ~SlabPool()
    {
        {
            std::lock_guard<std::mutex> lock(mutex_);
            stop_ = true;
        }
        wake_.notify_all();
        for (std::thread& t : helpers_) t.join();
    }

    void run(uint32_t slabs, void (*task)(void*, uint32_t), void* arg)
    {
        // One step at a time, process-wide: the pool has one set of helpers.
        std::lock_guard<std::mutex> serial(runMutex_);
        const uint32_t helpers = slabs - 1u;
        ensure_helpers(helpers);
        {
            std::lock_guard<std::mutex> lock(mutex_);
            task_ = task;
            arg_ = arg;
            active_ = helpers;
            pending_ = helpers;
            ++generation_;
        }
        wake_.notify_all();

        task(arg, 0u);

        std::unique_lock<std::mutex> lock(mutex_);
        done_.wait(lock, [this] { return pending_ == 0u; });
        task_ = nullptr;
        arg_ = nullptr;
    }

private:
    // Called with runMutex_ held and no step in flight.
    void ensure_helpers(uint32_t count)
    {
        while (helpers_.size() < count) {
            const uint32_t index = static_cast<uint32_t>(helpers_.size());
            uint64_t seen;
            {
                std::lock_guard<std::mutex> lock(mutex_);
                seen = generation_;
            }
            // A new helper starts at the current generation, so it waits for
            // the step about to be published rather than replaying an old one.
            helpers_.emplace_back([this, index, seen] { helper_loop(index, seen); });
        }
    }

    void helper_loop(uint32_t index, uint64_t seen)
    {
        std::unique_lock<std::mutex> lock(mutex_);
        for (;;) {
            wake_.wait(lock, [&] { return stop_ || generation_ != seen; });
            if (stop_) return;
            seen = generation_;
            // A helper beyond this step's slab count sits it out. (It may skip
            // a generation entirely; only participating helpers are counted.)
            if (index >= active_) continue;
            void (*task)(void*, uint32_t) = task_;
            void* arg = arg_;
            lock.unlock();
            task(arg, index + 1u);
            lock.lock();
            if (--pending_ == 0u) done_.notify_one();
        }
    }

    std::mutex runMutex_;
    std::mutex mutex_;
    std::condition_variable wake_;
    std::condition_variable done_;
    std::vector<std::thread> helpers_;
    uint64_t generation_ = 0u;
    uint32_t active_ = 0u;
    uint32_t pending_ = 0u;
    bool stop_ = false;
    void (*task_)(void*, uint32_t) = nullptr;
    void* arg_ = nullptr;
};

SlabPool& shared_pool()
{
    static SlabPool pool;
    return pool;
}

} // namespace

bool threads_supported() { return true; }

uint32_t resolve_thread_count(uint32_t requested)
{
    uint32_t n = requested;
    if (n == 0u) {
        const unsigned hc = std::thread::hardware_concurrency();
        n = hc > 1u ? static_cast<uint32_t>(hc - 1u) : 1u;
    }
    return std::max(1u, std::min(n, kMaxSlabThreads));
}

void run_slabs(uint32_t slabs, void (*task)(void*, uint32_t), void* arg)
{
    slabs = std::min(slabs, kMaxSlabThreads);
    if (slabs <= 1u) {
        task(arg, 0u);
        return;
    }
    shared_pool().run(slabs, task, arg);
}

#else // wasm without -pthread: std::thread cannot start, so there is no pool.

bool threads_supported() { return false; }

uint32_t resolve_thread_count(uint32_t) { return 1u; }

void run_slabs(uint32_t slabs, void (*task)(void*, uint32_t), void* arg)
{
    slabs = std::max(1u, std::min(slabs, kMaxSlabThreads));
    for (uint32_t s = 0u; s < slabs; ++s) task(arg, s);
}

#endif

} // namespace bte
