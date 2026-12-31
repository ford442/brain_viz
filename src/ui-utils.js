// @ts-check
/** @typedef {import('./renderer-contract.js').AppRenderer} AppRenderer */
/** @typedef {import('./main-dom.js').UIInputs} UIInputs */
/** @typedef {import('./main-dom.js').UILabels} UILabels */

export class FilterUIOverlay {
    /** @param {HTMLElement} canvas */
    constructor(canvas) {
        this.canvas = canvas;
    }

    /** @param {string} filterString */
    applyFilter(filterString) {
        if (this.canvas) {
            this.canvas.style.filter = filterString;
        }
    }
}

/** @param {string} id */
const byId = (id) => document.getElementById(id);
/** @param {string} id */
const inputById = (id) => /** @type {HTMLInputElement|null} */ (document.getElementById(id));

/** Parameters each visualization style starts from. */
const STYLE_PRESETS = /** @type {Record<number, Record<string, number>>} */ ({
    4: { frequency: 3.0, smoothing: 0.85, amplitude: 0.8 },
    3: { amplitude: 1.0, smoothing: 0.95 },
    2: { frequency: 8.0, smoothing: 0.2, amplitude: 1.5 },
    1: { frequency: 5.0, smoothing: 0.5 },
    0: { frequency: 2.0, smoothing: 0.9 },
});

/** Sliders that "Calm" resets to the renderer's values. */
const CALM_KEYS = ['amplitude', 'frequency', 'smoothing', 'colorShift', 'sparkle', 'pointCloudDensity', 'fiberCoupling', 'shake', 'stress', 'cortisol', 'heavyMetal', 'cognitiveLoad', 'fluidActive', 'fogDensity', 'aberration', 'grain', 'focus', 'aperture', 'ambientLight', 'dirIntensity', 'lightDirX', 'lightDirY', 'lightDirZ'];

/** Stimulus buttons and where in the brain they inject. */
const REGION_BUTTONS = /** @type {const} */ ([
    { id: 'stim-frontal', pos: [0, 0, 1.2] },
    { id: 'stim-occipital', pos: [0, 0, -1.2] },
    { id: 'stim-parietal', pos: [0, 1.0, 0] },
    { id: 'stim-temporal', pos: [1.0, 0, 0] },
    { id: 'stim-deep', pos: [0, 0, 0] },
]);

/** @param {HTMLElement|null} btn */
function flashButton(btn) {
    if (!btn) return;
    btn.classList.remove('flashing');
    void btn.offsetWidth;
    btn.classList.add('flashing');
    setTimeout(() => btn.classList.remove('flashing'), 600);
}

function glowRegionButtons() {
    for (const btn of /** @type {NodeListOf<HTMLElement>} */ (document.querySelectorAll('.btn-region'))) {
        btn.classList.remove('calm-glow');
        void btn.offsetWidth;
        btn.classList.add('calm-glow');
        setTimeout(() => btn.classList.remove('calm-glow'), 800);
    }
}

/**
 * Wire the sliders, stimulus buttons and paint brush.
 * @param {AppRenderer} renderer
 * @param {UIInputs} uiInputs
 * @param {UILabels} uiLabels
 * @param {import('./paint-controller.js').PaintController|null} [paintController]
 * @returns {{ dispose: () => void }}
 */
