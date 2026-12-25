// @ts-check
// src/brain-renderer-webgl/context.js
// [Neuro-Weaver] WebGL2 context lifecycle: creation attributes, context loss
// and restore, teardown, and the capability report.
//
// The fallback used to have no `webglcontextlost` / `webglcontextrestored`
// listeners at all, so a GPU reset (driver update, TDR, too many contexts, a
// backgrounded mobile tab) left a black canvas until reload. Now:
//
//   lost      preventDefault() (which is what makes the browser offer a
//             restore), stop the loop, drop every GL handle (they are dead)
//   restored  rebuild programs, buffers and VAOs from the CPU-side state —
//             the field, params and camera never left JS — and resume
//
// GL_RESOURCE_KEYS is the one list of GL objects this backend owns, the
// WebGL twin of GPU_BUFFER_KEYS / GPU_TEXTURE_KEYS in
// src/brain-renderer/gpu-context.js: restore, teardown and the geometry
// rebuild all walk it, and tests/test_gpu_capabilities.js fails if a mixin
// creates a GL object that is not listed, so they cannot drift.

import { createProgram } from '../webgl-gl-utils.js';
import { meshVertexSource, meshFragmentSource, pointVertexSource, pointFragmentSource } from '../webgl-shaders.js';
import { webglCapabilities } from '../renderer-capabilities.js';

/**
 * Every GL object the fallback allocates, by owner. `vaos` and `programs` are
 * renderer properties; `buffers` are keys of `renderer.meshBuffers`.
 * Grouped by the builder that creates them, so a rebuild can free exactly
 * its own objects first.
 */
export const GL_RESOURCE_KEYS = Object.freeze({
    programs: Object.freeze(['meshProgram', 'pointProgram']),
    geometry: Object.freeze({
        vaos: Object.freeze(['meshVao', 'partnerMeshVao', 'wireVao', 'fiberVao', 'somaVao']),
        buffers: Object.freeze([
            'position', 'color', 'partnerPosition', 'partnerColor', 'normal', 'index', 'wireIndex',
            'fiberPosition', 'fiberColor', 'somaPosition', 'somaColorSize',
        ]),
    }),
    bridge: Object.freeze({ vaos: Object.freeze(['bridgeVao']), buffers: Object.freeze(['bridgePosition', 'bridgeColor']) }),
    tensorGrid: Object.freeze({ vaos: Object.freeze(['tensorVao']), buffers: Object.freeze(['tensorPosition', 'tensorColorSize']) }),
    immune: Object.freeze({ vaos: Object.freeze(['immuneVao']), buffers: Object.freeze(['immunePosition', 'immuneColorSize']) }),
});

/** @typedef {'geometry'|'bridge'|'tensorGrid'|'immune'} GLObjectGroup */

/** The VAO / buffer groups of GL_RESOURCE_KEYS (everything but programs).
 * @type {ReadonlyArray<GLObjectGroup>} */
const GL_OBJECT_GROUPS = Object.freeze(['geometry', 'bridge', 'tensorGrid', 'immune']);

/**
 * Free (when `gl` is live) and null the GL objects of `groups`.
 *
 * After a context loss every handle is already dead — deleting one is a
 * no-op, so pass `gl = null` to just drop them; what matters is that nothing
 * stale survives to be reused (buildBridgeResources(), for one, reuses an
 * existing buffer rather than creating one).
 *
 * @param {any} renderer
 * @param {WebGL2RenderingContext|null} gl
 * @param {{ groups?: ReadonlyArray<GLObjectGroup>, programs?: boolean }} [which]
 */
export function releaseGLResources(renderer, gl, { groups = GL_OBJECT_GROUPS, programs = true } = {}) {
    const buffers = renderer.meshBuffers || (renderer.meshBuffers = {});
    for (const group of groups) {
        const keys = GL_RESOURCE_KEYS[group];
        for (const key of keys.vaos) {
            if (gl && renderer[key]) gl.deleteVertexArray(renderer[key]);
            renderer[key] = null;
        }
        for (const key of keys.buffers) {
            if (gl && buffers[key]) gl.deleteBuffer(buffers[key]);
            buffers[key] = null;
        }
    }
    if (programs) {
        for (const key of GL_RESOURCE_KEYS.programs) {
            if (gl && renderer[key]) gl.deleteProgram(renderer[key]);
            renderer[key] = null;
        }
    }
}

/**
 * Whether to ask for a desynchronized (low-latency) context. Off by default:
 * it lets frames bypass the compositor, which can tear and which Playwright
 * screenshots and canvas capture — the fallback's main jobs — do not need.
 * Opt in with `?webglDesync` to measure input latency.
 */
function wantsDesynchronized() {
    try {
        return typeof location !== 'undefined' && new URLSearchParams(location.search).has('webglDesync');
    } catch {
        return false;
    }
}

/**
 * Context creation attributes.
 *   alpha: false              the scene is opaque (cleared with a = 1); an
 *                             alpha canvas costs a compositor blend and let
 *                             blended alpha < 1 show the page through
 *   powerPreference           the discrete GPU where there is one, as WebGPU asks
 *   xrCompatible              WebXR requires this backend (webxr-manager.js)
 * @returns {WebGLContextAttributes & { xrCompatible: boolean }}
 */
