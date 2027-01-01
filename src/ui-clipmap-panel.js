// @ts-check
// ui-clipmap-panel.js
// [Clipmap] Activity tab: fine-brick controls and the GPU-time HUD.
//
// The HUD is the first reader of GPUTimer: per-pass GPU time (coarse field,
// fine brick, scene, post), the budget the governor holds the clipmap to, and
// what the clipmap is doing about it. It reads only the shared facade
// (getFrameTimings / getClipmapState / setClipmapOptions), so it works — with
// less to say — on the WebGL2 fallback too.
import { setStyle, setText } from './ui/dom-write.js';

/** @param {unknown} value */
const fmt = (value, digits = 2) => (typeof value === 'number' && Number.isFinite(value) ? value.toFixed(digits) : '—');
/** @param {unknown} v */
const vec = (v) => (Array.isArray(v) ? `(${v.map((x) => x.toFixed(2)).join(',')})` : '—');

/**
 * The HUD text: short two-column lines, sized for the ~280 px control panel.
 * @param {import('./renderer-contract.js').BrainRendererFacade} renderer
 */
function describe(renderer) {
    const t = renderer.getFrameTimings();
    const c = renderer.getClipmapState();
    const lines = [];
    const row = (/** @type {string} */ key, /** @type {string} */ value) => lines.push(`${key.padEnd(9)}${value}`);

    if (t.gpuTimestamps && t.totalMs !== null) {
        row('GPU ms', `field ${fmt(t.fieldMs)}  brick ${fmt(t.brickMs)}`);
        row('', `scene ${fmt(t.sceneMs)}  post ${fmt(t.postMs)}`);
        row('', `stats ${fmt(t.statsMs)}`);
        row('total', `${fmt(t.totalMs)} / ${fmt(t.budgetMs, 1)} ms budget`);
    } else if (t.backend === 'webgpu') {
        row('GPU', t.gpuTimestamps ? 'waiting for timestamps…' : 'no timestamp-query');
        row('frame', `${fmt(t.cpuFrameMs, 1)} ms (budget signal)`);
    } else {
        row('frame', `${fmt(t.cpuFrameMs, 1)} ms (no GPU timing)`);
        row('CPU step', `${fmt(t.cpuFieldStepMs)} ms  stats ${fmt(t.cpuStatsMs)}`);
    }
    row('pressure', `${fmt(t.pressure)}  LoD load ${fmt(t.lodLoad)}`);

    if (!c.supported) {
        row('Brick', c.backend === 'webgpu' ? (c.reason || 'unavailable') : 'WebGPU only');
    } else if (!c.active) {
        row('Brick', !c.options?.enabled ? 'disabled' : c.tier === 0 ? `off (tier ${c.tierName})` : 'off — zoom in');
    } else {
        row('Brick', `${c.mode} · ${c.tierName} · w ${fmt(c.weight)}`);
        row('', `${c.brickDim}³ of ${c.latticeDim}³ at ${vec(c.center)}`);
        const a = c.affinity;
        row('tracts', `${a.resident}/${a.resident + a.pending} chunks · ${(a.cacheBytes / 1048576).toFixed(1)} MB`);
    }
    if (c.supported && c.patch) {
        const p = c.patch;
        row('Patch', p.state === 'off' ? (renderer.getCortexMesh() ? 'off — a loaded cortex is shown' : 'off')
            : p.state === 'building' ? 'generating…'
                : `${p.state} · ${p.vertices} v · ${p.somas} somas`);
    }
    return { text: lines.join('\n'), timings: t, state: c };
}

/**
 * @param {import('./renderer-contract.js').BrainRendererFacade} renderer
 * @param {import('./frame-tasks.js').FrameTasks} frameTasks
 */
export function setupClipmapPanel(renderer, frameTasks) {
    const listeners = new AbortController();
    const enable = /** @type {HTMLInputElement|null} */ (document.getElementById('clipmap-enable'));
    const patch = /** @type {HTMLInputElement|null} */ (document.getElementById('clipmap-patch'));
    const autoQuality = /** @type {HTMLInputElement|null} */ (document.getElementById('clipmap-auto-quality'));
    const focus = /** @type {HTMLSelectElement|null} */ (document.getElementById('clipmap-focus'));
    const hud = document.getElementById('gpu-hud');
    const fill = document.getElementById('gpu-budget-fill');

    const apply = () => renderer.setClipmapOptions({
        enabled: enable ? enable.checked : true,
        patch: patch ? patch.checked : true,
        autoQuality: autoQuality ? autoQuality.checked : true,
        focus: focus ? /** @type {'auto'|'camera'|'stimulus'} */ (focus.value) : 'auto',
    });
    apply();
    // [Capabilities] Whether the device can hold the brick at all. Not the
    // setClipmapOptions() result: that is false while the brick pipelines are
    // still compiling in the background, which is not a reason to disable.
    const supported = renderer.capabilities?.initialized ? renderer.capabilities.clipmapSupported : renderer.getClipmapState().supported;
    for (const el of [enable, patch, autoQuality, focus]) {
        if (!el) continue;
        el.addEventListener('change', apply, { signal: listeners.signal });
        if (!supported) {
            el.disabled = true;
            if (renderer.capabilities?.clipmapReason) el.title = renderer.capabilities.clipmapReason;
        }
    }

    const update = () => {
        // Loading a cortex turns the patch off, and says why.
        const { corticalPatchSupported, corticalPatchReason } = renderer.capabilities;
        if (patch && supported && patch.disabled === corticalPatchSupported) {
            patch.disabled = !corticalPatchSupported;
            patch.title = corticalPatchReason;
        }
        const { text, timings } = describe(renderer);
        setText(hud, text);
        if (fill) {
            const cost = timings.totalMs ?? null;
            const ratio = cost !== null && timings.budgetMs ? cost / timings.budgetMs : timings.pressure * 1.25;
            setStyle(fill, 'width', `${Math.round(Math.min(1, ratio) * 100)}%`);
            fill.classList.toggle('over', ratio > 1);
        }
    };
    update();
    const task = frameTasks.add('clipmap-hud', update, { hz: 4 });

    // Same convention as __xrDebug / __bciDebug: a console/automation handle.
    /** @type {any} */ (window).__clipmapDebug = {
        renderer,
        getState: () => renderer.getClipmapState(),
        getTimings: () => renderer.getFrameTimings(),
        setOptions: (/** @type {Parameters<typeof renderer.setClipmapOptions>[0]} */ options) => renderer.setClipmapOptions(options),
        describe: () => describe(renderer).text,
    };
    return {
        update,
        dispose: () => {
            listeners.abort();
            task.dispose();
        },
    };
}