export function initUIControls(renderer, uiInputs, uiLabels, paintController) {
    const listeners = new AbortController();
    const { signal } = listeners;
    const inputs = /** @type {Record<string, HTMLInputElement|HTMLSelectElement|null|undefined>} */ (uiInputs);
    const labels = /** @type {Record<string, HTMLElement|null|undefined>} */ (uiLabels);

    /**
     * @param {string} id
     * @param {(element: HTMLInputElement) => void} run
     */
    const onClick = (id, run) => {
        const element = inputById(id);
        element?.addEventListener('click', () => run(element), { signal });
    };
    /**
     * @param {string} id
     * @param {(value: number) => void} run
     */
    const onInput = (id, run) => {
        const element = inputById(id);
        element?.addEventListener('input', () => run(parseFloat(element.value)), { signal });
    };

    // [Neuro-Weaver] Sync UI State with Renderer Params
    /** @param {string} paramKey @param {string|number} paramValue */
    const syncParam = (paramKey, paramValue) => {
        const floatVal = parseFloat(String(paramValue));
        renderer.setParams({ [paramKey]: floatVal });
        const label = labels[paramKey];
        if (label) label.textContent = floatVal.toFixed(2);
    };

    for (const [key, inputEl] of Object.entries(inputs)) {
        if (!inputEl) continue;
        syncParam(key, inputEl.value);
        if (inputEl.tagName === 'SELECT') continue;
        inputEl.addEventListener('input', () => syncParam(key, inputEl.value), { signal });
    }

    const styleDropdown = /** @type {HTMLSelectElement|null} */ (byId('style-mode'));
    /** @type {ReturnType<typeof setTimeout>|undefined} */
    let toastTimer;
    styleDropdown?.addEventListener('change', () => {
        const selectedStyle = parseFloat(styleDropdown.value);
        renderer.setParams({ style: selectedStyle });
        const activePreset = STYLE_PRESETS[selectedStyle] || STYLE_PRESETS[0];
        for (const [key, value] of Object.entries(activePreset)) {
            renderer.setParams({ [key]: value });
            const input = inputs[key];
            if (input) input.value = String(value);
            syncParam(key, value);
        }
        // Sync SynaptiX style dropdown
        const synaptixStyle = /** @type {HTMLSelectElement|null} */ (byId('style-mode-synaptix'));
        if (synaptixStyle) synaptixStyle.value = String(selectedStyle);
        // [Phase 10] Mode-change toast
        const controls = byId('controls');
        if (!controls) return;
        let toast = controls.querySelector('.mode-toast');
        if (!toast) {
            toast = document.createElement('div');
            toast.className = 'mode-toast';
            controls.appendChild(toast);
        }
        const shown = toast;
        const modeName = styleDropdown.options[styleDropdown.selectedIndex].text.replace(/^\d+\.\s*/, '');
        shown.textContent = `Mode: ${modeName}`;
        shown.classList.add('show');
        clearTimeout(toastTimer);
        toastTimer = setTimeout(() => shown.classList.remove('show'), 1000);
    }, { signal });

    // Altitude/Hypoxia Special Handler
    onInput('altitude', (altVal) => {
        renderer.setParams({ altitude: altVal });
        renderer.updateAltitudeState();
        if (uiLabels.altitude) uiLabels.altitude.textContent = altVal.toFixed(0);
        if (uiLabels.oxygen) uiLabels.oxygen.textContent = renderer.params.oxygenLevel.toFixed(2);
        if (uiLabels.metabolicRate) uiLabels.metabolicRate.textContent = renderer.params.metabolicRate.toFixed(2);
        // Sync read-only oxygen slider
        if (uiInputs.oxygen) uiInputs.oxygen.value = String(renderer.params.oxygenLevel);
    });

    // [Neuro-Weaver] Stimulus Button Event Listeners
    for (const { id, pos } of REGION_BUTTONS) {
        onClick(id, (btn) => {
            renderer.injectStimulus(pos[0], pos[1], pos[2], 1.0);
            flashButton(btn);
        });
    }

    onClick('stim-random', (btn) => {
        renderer.injectStimulus((Math.random() - 0.5) * 2, (Math.random() - 0.5) * 2, (Math.random() - 0.5) * 2, 1.0);
        flashButton(btn);
    });

    // The #hazard-duration slider is not passed on: neither backend takes a duration.
    const hazardIntensity = () => parseFloat(inputById('hazard-intensity')?.value ?? '') / 100.0;
    onClick('stim-electrical', (btn) => {
        renderer.injectElectrical(hazardIntensity());
        flashButton(btn);
    });
    onClick('stim-mercury', (btn) => {
        renderer.injectMercury(hazardIntensity());
        flashButton(btn);
    });

    onClick('stim-calm', (btn) => {
        renderer.calmState();
        flashButton(btn);
        glowRegionButtons();
        const params = /** @type {Record<string, any>} */ (renderer.params);
        for (const key of CALM_KEYS) {
            const input = inputs[key];
            if (input) input.value = String(params[key]);
            syncParam(key, params[key]);
        }
    });

    onClick('stim-reset', () => renderer.resetActivity());

    // [Paint Energy] Brush controls
    if (paintController) {
        onClick('paint-toggle', (btn) => {
            if (paintController.enabled) paintController.disable();
            else paintController.enable();
            btn.classList.toggle('active', paintController.enabled);
            btn.textContent = paintController.enabled ? 'Disable Paint Mode' : 'Enable Paint Mode';
        });
        onClick('paint-erase-toggle', (btn) => {
            paintController.setEraseMode(!paintController.erase);
            btn.classList.toggle('active', paintController.erase);
        });
        const brushSliderKeyMap = { 'paint-radius': 'radius', 'paint-intensity': 'intensity', 'paint-decay': 'decayHalfLife' };
        for (const [id, brushKey] of Object.entries(brushSliderKeyMap)) {
            onInput(id, (value) => {
                paintController.setBrush({ [brushKey]: value });
                const label = byId(`val-${id}`);
                if (label) label.textContent = value.toFixed(2);
            });
        }
        onClick('paint-clear', () => paintController.clearPaint());
    }

    return {
        dispose: () => {
            listeners.abort();
            clearTimeout(toastTimer);
        },
    };
}

