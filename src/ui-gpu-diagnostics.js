// @ts-check
// src/ui-gpu-diagnostics.js
// [Diagnostics] Activity tab → GPU Diagnostics, and the "Compiling shaders…"
// pill.
//
// Bug reports could not say which GPU was involved, which limits it granted,
// or what a shader compiler actually said. This panel shows the renderer's
// frozen `capabilities` (adapter vendor/architecture, active limits,
// shortfalls, features), the GPUTimer spans, pipeline-group status and the
// latest shader messages, and copies all of it as plain text. It reads only
// the shared facade plus optional WebGPU extensions (`getPipelineStatus?.()`,
// `setHdrOutput?.()`), so it works — with less to say — on the WebGL2 fallback.

import { formatDiagnosticsReport } from './renderer-capabilities.js';
import { setText } from './ui/dom-write.js';

const fmt = (value, digits = 2) => (typeof value === 'number' && Number.isFinite(value) ? value.toFixed(digits) : '—');

/**
 * @typedef {{ compiling: string[], ready: {name: string, ms: number}[], failed: {name: string, error: string|null}[], sceneFormat?: string|null, canvasFormat?: string|null, hdrOutput?: boolean }} PipelineStatus
 */

/**
 * The pill text for a pipeline status, or null to hide it. Pure.
 * @param {PipelineStatus|null|undefined} status
 * @returns {{ text: string, error: boolean }|null}
 */
export function compileStatusText(status) {
    if (!status) return null;
    if (status.failed?.length) {
        return { text: `Shader pipelines failed: ${status.failed.map((f) => f.name).join(', ')} — see GPU Diagnostics`, error: true };
    }
    if (status.compiling?.length) {
        return { text: `Compiling shaders… (${status.compiling.join(', ')})`, error: false };
    }
    return null;
}

/**
 * The panel's text: short two-column lines for the ~280 px control panel. Pure
 * over the renderer's facade.
 * @param {any} renderer
 */
export function describeGpuDiagnostics(renderer) {
    const caps = renderer.capabilities;
    const lines = [];
    const row = (key, value) => lines.push(`${String(key).padEnd(10)}${value}`);
    if (!caps?.initialized) {
        row('renderer', 'initialising…');
        return lines.join('\n');
    }
    const a = caps.adapter;
    row('backend', `${caps.backend} · tier ${caps.tier}`);
    row('adapter', a ? ([a.vendor, a.architecture].filter(Boolean).join(' / ') || '(not disclosed)') : '(unknown)');
    if (a?.description || a?.device) row('', [a.device, a.description].filter(Boolean).join(' · '));
    row('fields', caps.supportedVoxelDims.map((d) => `${d}³`).join(' ') || 'none');
    row('clipmap', caps.clipmapSupported ? 'yes' : `no — ${caps.clipmapReason}`);
    row('features', caps.features.length ? caps.features.slice(0, 6).join(', ') + (caps.features.length > 6 ? ` +${caps.features.length - 6}` : '') : 'none');
    row('shortfall', caps.shortfalls.length ? '' : 'none');
    for (const s of caps.shortfalls) row('', `${s.key} ${s.supported} < ${s.wanted}`);
    row('HDR', caps.hdrOutput ? (renderer.hdrOutput ? 'on (rgba16float, extended)' : 'available') : 'unavailable');

    const status = typeof renderer.getPipelineStatus === 'function' ? renderer.getPipelineStatus() : null;
    if (status) {
        const parts = [
            ...status.ready.map((g) => `${g.name} ${g.ms}ms`),
            ...status.compiling.map((n) => `${n} compiling…`),
            ...status.failed.map((g) => `${g.name} FAILED`),
        ];
        row('pipelines', parts.join(' · ') || 'none yet');
        if (status.sceneFormat) row('formats', `scene ${status.sceneFormat} · canvas ${status.canvasFormat}`);
    }

    const t = typeof renderer.getFrameTimings === 'function' ? renderer.getFrameTimings() : null;
    if (t?.gpuTimestamps && t.totalMs !== null) {
        row('GPU ms', `field ${fmt(t.fieldMs)}  brick ${fmt(t.brickMs)}`);
        row('', `scene ${fmt(t.sceneMs)}  post ${fmt(t.postMs)}  total ${fmt(t.totalMs)}`);
    } else if (t) {
        row('frame', `${fmt(t.cpuFrameMs, 1)} ms (${caps.timestampQuery ? 'waiting for timestamps' : 'no GPU timestamps'})`);
    }

    row('limits', '');
    for (const key of Object.keys(caps.limits).sort()) row('', `${key} ${caps.limits[key]}`);
    return lines.join('\n');
}

/**
 * The full plain-text report the "Copy diagnostics" button copies.
 * @param {any} renderer
 */
