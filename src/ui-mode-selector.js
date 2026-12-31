// @ts-check
// ui-mode-selector.js
// [V3.3] Prominent, always-visible visualization-mode selector (segmented pill control).
// It reuses the existing #style-mode <select> change pipeline as the single source of
// truth so presets, the mode toast, and SynaptiX dropdown sync all run unchanged.
// Switching modes only updates a uniform (no pipeline rebuild), so rapid toggling is
// glitch-free and works regardless of the active renderer backend (WebGPU or WebGL2).

export const MODE_DEFS = [
    { style: 0, name: 'Organic',    key: '1', desc: 'Organic surface — smooth volumetric cortical shell.' },
    { style: 1, name: 'Cyber',      key: '2', desc: 'Cyber wireframe — glowing circuit lattice.' },
    { style: 2, name: 'Connectome', key: '3', desc: 'Connectome — symmetrical glowing DTI fibre tracts.' },
    { style: 3, name: 'Heatmap',    key: '4', desc: 'Heatmap — volumetric thermal activity field.' },
    { style: 4, name: 'SynaptiX',   key: '5', desc: 'SynaptiX — multi-brain mirror space.' },
];

/**
 * @param {import('./renderer-contract.js').AppRenderer} renderer
 * @param {import('./keymap.js').Keymap} [keymap] The digit keys of MODE_DEFS switch style only.
 */
export function setupModeSelector(renderer, keymap) {
    const selector = document.getElementById('mode-selector');
    const styleDropdown = /** @type {HTMLSelectElement|null} */ (document.getElementById('style-mode'));
    if (!selector || !styleDropdown) {
        return { applyStyle: (/** @type {number} */ _style) => {}, syncActive: (/** @type {number} */ _style) => {}, dispose: () => {} };
    }

    const listeners = new AbortController();
    const pills = /** @type {HTMLElement[]} */ (Array.from(selector.querySelectorAll('.mode-pill')));

    /** @param {number} styleValue */
    const syncActive = (styleValue) => {
        const v = Math.floor(styleValue);
        for (const pill of pills) pill.classList.toggle('active', parseInt(pill.dataset.style ?? '', 10) === v);
    };

    /** @param {number} styleValue */
    const applyStyle = (styleValue) => {
        // Drive the canonical dropdown so every existing change-listener fires exactly once.
        if (parseFloat(styleDropdown.value) !== styleValue) {
            styleDropdown.value = String(styleValue);
            styleDropdown.dispatchEvent(new Event('change', { bubbles: true }));
        } else {
            renderer.setParams({ style: styleValue });
        }
        syncActive(styleValue);
    };

    for (const pill of pills) {
        pill.addEventListener('click', () => applyStyle(parseFloat(pill.dataset.style ?? '')), { signal: listeners.signal });
    }
    const removeKeys = keymap?.on('style', ({ style }) => applyStyle(style));

    syncActive(renderer.params.style);
    return {
        applyStyle,
        syncActive,
        dispose: () => {
            listeners.abort();
            removeKeys?.();
        },
    };
}