export function webglContextAttributes() {
    return {
        alpha: false,
        antialias: true,
        depth: true,
        powerPreference: 'high-performance',
        desynchronized: wantsDesynchronized(),
        xrCompatible: true,
    };
}

/** @param {import('./types.js').WebGLRendererClass} Klass */
export function applyContextMethods(Klass) {
    Object.assign(Klass.prototype, /** @satisfies {import('./types.js').WebGLMixin} */ ({
        /**
         * Programs, geometry, the tensor debug grid, immune particles and GL
         * state — everything initialize() and a context restore must build.
         */
        buildGLResources() {
            const gl = /** @type {WebGL2RenderingContext} */ (this.gl);
            // Read once: getParameter() every frame would stall the pipeline.
            this.maxCanvasDimension = Math.min(gl.getParameter(gl.MAX_RENDERBUFFER_SIZE), ...gl.getParameter(gl.MAX_VIEWPORT_DIMS));
            gl.enable(gl.DEPTH_TEST);
            gl.enable(gl.BLEND);
            gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);

            this.meshProgram = createProgram(gl, meshVertexSource, meshFragmentSource);
            this.pointProgram = createProgram(gl, pointVertexSource, pointFragmentSource);

            this.buildAndUploadGeometry();
            this.buildTensorDebugGrid();
            this.buildImmuneResources();
            this.resize();
        },

        /** Listen for context loss/restore; removed by destroy(). */
        installContextLossHandlers() {
            if (this._contextAbort) this._contextAbort.abort();
            this._contextAbort = new AbortController();
            const { signal } = this._contextAbort;
            this.canvas.addEventListener('webglcontextlost', (event) => this.handleContextLost(event), { signal });
            this.canvas.addEventListener('webglcontextrestored', () => this.handleContextRestored(), { signal });
        },

        /** @param {Event} event */
        handleContextLost(event) {
            // Without preventDefault() the browser never fires 'restored'.
            event.preventDefault();
            if (this.isContextLost) return;
            this.isContextLost = true;
            this._resumeAfterRestore = this.isRunning;
            this.stop();
            releaseGLResources(this, null);
            console.warn('[BrainRendererWebGL] WebGL2 context lost; waiting for restore.');
            if (typeof this.onContextLost === 'function') {
                try { this.onContextLost(); } catch (e) { console.error('[BrainRendererWebGL] onContextLost handler failed:', e); }
            }
        },

        handleContextRestored() {
            if (!this.isContextLost || this.isDestroyed) return;
            try {
                this.buildGLResources();
            } catch (err) {
                console.error('[BrainRendererWebGL] Context restore failed:', err);
                this.onRenderFailed?.(err);
                return;
            }
            this.isContextLost = false;
            this.capabilities = this.collectWebGLCapabilities();
            console.info('[BrainRendererWebGL] WebGL2 context restored.');
            if (this._resumeAfterRestore) this.start();
            if (typeof this.onContextRestored === 'function') {
                try { this.onContextRestored(); } catch (e) { console.error('[BrainRendererWebGL] onContextRestored handler failed:', e); }
            }
        },

        /** The frozen capability report (src/renderer-capabilities.js). */
        collectWebGLCapabilities() {
            const gl = /** @type {WebGL2RenderingContext} */ (this.gl);
            const reported = { vendor: String(gl.getParameter(gl.VENDOR) ?? ''), renderer: String(gl.getParameter(gl.RENDERER) ?? '') };
            // Chrome masks VENDOR/RENDERER as "WebKit"/"WebKit WebGL"; the
            // debug extension has the real strings where the browser allows.
            if (/^webkit/i.test(reported.renderer)) {
                const debug = gl.getExtension('WEBGL_debug_renderer_info');
                if (debug) {
                    reported.vendor = String(gl.getParameter(debug.UNMASKED_VENDOR_WEBGL) ?? reported.vendor);
                    reported.renderer = String(gl.getParameter(debug.UNMASKED_RENDERER_WEBGL) ?? reported.renderer);
                }
            }
            const attributes = gl.getContextAttributes();
            return webglCapabilities({
                limits: {
                    maxTextureSize: gl.getParameter(gl.MAX_TEXTURE_SIZE),
                    max3DTextureSize: gl.getParameter(gl.MAX_3D_TEXTURE_SIZE),
                    maxRenderbufferSize: gl.getParameter(gl.MAX_RENDERBUFFER_SIZE),
                    maxVertexAttribs: gl.getParameter(gl.MAX_VERTEX_ATTRIBS),
                    maxSamples: gl.getParameter(gl.MAX_SAMPLES),
                    maxElementIndex: gl.getParameter(gl.MAX_ELEMENT_INDEX),
                },
                extensions: gl.getSupportedExtensions() ?? [],
                adapter: { vendor: reported.vendor, architecture: '', device: '', description: reported.renderer },
                desynchronized: Boolean(/** @type {any} */ (attributes)?.desynchronized),
            });
        },
    }));
}