/**
 * The Director HUD: a camera readout (RotX / RotY / Zoom) and Copy State, for
 * authoring routine camera moves. Hidden until Director Mode is switched on
 * (Cinematic tab, or ?director=1): it used to sit on top of the control panel
 * on every load. Styled and placed by #director-tools in panels.css.
 * @param {AppRenderer} renderer
 * @param {import('./routine-player.js').RoutinePlayer|null} player
 */
export function initDirectorTools(renderer, player) {
    const listeners = new AbortController();
    const { signal } = listeners;
    const container = document.createElement('div');
    container.id = 'director-tools';
    container.hidden = true;
    container.setAttribute('role', 'region');
    container.setAttribute('aria-label', 'Director Mode camera readout');

    /** @param {boolean} visible */
    const setVisible = (visible) => {
        container.hidden = !visible;
        const toggle = inputById('director-mode-toggle');
        if (toggle) toggle.checked = visible;
    };
    const modeToggle = inputById('director-mode-toggle');
    modeToggle?.addEventListener('change', () => setVisible(modeToggle.checked), { signal });
    if (new URLSearchParams(window.location.search).get('director') === '1') queueMicrotask(() => setVisible(true));

    const title = document.createElement('div');
    title.className = 'director-title';
    title.textContent = 'DIRECTOR MODE';
    const close = document.createElement('button');
    close.type = 'button';
    close.className = 'director-close';
    close.setAttribute('aria-label', 'Hide Director HUD');
    close.textContent = '×';
    close.addEventListener('click', () => setVisible(false), { signal });
    title.appendChild(close);
    container.appendChild(title);

    /** @param {string} key */
    const readout = (key) => {
        const div = document.createElement('div');
        div.style.marginBottom = '2px';
        const label = document.createElement('span');
        label.textContent = `${key}: `;
        label.style.color = '#aaa';
        const value = document.createElement('span');
        value.textContent = '0.00';
        value.style.color = '#0ff';
        div.append(label, value);
        container.appendChild(div);
        return value;
    };
    const labels = { RotX: readout('RotX'), RotY: readout('RotY'), Zoom: readout('Zoom') };

    const copyBtn = document.createElement('button');
    copyBtn.type = 'button';
    copyBtn.className = 'director-copy';
    copyBtn.textContent = '📋 Copy State';
    copyBtn.addEventListener('click', () => {
        if (player) {
            player.logCameraState();
        } else {
            console.warn('Player not available for logging');
        }
        const origText = copyBtn.textContent;
        copyBtn.textContent = '✅ Logged to Console';
        setTimeout(() => { copyBtn.textContent = origText; }, 1500);
    }, { signal });
    container.appendChild(copyBtn);

    document.body.appendChild(container);
    return {
        ...labels,
        dispose: () => {
            listeners.abort();
            container.remove();
        },
    };
}

