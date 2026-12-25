// tests/test_wasm_engine_worker.js
// [Phase D] The off-main-thread WASM engine, without a browser or Emscripten:
// the real WasmEngineProxy (src/wasm-engine-proxy.js) talks to the real worker
// host (src/wasm-engine-host.js) through an in-process "worker" that copies
// every message with structuredClone — transfer lists included, so a
// transferred ArrayBuffer really is detached on the sending side — and
// delivers it on a later macrotask, as a thread boundary would. The engine is
// a fake with a trivially checkable step.
//
// What this pins:
//   1. The handoff choice: SharedArrayBuffer only when cross-origin isolated.
//   2. One frame behind: update() returns before the step; getTensorData()
//      returns a completed batch once, then null until the next one.
//   3. At most one batch in flight; steps requested while busy leave together in
//      the next one, in order and with their own params; stepCapacity bounds them.
//   4. reset()/setTensorData() discard the steps in flight and waiting.
//   5. Transfer mode is zero-copy (buffers detach), shared mode publishes into
//      alternating slots of one SharedArrayBuffer.
//   6. Engine inputs keep their order relative to steps.
//   7. benchmark()/setThreadCount() are RPCs; init failures and a silent or
//      crashing worker resolve init() false with a reason.
//   8. The parameter image is writeTensorParams' — one writer for both paths.
//   9. The worker is created in the form Vite bundles, as an ES module.

import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { WasmEngineProxy, chooseTensorHandoff } from '../src/wasm-engine-proxy.js';
import { createWasmEngineHost } from '../src/wasm-engine-host.js';
import { writeTensorParams } from '../src/wasm-engine.js';
import { COMPUTE_UNIFORM_BYTE_SIZE, COMPUTE_UNIFORM_OFFSETS } from '../src/shaders/uniform-layout.js';
import { MAX_SUBSTEPS } from '../src/sim-clock.js';
import { DEFAULT_VOXEL_DIM, voxelCountFor } from '../src/voxel-dim.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const tick = () => new Promise((resolve) => setImmediate(resolve));
const flush = async (n = 12) => { for (let i = 0; i < n; i++) await tick(); };
const TIME_OFFSET = COMPUTE_UNIFORM_OFFSETS.time * 4;

// Quiet the proxy's logs: the failure paths below warn by design.
const realLog = console.log;
const realWarn = console.warn;
console.log = () => {};
console.warn = () => {};

/** Fake engine: step() adds 1 to every voxel and writes the params' time into voxel 0. */
class FakeEngine {
    constructor(voxelDim, { fail = null } = {}) {
        this.voxelDim = voxelDim;
        this.voxelCount = voxelCountFor(voxelDim);
        this.field = new Float32Array(this.voxelCount);
        this.available = false;
        this.unavailableReason = null;
        this.buildFeatures = { simd128: true, pthreads: false };
        this.threadCount = 1;
        this.time = 0;
        this.log = [];
        this._fail = fail;
    }
    async init() {
        if (this._fail) { this.unavailableReason = this._fail; return false; }
        this.available = true;
        return true;
    }
    setParamsImage(image) {
        assert.equal(image.byteLength, COMPUTE_UNIFORM_BYTE_SIZE);
        this.time = new DataView(image.buffer, image.byteOffset).getFloat32(TIME_OFFSET, true);
    }
    step() {
        for (let i = 0; i < this.field.length; i++) this.field[i] += 1;
        this.field[0] = this.time;
        this.log.push(`step@${this.time}`);
    }
    copyTensorInto(out) { out.set(this.field); }
    setFiberAffinities(data) { this.log.push(`fibers:${data ? data.length : 'null'}`); return true; }
    setAiTensor(data) { this.log.push(`ai:${data ? data.length : 'null'}`); return true; }
    setRegionAtlas(atlas) { this.log.push(`atlas:${atlas ? `${atlas.labels.length}/${atlas.table.length}` : 'null'}`); return true; }
    setTensorData(data) { this.field.set(data.subarray(0, this.voxelCount)); this.log.push('tensor'); return true; }
    injectStimulus(x, y, z, intensity) { this.field[1] += intensity; this.log.push(`inject:${intensity}`); }
    reset() { this.field.fill(0); this.log.push('reset'); }
    benchmark(steps = 100) { return { steps, elapsedMs: 5, stepsPerSec: steps * 200 }; }
    setThreadCount(n) { this.threadCount = Math.max(1, Math.min(4, n || 3)); return this.threadCount; }
}

/**
 * An in-process worker: proxy ⇄ host with structuredClone + transfer, each
 * message delivered on its own later macrotask.
 */
