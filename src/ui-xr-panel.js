// @ts-check
import { buildRendererUrl } from './brain-renderer-factory.js';
import { WebXRManager } from './webxr-manager.js';

/**
 * @param {import('./renderer-contract.js').AppRenderer} renderer
 * @param {import('./routine-player.js').RoutinePlayer} player
 * @returns {WebXRManager & import('./app-context.js').Disposable}
 */
export function setupXrPanel(renderer, player) {
    const listeners = new AbortController();
    const { signal } = listeners;
    const manager = new WebXRManager(renderer, player);
    /** @param {string} id */
    const button = (id) => /** @type {HTMLButtonElement|null} */ (document.getElementById(id));
    const status = document.getElementById('xr-status');
    const enterVr = button('btn-xr-enter-vr');
    const enterAr = button('btn-xr-enter-ar');
    const end = button('btn-xr-end');
    const switchWebgl = button('btn-xr-switch-webgl');
    const preset = /** @type {HTMLSelectElement|null} */ (document.getElementById('xr-lobe-preset'));
    const style = /** @type {HTMLSelectElement|null} */ (document.getElementById('xr-style'));

    /** @param {{ status: string, support: { vr: boolean, ar: boolean }, presenting: boolean }} state */
    const renderStatus = ({ status: message, support, presenting }) => {
        if (status) status.textContent = message;
        const webglReady = renderer.backendType === 'webgl';
        if (enterVr) enterVr.disabled = presenting || !webglReady || !support.vr;
        if (enterAr) enterAr.disabled = presenting || !webglReady || !support.ar;
        if (end) end.disabled = !presenting;
        if (switchWebgl) switchWebgl.style.display = webglReady ? 'none' : '';
    };
    manager.onStatus = renderStatus;

    /** @param {string} mode */
    const enter = async (mode) => {
        try {
            await manager.enter(mode);
        } catch (error) {
            manager.status = `Could not enter XR: ${/** @type {Error} */ (error).message}`;
            manager._emitStatus();
        }
    };
    enterVr?.addEventListener('click', () => enter('immersive-vr'), { signal });
    enterAr?.addEventListener('click', () => enter('immersive-ar'), { signal });
    end?.addEventListener('click', () => manager.end(), { signal });
    preset?.addEventListener('change', () => manager.teleportToPreset(preset.value), { signal });
    style?.addEventListener('change', () => renderer.setParams({ style: Number(style.value) }), { signal });
    switchWebgl?.addEventListener('click', () => {
        const url = new URL(buildRendererUrl('webgl'));
        url.searchParams.set('openTab', 'xr');
        window.location.assign(url.toString());
    }, { signal });

    /** @type {any} */ (window).__xrDebug = {
        manager,
        getState: () => ({
            status: manager.status,
            support: { ...manager.support },
            presenting: manager.isPresenting,
            mode: manager.mode,
            frameCount: manager.frameCount,
            rig: { ...manager.rig, position: [...manager.rig.position] },
            renderer: renderer.backendType,
        }),
    };
    manager.checkSupport().catch((error) => {
        manager.status = `XR support check failed: ${error.message}`;
        manager._emitStatus();
    });
    return Object.assign(manager, {
        dispose: () => {
            listeners.abort();
            manager.onStatus = null;
            manager.end().catch((error) => console.warn('[XR] Session did not end:', error));
        },
    });
}
