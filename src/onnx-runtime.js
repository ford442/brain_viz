// @ts-check
// [Neuro-Weaver] ONNX Runtime Web, in a chunk of its own.
//
// Nothing here may be imported statically: src/inference-engine.js import()s it
// the first time AI dreaming runs, so neither this module, ORT's 12 MB WASM nor
// the 5 MB SqueezeNet model is part of the first load (scripts/smoke-prod.mjs
// fails if the network log shows one).
//
// The CPU-only build (`onnxruntime-web/wasm`) is enough: the session uses the
// `wasm` execution provider. The default entry point pulls in the JSEP build
// (WebGPU/WebNN providers), whose binary is twice the size and was never used.
// The .mjs glue and the .wasm must come from the same build.
import * as ort from 'onnxruntime-web/wasm';
import ortWasmModuleUrl from 'onnxruntime-web/ort-wasm-simd-threaded.mjs?url';
import ortWasmBinaryUrl from 'onnxruntime-web/ort-wasm-simd-threaded.wasm?url';
// Bundled as an asset, not served from public/, so its URL carries a content
// hash: the browser can cache it forever, and a new model gets a new URL.
import squeezenetUrl from './assets/models/squeezenet1.1.onnx?url';

const MAX_WORKER_THREADS = 4;

ort.env.wasm.wasmPaths = { mjs: ortWasmModuleUrl, wasm: ortWasmBinaryUrl };
// Threads need SharedArrayBuffer, i.e. a cross-origin isolated page.
ort.env.wasm.numThreads = globalThis.crossOriginIsolated
    ? Math.max(1, Math.min(navigator.hardwareConcurrency || 1, MAX_WORKER_THREADS))
    : 1;

export const DEFAULT_MODEL_URL = squeezenetUrl;

/** @param {Uint8Array} modelBytes */
export function createInferenceSession(modelBytes) {
    return ort.InferenceSession.create(modelBytes, { executionProviders: ['wasm'] });
}

/**
 * @param {Float32Array} data
 * @param {number[]} dims
 */
export function createFloatTensor(data, dims) {
    return new ort.Tensor('float32', data, dims);
}