function connect({ fail = null, silent = false, crash = false } = {}) {
    const engines = [];
    const worker = {
        onmessage: null,
        onerror: null,
        terminated: false,
        posted: [],
        postMessage(msg, transfer = []) {
            this.posted.push(msg.type);
            const copy = structuredClone(msg, { transfer });
            setImmediate(() => {
                if (worker.terminated) return;
                if (crash) { worker.onerror?.({ message: 'SyntaxError: worker module failed', preventDefault() {} }); return; }
                if (!silent) host.handle(copy);
            });
        },
        terminate() { this.terminated = true; },
    };
    const host = createWasmEngineHost({
        post: (msg, transfer = []) => {
            const copy = structuredClone(msg, { transfer });
            setImmediate(() => { if (!worker.terminated) worker.onmessage?.({ data: copy }); });
        },
        createEngine: (dim) => { const e = new FakeEngine(dim, { fail }); engines.push(e); return e; },
        now: () => 0,
    });
    return { worker, engines };
}

/** @returns {Promise<{proxy: WasmEngineProxy, worker: any, engine: FakeEngine}>} */
async function started(handoff, opts = {}) {
    const { worker, engines } = connect(opts);
    const proxy = new WasmEngineProxy(DEFAULT_VOXEL_DIM, { createWorker: () => worker, handoff });
    assert.equal(await proxy.init(), true, `init (${handoff}) should succeed: ${proxy.unavailableReason}`);
    return { proxy, worker, engine: engines[0] };
}

// ── 1. Handoff choice ───────────────────────────────────────────────────────
assert.equal(chooseTensorHandoff(true, true), 'shared');
assert.equal(chooseTensorHandoff(false, true), 'transfer', 'SAB without isolation cannot be posted to a worker');
assert.equal(chooseTensorHandoff(true, false), 'transfer');
assert.equal(chooseTensorHandoff(false, false), 'transfer');

