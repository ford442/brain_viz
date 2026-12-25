// @ts-check
// [Neuro-Weaver] Loads the SqueezeNet model behind the loading card, the first
// time something needs it. src/inference-engine.js does the work.
import { beginLoading, updateLoading, endLoading, formatMB } from './loading-status.js';
import { showToast } from './toast.js';

/**
 * Make sure the model (AI dreaming) is loaded, showing progress, and say so when
 * it falls back to synthetic activations instead of failing silently. Returns at
 * once when the model is ready, and joins a load that is already running.
 * @param {any} inferenceEngine an InferenceEngine
 * @returns {Promise<boolean>} Whether the real model is in use.
 */
export async function loadInferenceModel(inferenceEngine) {
    if (inferenceEngine.session) return true;
    if (inferenceEngine.initializingPromise) return inferenceEngine.initializingPromise;
    beginLoading('model', 'Loading AI model', { fraction: 0 });
    const ok = await inferenceEngine.ensureReady({
        onProgress: (/** @type {{ phase: string, loaded: number, total: number }} */ { phase, loaded, total }) => {
            if (phase === 'model') {
                // content-length is the encoded size: under gzip `loaded` can pass it.
                const known = total > 0 && loaded <= total;
                updateLoading('model', known ? loaded / total : null, known ? `${formatMB(loaded)} / ${formatMB(total)}` : formatMB(loaded));
            } else if (phase === 'runtime') {
                endLoading('model');
                beginLoading('runtime', 'Starting ONNX Runtime', { detail: '12 MB WASM' });
            }
        },
    });
    endLoading('model');
    endLoading('runtime');
    const toggle = /** @type {HTMLInputElement|null} */ (document.getElementById('live-source-enable'));
    const status = document.getElementById('live-source-status');
    if (status && toggle?.checked) status.textContent = `status: ${inferenceEngine.status}`;
    if (!ok) {
        showToast({
            kind: 'warn',
            reason: 'onnx-fallback',
            title: 'AI model unavailable',
            message: 'AI dreaming is using synthetic activations instead of SqueezeNet. Everything else works normally.',
        });
    }
    return ok;
}