function gpuDiagnosticsReport(renderer) {
    return formatDiagnosticsReport(renderer.capabilities, {
        userAgent: typeof navigator !== 'undefined' ? navigator.userAgent : '',
        pipelines: typeof renderer.getPipelineStatus === 'function' ? renderer.getPipelineStatus() : null,
        timings: typeof renderer.getFrameTimings === 'function' ? renderer.getFrameTimings() : null,
        shaderMessages: (renderer.shaderDiagnostics ?? []).map((d) => d.text),
    });
}

/**
 * Mount the panel and the compile pill.
 * @param {any} renderer - A BrainRendererFacade.
 * @param {import('./frame-tasks.js').FrameTasks} frameTasks
 * @param {Document} [doc]
 */
export function setupGpuDiagnosticsPanel(renderer, frameTasks, doc = document) {
    const listeners = new AbortController();
    const { signal } = listeners;
    const out = doc.getElementById('gpu-diagnostics');
    const shaderOut = doc.getElementById('gpu-shader-messages');
    const copyBtn = doc.getElementById('btn-copy-gpu-diagnostics');
    const copyStatus = doc.getElementById('gpu-diagnostics-copy-status');
    const hdr = /** @type {HTMLInputElement|null} */ (doc.getElementById('gpu-hdr-output'));

    const pill = doc.createElement('div');
    pill.className = 'pipeline-compile-status';
    pill.setAttribute('role', 'status');
    pill.setAttribute('aria-live', 'polite');
    // [UI] In the shared bottom status stack (src/ui/toast.js) when the app made
    // one, so the pill and the loading card / toasts never sit on each other.
    (doc.getElementById('nw-status-stack') ?? doc.body)?.appendChild(pill);

    const showPipelineStatus = (status) => {
        const state = compileStatusText(status);
        setText(pill, state ? state.text : '');
        pill.classList.toggle('visible', Boolean(state));
        pill.classList.toggle('error', Boolean(state?.error));
    };

    const showShaderMessages = () => {
        if (!shaderOut) return;
        const errors = (renderer.shaderDiagnostics ?? []).filter((d) => d.type === 'error');
        setText(shaderOut, errors.map((d) => d.text).join('\n'));
    };

    const update = () => {
        setText(out, describeGpuDiagnostics(renderer));
        if (typeof renderer.getPipelineStatus === 'function') showPipelineStatus(renderer.getPipelineStatus());
        showShaderMessages();
        if (hdr) {
            const available = Boolean(renderer.capabilities?.hdrOutput) && typeof renderer.setHdrOutput === 'function';
            hdr.disabled = !available;
            hdr.closest('label')?.classList.toggle('capability-disabled', !available);
            if (!available) hdr.title = renderer.capabilities?.backend === 'webgl'
                ? 'WebGPU only — not available on the WebGL2 fallback renderer.'
                : 'Needs an HDR display and a browser with WebGPU canvas tone mapping.';
            hdr.checked = Boolean(renderer.hdrOutput);
        }
    };

    const canvas = renderer.canvas;
    canvas?.addEventListener?.('neuroweaver:pipelines', (/** @type {Event} */ e) => showPipelineStatus(/** @type {CustomEvent} */ (e).detail), { signal });
    canvas?.addEventListener?.('neuroweaver:shader-diagnostics', () => { showShaderMessages(); update(); }, { signal });

    hdr?.addEventListener('change', async () => {
        const wanted = hdr.checked;
        hdr.disabled = true;
        let ok = false;
        try {
            ok = await renderer.setHdrOutput?.(wanted);
        } catch (err) {
            console.warn('[HDR] setHdrOutput failed:', err);
        }
        if (!ok && copyStatus) copyStatus.textContent = wanted ? 'HDR output unavailable on this display/browser.' : 'Could not return to SDR output.';
        update();
    }, { signal });

    copyBtn?.addEventListener('click', async () => {
        const report = gpuDiagnosticsReport(renderer);
        try {
            await navigator.clipboard.writeText(report);
            if (copyStatus) copyStatus.textContent = 'Copied to the clipboard.';
        } catch {
            // Clipboard API refused (permissions, insecure context): show it to copy by hand.
            if (out) out.textContent = report;
            if (copyStatus) copyStatus.textContent = 'Clipboard unavailable — the report is shown above to copy by hand.';
        }
    }, { signal });

    update();
    const task = frameTasks.add('gpu-diagnostics', update, { hz: 1 });
    // Same convention as __clipmapDebug: a console/automation handle.
    /** @type {any} */ (window).__gpuDiagnostics = {
        renderer,
        report: () => gpuDiagnosticsReport(renderer),
        describe: () => describeGpuDiagnostics(renderer),
    };
    return { update, dispose: () => { listeners.abort(); task.dispose(); pill.remove(); } };
}
