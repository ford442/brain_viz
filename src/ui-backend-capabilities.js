// ui-backend-capabilities.js
// [Neuro-Weaver] Mark every control the WebGL2 fallback ignores as "WebGPU only".
//
// The fallback is a simplified debug path (docs/webgl-fallback.md): it has no
// post-processing pass, no clipmap and no WASM hand-off, so those sliders used
// to stay live and silently do nothing. Explicit beats silent: each such
// control is disabled, badged and given a tooltip that says why. The
// renderer/fallback status line is untouched and stays visible.

export const WEBGPU_ONLY_NOTE = 'WebGPU only — not available on the WebGL2 fallback renderer.';

/**
 * DOM ids of controls with no effect on the WebGL2 fallback. Keep in step with
 * the "Post-processing" and "Clipmap" rows of the capability matrix in
 * docs/webgl-fallback.md. WASM and the field-resolution note are handled by
 * main-synaptix-integration.js, which owns those buttons.
 */
export const WEBGPU_ONLY_CONTROL_IDS = Object.freeze([
    // Post-processing pass (aberration, grain, depth of field, fog)
    'fogDensity', 'aberration', 'grain', 'focus', 'aperture',
    // Clipmap fine brick + cortical patch (src/ui-clipmap-panel.js)
    'clipmap-enable', 'clipmap-patch', 'clipmap-auto-quality', 'clipmap-focus',
]);

/**
 * Disable and annotate the WebGPU-only controls. A no-op on WebGPU.
 * @param {{usingWebGL?: boolean}} rendererInfo
 * @param {Document} [doc]
 * @returns {string[]} ids that were annotated
 */
export function annotateWebGPUOnlyControls(rendererInfo, doc = document) {
    if (!rendererInfo?.usingWebGL) return [];
    const done = [];
    for (const id of WEBGPU_ONLY_CONTROL_IDS) {
        const el = /** @type {HTMLInputElement|HTMLSelectElement|null} */ (doc.getElementById(id));
        if (!el) continue;
        el.disabled = true;
        el.title = WEBGPU_ONLY_NOTE;
        el.setAttribute('aria-disabled', 'true');
        el.classList.add('webgpu-only-disabled');

        // The label that owns the control: the enclosing <label> (checkboxes)
        // or the first label in its control-group (sliders, selects).
        const label = el.closest('label') || el.closest('.control-group')?.querySelector('label');
        if (label && !label.querySelector('.webgpu-only-badge')) {
            const badge = doc.createElement('span');
            badge.className = 'webgpu-only-badge';
            badge.textContent = 'WebGPU only';
            badge.title = WEBGPU_ONLY_NOTE;
            label.appendChild(badge);
            if (label.dataset.tooltip) label.dataset.tooltip += ` ${WEBGPU_ONLY_NOTE}`;
        }
        done.push(id);
    }
    // Clipmap's whole group: badge the heading label too so the panel reads as a unit.
    const group = doc.querySelector('.clipmap-panel');
    const heading = group?.querySelector(':scope > label');
    if (heading && !heading.querySelector('.webgpu-only-badge')) {
        const badge = doc.createElement('span');
        badge.className = 'webgpu-only-badge';
        badge.textContent = 'WebGPU only';
        heading.appendChild(badge);
    }
    return done;
}

/**
 * [Capabilities] Disable the Field Resolution options this device cannot run
 * (`capabilities.supportedVoxelDims`), with a tooltip that names the limit.
 * Before the renderer has negotiated its device (`initialized: false`) nothing
 * is touched — the list is not known yet.
 * @param {{ options: ArrayLike<{ value: string, disabled: boolean, title: string, textContent: string|null }> }|null} select
 * @param {Readonly<import('./renderer-capabilities.js').RendererCapabilities>|undefined} caps
 * @returns {number[]} the dims that were disabled
 */
export function applyVoxelDimCapabilities(select, caps) {
    if (!select || !caps?.initialized) return [];
    const disabled = [];
    for (const option of Array.from(select.options)) {
        const dim = Number(option.value);
        const ok = caps.supportedVoxelDims.includes(dim);
        option.disabled = !ok;
        if (!ok) {
            disabled.push(dim);
            const note = caps.notes.find((n) => n.startsWith(`${dim}³`));
            option.title = note || `${dim}³ exceeds this device's limits.`;
            if (option.textContent && !option.textContent.includes('unavailable')) option.textContent += ' — unavailable on this GPU';
        }
    }
    return disabled;
}
