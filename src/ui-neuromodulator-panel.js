// @ts-check
// ui-neuromodulator-panel.js
import { DEFAULT_PROFILES, getCustomProfile, saveCustomProfile } from './neuromodulators.js';
import { showToast } from './ui/toast.js';
import { appWindow } from './app-window.js';

/** @typedef {ReturnType<typeof getCustomProfile>} NeuromodulatorProfile */

/**
 * @param {import('./renderer-contract.js').AppRenderer} _renderer Params are set through visualizerAPI.
 * @param {HTMLElement} controls
 * @returns {{ dispose: () => void }}
 */
export function setupNeuromodulatorPanel(_renderer, controls) {
    const listeners = new AbortController();
    const { signal } = listeners;
    const profiles = /** @type {Record<string, NeuromodulatorProfile>} */ (DEFAULT_PROFILES);
    /** @param {NeuromodulatorProfile} profile */
    const applyProfile = (profile) => appWindow.visualizerAPI?.setNeuromodulatorParams?.(profile);
    const neuroContainer = document.createElement('div');
    neuroContainer.style.marginTop = '10px';
    neuroContainer.style.paddingTop = '10px';
    neuroContainer.style.borderTop = '1px solid #444';

    const neuroTitle = document.createElement('div');
    neuroTitle.id = 'neuro-panel-title';
    neuroTitle.textContent = 'Neuromodulator Profile';
    neuroTitle.dataset.tooltip = "Live-edit decay, diffusion and regional retention of the neural field (docs/tensor-physics.md §3.4)";
    neuroTitle.style.color = '#ffffff';
    neuroTitle.style.fontSize = '12px';
    neuroTitle.style.fontWeight = 'bold';
    neuroTitle.style.marginBottom = '6px';
    neuroContainer.appendChild(neuroTitle);

    const select = document.createElement('select');
    select.id = 'neuro-profile-select';
    select.style.width = '100%';
    select.style.marginBottom = '8px';
    select.style.background = '#222';
    select.style.color = '#fff';
    select.style.border = '1px solid #555';
    select.style.padding = '4px';

    Object.keys(profiles).forEach(key => {
        const opt = document.createElement('option');
        opt.value = key;
        opt.textContent = profiles[key].name;
        select.appendChild(opt);
    });
    const customOpt = document.createElement('option');
    customOpt.value = 'custom';
    customOpt.textContent = 'Custom';
    select.appendChild(customOpt);

    neuroContainer.appendChild(select);

    const slidersContainer = document.createElement('div');
    slidersContainer.id = 'neuro-sliders-container';

    // [Tensor Physics] `scope` says what a slider actually reaches, and the
    // row shows it. These sliders used to look identical while only some of
    // them did anything; see docs/tensor-physics.md §3.4 and §6.14.
    //   field   — read by the neural field on WebGPU, WASM and WebGL
    //   visual  — read by a render shader only
    const SCOPE_BADGES = /** @type {const} */ ({
        field: { text: 'field', color: '#00ffaa', tooltip: 'Changes the simulated neural field on every renderer (WebGPU, WASM, WebGL).' },
        visual: { text: 'visual only', color: '#ffcc66', tooltip: 'Changes rendering only — the simulated field is unaffected.' },
    });
    const sliders = /** @type {const} */ ([
        { id: 'neuro-diffusion', label: 'Diffusion Rate', min: 0.0, max: 0.5, step: 0.01, prop: 'diffusionRate', scope: 'field',
          tooltip: 'How far activity spreads per step. 0.1 = unchanged; 0 = no spread.' },
        { id: 'neuro-decay', label: 'Decay Rate', min: 0.8, max: 1.0, step: 0.001, prop: 'decayRate', scope: 'field',
          tooltip: 'Per-step retention. Higher keeps activity longer; 0.96 = unchanged.' },
        { id: 'neuro-pulse', label: 'Pulse Saturation', min: 0.0, max: 3.0, step: 0.1, prop: 'pulseSaturation', scope: 'visual',
          tooltip: 'Amplifies soma emissive core and sparkle intensity.' },
        { id: 'neuro-trail', label: 'Trail Length', min: 0.0, max: 5.0, step: 0.1, prop: 'trailLength', scope: 'visual',
          tooltip: 'Connectome fiber pulse trails. Values below 1 have no effect.' },
        { id: 'neuro-ret-front', label: 'Retention: Frontal', min: -1.0, max: 2.0, step: 0.1, prop: 'retentionBias', subprop: 'frontal', scope: 'field',
          tooltip: 'Frontal lobe retention. Each +1 above 0.5 halves its activity loss.' },
        { id: 'neuro-ret-occ', label: 'Retention: Occipital', min: -1.0, max: 2.0, step: 0.1, prop: 'retentionBias', subprop: 'occipital', scope: 'field',
          tooltip: 'Occipital lobe retention. Each +1 above 0.0 halves its activity loss.' },
        { id: 'neuro-ret-temp', label: 'Retention: Temporal', min: -1.0, max: 2.0, step: 0.1, prop: 'retentionBias', subprop: 'temporal', scope: 'field',
          tooltip: 'Temporal lobe retention. Each +1 above 0.2 halves its activity loss.' },
        { id: 'neuro-ret-par', label: 'Retention: Parietal', min: -1.0, max: 2.0, step: 0.1, prop: 'retentionBias', subprop: 'parietal', scope: 'field',
          tooltip: 'Parietal lobe retention. Each +1 above 0.2 halves its activity loss.' }
    ]);

    /** @type {Record<string, HTMLInputElement>} */
    const sliderElements = {};
    /** @param {string} key */
    const sliderValue = (key) => parseFloat(sliderElements[key].value);

    /** The sliders as a custom profile. @returns {NeuromodulatorProfile} */
    const readProfile = () => ({
        name: 'Custom',
        color: '#ffffff',
        diffusionRate: sliderValue('diffusionRate'),
        decayRate: sliderValue('decayRate'),
        pulseSaturation: sliderValue('pulseSaturation'),
        trailLength: sliderValue('trailLength'),
        retentionBias: {
            frontal: sliderValue('retentionBias_frontal'),
            occipital: sliderValue('retentionBias_occipital'),
            temporal: sliderValue('retentionBias_temporal'),
            parietal: sliderValue('retentionBias_parietal'),
        },
    });

    sliders.forEach(s => {
        const wrap = document.createElement('div');
        wrap.className = 'control-row';
        wrap.style.marginBottom = '4px';

        const label = document.createElement('label');
        label.textContent = s.label;
        label.style.flex = '1';
        label.style.fontSize = '11px';

        const badge = SCOPE_BADGES[s.scope];
        const scopeTag = document.createElement('span');
        scopeTag.className = 'neuro-scope-badge';
        scopeTag.dataset.scope = s.scope;
        scopeTag.textContent = badge.text;
        scopeTag.style.marginLeft = '4px';
        scopeTag.style.fontSize = '9px';
        scopeTag.style.color = badge.color;
        scopeTag.style.opacity = '0.85';
        label.appendChild(scopeTag);
        label.dataset.tooltip = s.tooltip ? `${s.tooltip} ${badge.tooltip}` : badge.tooltip;

        const valLabel = document.createElement('span');
        valLabel.style.width = '30px';
        valLabel.style.textAlign = 'right';
        valLabel.style.fontSize = '11px';
        valLabel.style.color = '#00ffaa';

        const input = document.createElement('input');
        input.type = 'range';
        input.min = String(s.min);
        input.max = String(s.max);
        input.step = String(s.step);
        input.style.flex = '2';

        input.addEventListener('input', () => {
            valLabel.textContent = input.value;
            if (!appWindow.visualizerAPI?.setNeuromodulatorParams) return;
            // If a built-in profile is modified, switch to Custom automatically
            select.value = 'custom';
            applyProfile(readProfile());
        }, { signal });

        wrap.appendChild(label);
        wrap.appendChild(input);
        wrap.appendChild(valLabel);
        slidersContainer.appendChild(wrap);

        sliderElements['subprop' in s ? `${s.prop}_${s.subprop}` : s.prop] = input;
    });

    neuroContainer.appendChild(slidersContainer);

    const saveBtn = document.createElement('button');
    saveBtn.textContent = 'Save as Custom';
    saveBtn.style.width = '100%';
    saveBtn.style.marginTop = '6px';
    saveBtn.style.padding = '4px';
    saveBtn.style.background = '#333';
    saveBtn.style.color = '#fff';
    saveBtn.style.border = '1px solid #555';
    saveBtn.style.cursor = 'pointer';

    saveBtn.addEventListener('click', () => {
        saveCustomProfile(readProfile());
        showToast({ kind: 'ok', reason: 'neuromod-profile', message: 'Custom neuromodulator profile saved.' });
    }, { signal });

    neuroContainer.appendChild(saveBtn);
    controls.appendChild(neuroContainer);

    /** @param {string} key @param {number} value */
    const showSlider = (key, value) => {
        sliderElements[key].value = String(value);
        const label = sliderElements[key].nextElementSibling;
        if (label) label.textContent = String(value);
    };

    /** @param {string} profileKey */
    function loadProfileToUI(profileKey) {
        const profile = profileKey === 'custom' ? getCustomProfile() : profiles[profileKey];
        if (!profile) return;

        neuroTitle.style.color = profile.color;
        for (const key of /** @type {const} */ (['diffusionRate', 'decayRate', 'pulseSaturation', 'trailLength'])) {
            showSlider(key, profile[key]);
        }
        for (const lobe of /** @type {const} */ (['frontal', 'occipital', 'temporal', 'parietal'])) {
            showSlider(`retentionBias_${lobe}`, profile.retentionBias[lobe]);
        }
        applyProfile(profile);
    }

    select.addEventListener('change', () => loadProfileToUI(select.value), { signal });

    // We must expose a way to externally update the UI (e.g. from marker events)
    appWindow.updateNeuromodulatorUI = (profileKey) => {
        if (select.value !== profileKey) {
            select.value = profileKey;
            loadProfileToUI(profileKey);
        }
    };

    // Initialize UI and sliders on load
    loadProfileToUI(select.value);

    return {
        dispose: () => {
            listeners.abort();
            delete appWindow.updateNeuromodulatorUI;
            neuroContainer.remove();
        },
    };
}