/** @returns {{ dispose: () => void }} */
export function initTooltips() {
    const listeners = new AbortController();
    const { signal } = listeners;
    const tooltip = byId('nw-tooltip') ?? document.body.appendChild(Object.assign(document.createElement('div'), { id: 'nw-tooltip' }));

    /** @type {ReturnType<typeof setTimeout>|undefined} */
    let showTimeout;
    /** @type {Element|null} */
    let currentTarget = null;

    const hide = () => {
        clearTimeout(showTimeout);
        currentTarget = null;
        tooltip.classList.remove('visible');
    };

    /** @param {HTMLElement} target */
    const position = (target) => {
        const rect = target.getBoundingClientRect();
        const ttRect = tooltip.getBoundingClientRect();
        let top = rect.top + window.scrollY - ttRect.height - 8;
        let left = rect.left + window.scrollX + (rect.width / 2) - (ttRect.width / 2);
        // Flip to below if too close to top
        if (top < window.scrollY + 10) {
            top = rect.bottom + window.scrollY + 8;
        }
        // Clamp horizontal
        left = Math.max(8, Math.min(left, window.innerWidth - ttRect.width - 8));
        tooltip.style.top = `${top}px`;
        tooltip.style.left = `${left}px`;
    };

    // Touch screens emulate a hover on tap; a tooltip then sits over the control
    // the user just pressed. Hover-capable pointers only.
    const canHover = !window.matchMedia || window.matchMedia('(hover: hover)').matches;
    /** @param {HTMLElement} target */
    const show = (target) => {
        if (!canHover) return;
        const text = target.dataset.tooltip || target.title || '';
        if (!text) return;
        tooltip.textContent = text;
        tooltip.style.display = 'block';
        // Force layout so we can measure
        void tooltip.offsetWidth;
        position(target);
        tooltip.classList.add('visible');
    };

    /** @param {Event} event */
    const hovered = (event) => /** @type {HTMLElement|null} */ (/** @type {Element} */ (event.target).closest('[data-tooltip], [title]'));

    document.body.addEventListener('mouseover', (e) => {
        const target = hovered(e);
        if (!target) { hide(); return; }
        if (target === currentTarget) return;
        hide();
        currentTarget = target;
        showTimeout = setTimeout(() => show(target), 400);
    }, { signal });

    document.body.addEventListener('mouseout', (e) => {
        const target = hovered(e);
        if (target && target === currentTarget) hide();
    }, { signal });

    window.addEventListener('scroll', hide, { capture: true, signal });
    window.addEventListener('resize', hide, { signal });

    return {
        dispose: () => {
            hide();
            listeners.abort();
            tooltip.remove();
        },
    };
}

/**
 * A value bubble over whichever range slider is in use.
 * @param {HTMLElement|null} container
 * @returns {{ dispose: () => void }}
 */
export function initRangeTooltips(container) {
    if (!container) return { dispose: () => {} };
    const listeners = new AbortController();
    const { signal } = listeners;
    const tooltip = document.createElement('div');
    tooltip.id = 'range-tooltip';
    Object.assign(tooltip.style, {
        position: 'absolute',
        display: 'none',
        pointerEvents: 'none',
        zIndex: '1000',
        background: 'rgba(0, 20, 40, 0.9)',
        color: '#00ffaa',
        fontFamily: "'JetBrains Mono', monospace",
        fontSize: '11px',
        padding: '2px 6px',
        borderRadius: '4px',
        border: '1px solid rgba(0, 229, 229, 0.3)',
        whiteSpace: 'nowrap',
        transition: 'opacity 0.15s ease'
    });
    document.body.appendChild(tooltip);

    /** @param {HTMLInputElement} range */
    const positionTooltip = (range) => {
        const rect = range.getBoundingClientRect();
        const min = parseFloat(range.min || '0');
        const max = parseFloat(range.max || '100');
        const val = parseFloat(range.value || '0');
        const percent = max === min ? 0 : (val - min) / (max - min);
        const thumbWidth = 14;
        const thumbCenter = percent * (rect.width - thumbWidth) + thumbWidth / 2;
        const tooltipRect = tooltip.getBoundingClientRect();
        const top = rect.top + window.scrollY - tooltipRect.height - 6;
        const left = rect.left + window.scrollX + thumbCenter - (tooltipRect.width / 2);
        tooltip.style.top = `${top}px`;
        tooltip.style.left = `${left}px`;
    };
    /** @param {HTMLInputElement} range */
    const show = (range) => {
        tooltip.textContent = range.value;
        tooltip.style.display = 'block';
        tooltip.style.opacity = '1';
        positionTooltip(range);
    };
    const hide = () => {
        tooltip.style.opacity = '0';
        setTimeout(() => {
            if (tooltip.style.opacity === '0') tooltip.style.display = 'none';
        }, 150);
    };
    // Delegated, so sliders added later (src/main-features.js) are covered too.
    /** @param {(range: HTMLInputElement) => void} handler */
    const onRange = (handler) => (/** @type {Event} */ evt) => {
        if (evt.target instanceof HTMLInputElement && evt.target.type === 'range') handler(evt.target);
    };
    for (const type of ['input', 'mouseover', 'focusin']) container.addEventListener(type, onRange(show), { signal });
    for (const type of ['mouseout', 'focusout']) container.addEventListener(type, onRange(hide), { signal });

    return {
        dispose: () => {
            listeners.abort();
            tooltip.remove();
        },
    };
}