for (const handoff of /** @type {const} */ (['transfer', 'shared'])) {
    const label = `[${handoff}]`;

    // ── 2. One frame behind ─────────────────────────────────────────────────
    {
        const { proxy, engine } = await started(handoff);
        assert.equal(proxy.handoff, handoff);
        assert.equal(proxy.getTensorData(), null, `${label} nothing before the first step`);
        proxy.update(1.5, {});
        assert.equal(proxy.getTensorData(), null, `${label} update() must not block on the step`);
        await flush();
        const field = proxy.getTensorData();
        assert.ok(field, `${label} the completed step is delivered`);
        assert.equal(field.length, proxy.voxelCount);
        assert.equal(field[0], 1.5, `${label} the step used the params of its update()`);
        assert.equal(field[5], 1);
        assert.equal(proxy.getTensorData(), null, `${label} a step is delivered once`);
        assert.equal(proxy.stepsCompleted, 1);
        if (handoff === 'shared') {
            assert.ok(field.buffer instanceof SharedArrayBuffer, `${label} shared handoff reads the SAB in place`);
        } else {
            assert.ok(!(field.buffer instanceof SharedArrayBuffer));
        }
        assert.deepEqual(engine.log, ['step@1.5']);
        proxy.dispose();
    }

    // ── 3. One batch in flight; the rest waits, none is lost ────────────────
    {
        const { proxy, worker, engine } = await started(handoff);
        proxy.update(1, {});
        proxy.update(2, {});
        proxy.update(3, {});
        proxy.update(4, {});
        assert.equal(worker.posted.filter((t) => t === 'step').length, 1, `${label} only one batch in flight`);
        assert.equal(proxy.stepCapacity, MAX_SUBSTEPS - 3, `${label} waiting steps use up the capacity`);
        await flush();
        assert.equal(worker.posted.filter((t) => t === 'step').length, 2, `${label} what waited goes as one batch`);
        assert.deepEqual(engine.log, ['step@1', 'step@2', 'step@3', 'step@4'], `${label} every step runs once, in order`);
        assert.equal(proxy.stepsCompleted, 4);
        assert.equal(proxy.getTensorData()?.[0], 4, `${label} the newest completed step is returned`);
        assert.equal(proxy.getTensorData()?.[0], undefined, `${label} …once`);
        proxy.lastStepMs = 20;
        assert.equal(proxy.stepCapacity, 1, `${label} a slow engine is asked for less`);
        assert.equal(proxy.getTensorData(), null);
        proxy.dispose();
    }

    // ── 4. reset() / setTensorData() discard the step in flight ─────────────
    {
        const { proxy, engine } = await started(handoff);
        proxy.update(1, {});
        await flush();
        assert.ok(proxy.getTensorData());
        proxy.update(2, {});   // in flight…
        proxy.update(2.5, {}); // …and waiting…
        proxy.reset();         // …when the field is reset
        await flush();
        assert.equal(proxy.getTensorData(), null, `${label} a step requested before reset() is not shown`);
        assert.deepEqual(engine.log, ['step@1', 'step@2', 'reset']);
        proxy.update(3, {});
        await flush();
        const after = proxy.getTensorData();
        assert.ok(after, `${label} the next step after reset() is shown`);
        assert.equal(after[0], 3);
        assert.equal(after[5], 1, `${label} …and starts from the reset field`);

        proxy.update(4, {});
        const seed = new Float32Array(proxy.voxelCount).fill(10);
        assert.equal(proxy.setTensorData(seed), true);
        seed.fill(-1); // the proxy must have copied it
        await flush();
        assert.equal(proxy.getTensorData(), null, `${label} a step requested before setTensorData() is not shown`);
        proxy.update(5, {});
        await flush();
        assert.equal(proxy.getTensorData()?.[5], 11, `${label} setTensorData() seeds the next step`);
        proxy.dispose();
    }

    // ── 6. Inputs keep their order relative to steps ────────────────────────
    {
        const { proxy, engine } = await started(handoff);
        proxy.update(1, {});
        proxy.injectStimulus(0, 0, 0, 0.5, { radius: 0.2 });
        proxy.update(2, {}); // waits: sent when step 1 completes, i.e. after the inject
        assert.equal(proxy.setFiberAffinities(new Float32Array(proxy.voxelCount * 12)), true);
        assert.equal(proxy.setFiberAffinities(new Float32Array(7)), false, `${label} wrong-sized affinities are refused`);
        proxy.setAiTensor(new Float32Array(proxy.voxelCount));
        assert.equal(proxy.setRegionAtlas({ labels: new Uint8Array(proxy.voxelCount), table: new Float32Array(8) }), true);
        assert.equal(proxy.setRegionAtlas({ labels: new Uint8Array(7), table: new Float32Array(4) }), false,
            `${label} a wrong-sized label volume is refused`);
        await flush();
        assert.deepEqual(engine.log.slice(0, 6),
            ['step@1', 'inject:0.5', `fibers:${proxy.voxelCount * 12}`, `ai:${proxy.voxelCount}`,
                `atlas:${proxy.voxelCount}/8`, 'step@2'],
            `${label} messages are applied in the order they were sent`);
        proxy.dispose();
    }

    // ── 7. RPCs ─────────────────────────────────────────────────────────────
    {
        const { proxy } = await started(handoff);
        proxy.update(1, {}); // a step in flight does not block or reorder the RPC
        const bench = await proxy.benchmark(50);
        assert.deepEqual(bench, { steps: 50, elapsedMs: 5, stepsPerSec: 10000 });
        assert.equal(await proxy.setThreadCount(2), 2);
        assert.equal(proxy.threadCount, 2);
        assert.equal(await proxy.setThreadCount(0), 3, 'auto resolves in the worker');
        proxy.dispose();
        assert.equal(proxy.available, false);
        assert.equal(await proxy.benchmark(), null, 'a disposed proxy answers null');
    }
}

// ── 5a. Transfer mode is zero-copy: the buffers move, they are not cloned ───
await test('Transfer mode is zero-copy: the buffers move, they are not cloned', async () => {
    const { proxy } = await started('transfer');
    proxy.update(1, {});
    await flush();
    const first = proxy.getTensorData();
    assert.ok(first && first.byteLength > 0);
    proxy.update(2, {});
    await flush();
    const second = proxy.getTensorData();
    assert.ok(second);
    assert.notEqual(second.buffer, first.buffer, 'two buffers ping-pong');
    proxy.update(3, {});
    // `first`'s buffer was the spare; it has been transferred to the worker.
    assert.equal(first.buffer.byteLength, 0, 'the spare buffer is transferred (detached), not copied');
    await flush();
    const third = proxy.getTensorData();
    assert.ok(third && third.byteLength === proxy.voxelCount * 4);
    assert.equal(third[0], 3);
    proxy.dispose();
});

// ── 5b. Shared mode alternates the two slots of one SAB ─────────────────────
await test('Shared mode alternates the two slots of one SharedArrayBuffer', async () => {
    const { proxy } = await started('shared');
    proxy.update(1, {});
    await flush();
    const a = proxy.getTensorData();
    proxy.update(2, {});
    await flush();
    const b = proxy.getTensorData();
    assert.ok(a && b);
    assert.equal(a.buffer, b.buffer, 'one SharedArrayBuffer');
    assert.notEqual(a.byteOffset, b.byteOffset, 'consecutive steps publish into alternating slots');
    assert.equal(b[0], 2);
    assert.equal(a[0], 1, 'the previous front slot is untouched until the next request');
    proxy.dispose();
});

