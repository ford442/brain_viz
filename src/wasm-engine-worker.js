// @ts-check
// src/wasm-engine-worker.js
// [Phase D] The dedicated module Worker the C++ BrainTensorEngine runs in, so
// a 35–98 ms bte_update() at 48³/64³ blocks this thread instead of the render
// loop, input handling and the routine player. Created by WasmEngineProxy
// (src/wasm-engine-proxy.js) with
//   new Worker(new URL('./wasm-engine-worker.js', import.meta.url), { type: 'module' })
// which Vite bundles as its own ES-module chunk (worker.format 'es' in
// vite.config.js) and resolves under `base: '/brain-viz/'`.
//
// All the logic is in src/wasm-engine-host.js; this file only binds it to the
// worker's global scope. A pthreads engine build spawns its own pthread
// workers from here (nested workers), and blocks *this* thread at the step's
// barrier — which is allowed in a worker, unlike on the page's main thread.

import { WasmTensorEngine } from './wasm-engine.js';
import { createWasmEngineHost } from './wasm-engine-host.js';

/**
 * The parts of DedicatedWorkerGlobalScope used here. (jsconfig's DOM lib types
 * the global as a Window, whose postMessage takes a target origin.)
 * @typedef {{postMessage: (message: any, transfer: Transferable[]) => void,
 *            onmessage: ((event: MessageEvent) => void) | null}} WorkerScope
 */
const scope = /** @type {WorkerScope} */ (/** @type {unknown} */ (globalThis));

const host = createWasmEngineHost({
    post: (message, transfer = []) => scope.postMessage(message, transfer),
    createEngine: (voxelDim) => new WasmTensorEngine(voxelDim),
});

scope.onmessage = (event) => {
    host.handle(event.data);
};
