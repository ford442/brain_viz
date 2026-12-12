// @ts-nocheck — checkJs backlog; see the comment in jsconfig.json before removing.
import { BrainRenderer } from './brain-renderer.js';
import { BrainRendererWebGL } from './brain-renderer-webgl.js';

const STORAGE_KEY = 'neuro-weaver:renderer';

function getRequestedRenderer(searchParams = new URLSearchParams(window.location.search)) {
    if (searchParams.get('renderer')) {
        return searchParams.get('renderer').toLowerCase();
    }
    if (searchParams.has('webgl')) {
        return 'webgl';
    }
    if (searchParams.has('webgpu') || searchParams.has('wgpu')) {
        return 'webgpu';
    }
    return (localStorage.getItem(STORAGE_KEY) || 'webgpu').toLowerCase();
}

export function persistRendererPreference(rendererType) {
    try {
        localStorage.setItem(STORAGE_KEY, rendererType);
    } catch {
        // localStorage is convenience only.
    }
}

export function buildRendererUrl(rendererType) {
    const url = new URL(window.location.href);
    url.searchParams.set('renderer', rendererType);
    url.searchParams.delete('webgl');
    url.searchParams.delete('webgpu');
    url.searchParams.delete('wgpu');
    return url.toString();
}

export async function createBrainRenderer(canvas) {
    const requestedRenderer = getRequestedRenderer();
    const attempts = requestedRenderer === 'webgl'
        ? ['webgl', 'webgpu']
        : ['webgpu', 'webgl'];
    let fallbackReason = null;
    let lastError = null;

    for (const rendererType of attempts) {
        /** @type {BrainRenderer|BrainRendererWebGL|null} */
        let renderer = null;
        try {
            renderer = rendererType === 'webgl'
                ? new BrainRendererWebGL(canvas)
                : new BrainRenderer(canvas);
            await renderer.initialize();
            persistRendererPreference(rendererType);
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
            lastError = error;
            // Release the failed backend's canvas listeners (and GPU objects)
            // before the next one attaches its own to the same canvas.
            try {
                renderer?.destroy();
            } catch (destroyError) {
                console.warn(`[Renderer] Failed to tear down the ${rendererType} renderer:`, destroyError);
            }
            if (rendererType === requestedRenderer) {
                fallbackReason = `${rendererType.toUpperCase()} initialization failed: ${error.message}`;
            }
        }
    }

    // Named so the app can tell "this browser has no usable renderer" (a designed card) from any
    // other start-up failure (a missing chunk, a bug), which must not be blamed on the browser.
    const noRenderer = new Error(lastError?.message || 'No supported renderer backend was available.');
    noRenderer.name = 'NoRendererError';
    throw noRenderer;
}