// ── 7b. Init failures resolve false with a reason ───────────────────────────
await test('Init: a failing engine resolves false with a reason', async () => {
    const { worker } = connect({ fail: 'no loadable WASM glue' });
    const proxy = new WasmEngineProxy(DEFAULT_VOXEL_DIM, { createWorker: () => worker, handoff: 'transfer' });
    assert.equal(await proxy.init(), false);
    assert.equal(proxy.unavailableReason, 'no loadable WASM glue', "the engine's own reason reaches the UI");
    assert.equal(worker.terminated, true, 'a failed worker is terminated');
    proxy.update(1, {}); // a no-op, not a throw
    assert.equal(proxy.getTensorData(), null);
});
await test('Init: a crashing worker resolves false', async () => {
    const { worker } = connect({ crash: true });
    const proxy = new WasmEngineProxy(DEFAULT_VOXEL_DIM, { createWorker: () => worker, handoff: 'transfer' });
    assert.equal(await proxy.init(), false);
    assert.match(proxy.unavailableReason, /worker module failed/, 'a worker that fails to load is reported');
});
await test('Init: a silent worker times out', async () => {
    const { worker } = connect({ silent: true });
    const proxy = new WasmEngineProxy(DEFAULT_VOXEL_DIM, { createWorker: () => worker, handoff: 'transfer', initTimeoutMs: 30 });
    assert.equal(await proxy.init(), false);
    assert.match(proxy.unavailableReason, /did not answer/, 'a worker that never answers times out');
});
await test('Init: no Worker global is a clean refusal', async () => {
    // No Worker global (Node) and no injected factory: a clean refusal.
    const proxy = new WasmEngineProxy(DEFAULT_VOXEL_DIM);
    assert.equal(await proxy.init(), false);
    assert.match(proxy.unavailableReason, /Web Workers are unavailable/);
});

// ── 8. One parameter writer ─────────────────────────────────────────────────
await test('One parameter writer', async () => {
    const image = new Uint8Array(COMPUTE_UNIFORM_BYTE_SIZE).fill(0xff);
    const view = new DataView(image.buffer);
    writeTensorParams(view, 48, 2.5, { fiberCoupling: 0.7, cognitiveLoad: 0.3 }, { pos: [0.1, 0.2, 0.3], active: 0.8, erase: true });
    assert.equal(view.getFloat32(TIME_OFFSET, true), 2.5);
    assert.equal(view.getUint32(COMPUTE_UNIFORM_OFFSETS.voxelDim * 4, true), 48);
    assert.equal(view.getFloat32(COMPUTE_UNIFORM_OFFSETS.fiberCoupling * 4, true), Math.fround(0.7));
    assert.equal(view.getFloat32(COMPUTE_UNIFORM_OFFSETS.stimulusErase * 4, true), 1);
    assert.equal(view.getFloat32(COMPUTE_UNIFORM_OFFSETS.stimulusPos * 4 + 8, true), Math.fround(0.3));
    assert.equal(view.getFloat32(COMPUTE_UNIFORM_OFFSETS.synaptiXActive * 4, true), 0, 'unwritten/visual-only fields are zeroed');

    // A DataView at an offset (the WASM heap case) writes relative to it.
    const heap = new Uint8Array(COMPUTE_UNIFORM_BYTE_SIZE + 64).fill(0xff);
    writeTensorParams(new DataView(heap.buffer, 64, COMPUTE_UNIFORM_BYTE_SIZE), 48, 2.5,
        { fiberCoupling: 0.7, cognitiveLoad: 0.3 }, { pos: [0.1, 0.2, 0.3], active: 0.8, erase: true });
    assert.deepEqual(heap.subarray(64), image, 'the same image at any heap offset');
    assert.ok(heap.subarray(0, 64).every((b) => b === 0xff), 'nothing written before the block');
});

// ── 9. The worker is a Vite-bundled ES module ───────────────────────────────
await test('The worker is a Vite-bundled ES module', async () => {
    const proxySrc = readFileSync(join(root, 'src', 'wasm-engine-proxy.js'), 'utf8');
    assert.match(proxySrc,
        /new Worker\(new URL\('\.\/wasm-engine-worker\.js', import\.meta\.url\), \{ type: 'module' \}\)/,
        'Vite only bundles a worker created as new Worker(new URL(literal, import.meta.url), {static options})');
    const viteConfig = readFileSync(join(root, 'vite.config.js'), 'utf8');
    assert.match(viteConfig, /worker:\s*\{[^}]*format:\s*'es'/,
        "vite.config.js must build workers as ES modules: the engine worker import()s the Emscripten glue");
});

console.log = realLog;
console.warn = realWarn;
