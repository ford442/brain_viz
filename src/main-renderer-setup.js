// @ts-check
// main-renderer-setup.js — WebGPU/WebGL renderer bootstrap and debug controls
import { createBrainRenderer, buildRendererUrl, persistRendererPreference } from './brain-renderer-factory.js';
import { annotateWebGPUOnlyControls } from './ui-backend-capabilities.js';

/** @param {string} id */
const input = (id) => /** @type {HTMLInputElement|null} */ (document.getElementById(id));

/**
 * Start a renderer backend and wire the controls that choose and debug it.
 * @param {HTMLCanvasElement} canvas
 */
export async function setupRendererBackend(canvas) {
    const rendererInfo = await createBrainRenderer(canvas);
    const renderer = rendererInfo.renderer;

    const rendererBackendInput = input('renderer-backend');
    const webglDebugWireframeInput = input('webgl-debug-wireframe');
    const webglDebugTensorInput = input('webgl-debug-tensor');
    const webglDebugIsolateInput = input('webgl-debug-isolate');
    const rendererStatus = document.getElementById('renderer-status');
    const rendererNotes = document.getElementById('renderer-reload-note');
    const webglDebugPanel = document.getElementById('webgl-debug-controls');

    if (rendererBackendInput) {
        rendererBackendInput.value = rendererInfo.rendererType;
        rendererBackendInput.addEventListener('change', () => {
            const nextRenderer = rendererBackendInput.value === 'webgl' ? 'webgl' : 'webgpu';
            persistRendererPreference(nextRenderer);
            window.location.assign(buildRendererUrl(nextRenderer));
        });
    }

    if (rendererStatus) {
        const fallbackText = rendererInfo.fallbackReason ? ` | fallback: ${rendererInfo.fallbackReason}` : '';
        rendererStatus.textContent = `active: ${rendererInfo.rendererType}${fallbackText}`;
    }
    if (rendererNotes) {
        rendererNotes.textContent = rendererInfo.rendererType === 'webgl'
            ? 'WebGL2 debug renderer active. Switch back to WebGPU for the full WGSL pipeline.'
            : 'WebGPU renderer active. Switch to WebGL2 when you need easier automated inspection.';
    }

    // Explicit fallback: disable + badge the controls this backend ignores.
    annotateWebGPUOnlyControls(rendererInfo);

    const isWebGLRenderer = rendererInfo.rendererType === 'webgl';
    if (webglDebugPanel) {
        webglDebugPanel.style.display = isWebGLRenderer ? '' : 'none';
    }
    if (webglDebugWireframeInput) {
        webglDebugWireframeInput.checked = renderer.getDebugOptions ? renderer.getDebugOptions().wireframe : false;
        webglDebugWireframeInput.addEventListener('change', () => {
            renderer.setDebugOptions?.({ wireframe: webglDebugWireframeInput.checked });
        });
    }
    if (webglDebugTensorInput) {
        webglDebugTensorInput.checked = renderer.getDebugOptions ? renderer.getDebugOptions().tensorField : false;
        webglDebugTensorInput.addEventListener('change', () => {
            renderer.setDebugOptions?.({ tensorField: webglDebugTensorInput.checked });
        });
    }
    if (webglDebugIsolateInput) {
        webglDebugIsolateInput.value = renderer.getDebugOptions ? renderer.getDebugOptions().isolate : 'all';
        webglDebugIsolateInput.addEventListener('change', () => {
            renderer.setDebugOptions?.({ isolate: webglDebugIsolateInput.value });
        });
    }

    return { renderer, rendererInfo };
}
