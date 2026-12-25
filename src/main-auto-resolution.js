// @ts-check
// [Neuro-Weaver] Wires the ResolutionGovernor to the renderer, the Field
// Resolution control and the tab's visibility.
//
// `?autoResolution=0` turns it off: for checks that measure or screenshot a
// given resolution on a software adapter, which never meets a real-time budget.
import { ResolutionGovernor } from './resolution-governor.js';
import { showToast } from './ui/toast.js';

/**
 * Change the field resolution and carry the live field over. On the WebGPU
 * compute path the field lives on the GPU, and `setVoxelDim()` resamples the CPU
 * copy, so that copy is refreshed first.
 * @param {import('./renderer-contract.js').BrainRendererFacade} renderer
 * @param {number} dim
 */
export async function changeVoxelDim(renderer, dim) {
    await renderer.getVoxelDataSnapshot();
    renderer.setVoxelDim(dim);
}

/**
 * @param {import('./renderer-contract.js').AppRenderer} renderer
 * @returns {(timestamp: number) => void} Call once per animation frame.
 */
export function setupAutoResolution(renderer) {
    const governor = new ResolutionGovernor();
    const toggle = /** @type {HTMLInputElement|null} */ (document.getElementById('voxel-dim-auto'));
    if (toggle) {
        toggle.checked = new URLSearchParams(window.location.search).get('autoResolution') !== '0';
        const apply = () => { governor.enabled = toggle.checked; governor.reset(); };
        toggle.addEventListener('change', apply);
        apply();
    }
    // Animation frames stop while the tab is hidden; that gap is not a slow frame.
    document.addEventListener('visibilitychange', () => governor.reset());

    const select = /** @type {HTMLSelectElement|null} */ (document.getElementById('select-voxel-dim'));
    let shown = renderer.voxelDim;
    let changing = false;
    return (timestamp) => {
        if (renderer.voxelDim !== shown) {
            // Also follows a change made by a routine, a session or the API.
            shown = renderer.voxelDim;
            if (select) select.value = String(shown);
        }
        if (changing) return;
        const from = renderer.voxelDim;
        const next = governor.observe(timestamp, {
            dim: from,
            frames: renderer.framesRendered ?? 0,
            supported: renderer.capabilities?.supportedVoxelDims,
            gpuMs: renderer.getFrameTimings().totalMs,
        });
        if (next === null) return;
        changing = true;
        changeVoxelDim(renderer, next).then(() => {
            const status = document.getElementById('voxel-dim-status');
            if (status) status.textContent = `Field at ${next}³, lowered automatically from ${from}³.`;
            showToast({
                kind: 'info',
                reason: 'auto-resolution',
                title: `Field resolution lowered to ${next}³`,
                message: `${from}³ was too slow on this device. To keep it anyway, choose it again under Activity → Field Resolution.`,
                timeoutMs: 9000,
            });
        }).catch((error) => {
            console.warn('[Field Resolution] Automatic step-down failed:', error);
        }).finally(() => { changing = false; });
    };
}
