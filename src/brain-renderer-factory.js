// @ts-check
// The WebGPU and WebGL2 backends are separate chunks: a visit needs one of them,
// and together they are most of the app's code. preloadBrainRenderer() starts the
// download the moment the entry module runs; only a fallback fetches the other.

/** @typedef {import('./renderer-contract.js').AppRenderer} AppRenderer */

const STORAGE_KEY = 'neuro-weaver:renderer';
/** @type {Record<'webgpu'|'webgl', () => Promise<new (canvas: HTMLCanvasElement) => unknown>>} */
const BACKENDS = {
    webgpu: () => import('./brain-renderer.js').then((m) => m.BrainRenderer),
    webgl: () => import('./brain-renderer-webgl.js').then((m) => m.BrainRendererWebGL),
};
const DEFAULT_BACKEND = 'webgpu';

/**
 * Turn whatever was asked for (`?renderer=`, localStorage) into a backend name.
 * Anything unknown is the default, said once in the console, never passed on.
 * @param {string|null|undefined} value
 * @returns {'webgpu'|'webgl'}
 */
export function normalizeRendererName(value) {
    const name = String(value ?? '').trim().toLowerCase();
    if (name === 'webgl' || name === 'webgl2') return 'webgl';
    if (name === '' || name === 'webgpu' || name === 'wgpu') return DEFAULT_BACKEND;
    console.warn(`[Renderer] Unknown renderer "${name.slice(0, 40)}"; using ${DEFAULT_BACKEND}. Valid: ${Object.keys(BACKENDS).join(', ')}.`);
    return DEFAULT_BACKEND;
}

function readStoredPreference() {
    try {
        return localStorage.getItem(STORAGE_KEY);
    } catch {
        return null; // Storage blocked (private mode, sandboxed iframe).
    }
}

/** @returns {{ name: 'webgpu'|'webgl', explicit: boolean }} `explicit`: the URL named it. */
function getRequestedRenderer(searchParams = new URLSearchParams(window.location.search)) {
    if (searchParams.get('renderer')) return { name: normalizeRendererName(searchParams.get('renderer')), explicit: true };
    if (searchParams.has('webgl')) return { name: 'webgl', explicit: true };
    if (searchParams.has('webgpu') || searchParams.has('wgpu')) return { name: 'webgpu', explicit: true };
    return { name: normalizeRendererName(readStoredPreference()), explicit: false };
}

/** Start downloading the backend this visit will use. Failures surface in createBrainRenderer(). */
export function preloadBrainRenderer() {
    BACKENDS[getRequestedRenderer().name]().catch(() => {});
}

/** @param {string} rendererType */
export function persistRendererPreference(rendererType) {
    try {
        localStorage.setItem(STORAGE_KEY, rendererType);
    } catch {
        // localStorage is convenience only.
    }
}

/** @param {string} rendererType */
export function buildRendererUrl(rendererType) {
    const url = new URL(window.location.href);
    url.searchParams.set('renderer', rendererType);
    url.searchParams.delete('webgl');
    url.searchParams.delete('webgpu');
    url.searchParams.delete('wgpu');
    return url.toString();
}

/**
 * Start the requested backend, falling back to the other one.
 * @param {HTMLCanvasElement} canvas
 * @returns {Promise<import('./app-context.js').RendererInfo & { renderer: AppRenderer }>}
 */
export async function createBrainRenderer(canvas) {
    const { name: requestedRenderer } = getRequestedRenderer();
    /** @type {Array<'webgpu'|'webgl'>} */
    const attempts = requestedRenderer === 'webgl'
        ? ['webgl', 'webgpu']
        : ['webgpu', 'webgl'];
    /** @type {string|null} */
    let fallbackReason = null;
    /** @type {Error|null} */
    let lastError = null;
    /** @type {unknown} */
    let loadError = null;

    for (const rendererType of attempts) {
        /** @type {AppRenderer|null} */
        let renderer = null;
        try {
            let Backend;
            try {
                Backend = await BACKENDS[rendererType]();
            } catch (error) {
                loadError = error;
                throw error;
            }
            // The classes get their facade methods from mixins, which the
            // typecheck cannot see; `npm run check:facade` holds them to it.
            renderer = /** @type {AppRenderer} */ (new Backend(canvas));
            await renderer.initialize();
            // Only remember a backend that was asked for: persisting a fallback would
            // pin the visitor to the debug renderer after one transient GPU failure.
            if (rendererType === requestedRenderer) persistRendererPreference(rendererType);
            renderer.backendType = rendererType;
            renderer.requestedRenderer = requestedRenderer;
            renderer.rendererFallbackReason = fallbackReason;
            return {
                renderer,
                rendererType,
                requestedRenderer,
                usingWebGPU: rendererType === 'webgpu',
                usingWebGL: rendererType === 'webgl',
                fallbackReason
            };
        } catch (error) {
            lastError = /** @type {Error} */ (error);
            // Release the failed backend's canvas listeners (and GPU objects)
            // before the next one attaches its own to the same canvas.
            try {
                renderer?.destroy();
            } catch (destroyError) {
                console.warn(`[Renderer] Failed to tear down the ${rendererType} renderer:`, destroyError);
            }
            if (rendererType === requestedRenderer) {
                fallbackReason = `${rendererType.toUpperCase()} initialization failed: ${lastError.message}`;
            }
        }
    }

    // A backend whose code never arrived says nothing about the browser.
    if (loadError) throw loadError;

    // Named so the app can tell "this browser has no usable renderer" (a designed card) from any
    // other start-up failure (a missing chunk, a bug), which must not be blamed on the browser.
    const noRenderer = new Error(lastError?.message || 'No supported renderer backend was available.');
    noRenderer.name = 'NoRendererError';
    throw noRenderer;
}
