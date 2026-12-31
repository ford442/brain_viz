// @ts-check
// ui-live-input-panel.js — wires the Live tab's mapping matrix to a
// LiveInputBus instance. Mirrors ui-training-panel.js / ui-bci-panel.js:
// static markup lives in src/ui/templates/tab-live.js, this file queries it
// by id and owns the dynamic mapping rows.
import { LIVE_INPUT_SINKS } from './live-input-bus.js';
import { showToast } from './ui/toast.js';

/** @typedef {import('./live-input-bus.js').LiveInputBus} LiveInputBus */

/**
 * Replace a select's options. Names come from bridge messages and imported
 * profiles, so they are set as text, never parsed.
 * @param {HTMLSelectElement} select
 * @param {readonly string[]} values
 * @param {string} current
 */
function setOptions(select, values, current) {
    select.replaceChildren(...values.map((value) => new Option(value, value, value === current, value === current)));
}

/**
 * @param {LiveInputBus} bus
 * @param {ReturnType<typeof import('./live-input-bus.js').createMapping>} mapping
 * @param {() => void} rerender
 */
function buildRow(bus, mapping, rerender) {
    const row = document.createElement('div');
    row.style.cssText = 'display:grid;grid-template-columns:1fr 1fr 48px 44px 44px 20px 20px;gap:3px;align-items:center;font-size:10px;';

    const featureOptions = bus.listFeatures();
    const sourceSelect = document.createElement('select');
    setOptions(sourceSelect, [...new Set(featureOptions.map((f) => f.source))], mapping.source);
    const featureSelect = document.createElement('select');

    const syncFeatureOptions = () => {
        const features = featureOptions.filter((f) => f.source === sourceSelect.value).map((f) => f.feature);
        setOptions(featureSelect, features, mapping.feature);
    };
    syncFeatureOptions();

    sourceSelect.addEventListener('change', () => {
        syncFeatureOptions();
        bus.updateMapping(mapping.id, { source: sourceSelect.value, feature: featureSelect.value });
        bus.saveToLocalStorage();
    });
    featureSelect.addEventListener('change', () => {
        bus.updateMapping(mapping.id, { feature: featureSelect.value });
        bus.saveToLocalStorage();
    });

    const sinkSelect = document.createElement('select');
    setOptions(sinkSelect, LIVE_INPUT_SINKS, mapping.sink ?? '');
    sinkSelect.addEventListener('change', () => {
        bus.updateMapping(mapping.id, { sink: sinkSelect.value });
        bus.saveToLocalStorage();
    });

    const scaleInput = document.createElement('input');
    scaleInput.type = 'number';
    scaleInput.step = '0.1';
    scaleInput.title = 'Scale';
    scaleInput.value = String(mapping.scale);
    scaleInput.addEventListener('change', () => {
        bus.updateMapping(mapping.id, { scale: parseFloat(scaleInput.value) || 0 });
        bus.saveToLocalStorage();
    });

    const attackInput = document.createElement('input');
    attackInput.type = 'number';
    attackInput.step = '0.05';
    attackInput.min = '0.001';
    attackInput.title = 'Attack (s)';
    attackInput.value = String(mapping.attack);
    attackInput.addEventListener('change', () => {
        bus.updateMapping(mapping.id, { attack: Math.max(0.001, parseFloat(attackInput.value) || 0.05) });
        bus.saveToLocalStorage();
    });

    const releaseInput = document.createElement('input');
    releaseInput.type = 'number';
    releaseInput.step = '0.05';
    releaseInput.min = '0.001';
    releaseInput.title = 'Release (s)';
    releaseInput.value = String(mapping.release);
    releaseInput.addEventListener('change', () => {
        bus.updateMapping(mapping.id, { release: Math.max(0.001, parseFloat(releaseInput.value) || 0.4) });
        bus.saveToLocalStorage();
    });

    const enabledToggle = document.createElement('input');
    enabledToggle.type = 'checkbox';
    enabledToggle.title = 'Mapping enabled';
    enabledToggle.checked = mapping.enabled;
    enabledToggle.addEventListener('change', () => {
        bus.updateMapping(mapping.id, { enabled: enabledToggle.checked });
        bus.saveToLocalStorage();
    });

    const removeBtn = document.createElement('button');
    removeBtn.type = 'button';
    removeBtn.title = 'Remove mapping';
    removeBtn.textContent = '✕';
    removeBtn.style.cssText = 'padding:0 4px;color:#f88;';
    removeBtn.addEventListener('click', () => {
        bus.removeMapping(mapping.id);
        bus.saveToLocalStorage();
        rerender();
    });

    row.append(sourceSelect, featureSelect, sinkSelect, scaleInput, attackInput, releaseInput, enabledToggle, removeBtn);
    return row;
}

/**
 * @param {LiveInputBus} bus
 * @returns {import('./app-context.js').Disposable}
 */
export function setupLiveInputPanel(bus) {
    const listeners = new AbortController();
    const { signal } = listeners;
    const grid = document.getElementById('live-bus-grid');
    const dispose = () => {
        listeners.abort();
        grid?.replaceChildren(); // the mapping rows write to the bus too
    };
    const enabledToggle = /** @type {HTMLInputElement|null} */ (document.getElementById('live-bus-enabled'));
    const addBtn = document.getElementById('btn-live-bus-add');
    const exportBtn = document.getElementById('btn-live-bus-export');
    const importBtn = document.getElementById('btn-live-bus-import');
    const importFile = /** @type {HTMLInputElement|null} */ (document.getElementById('live-bus-import-file'));

    if (!grid) return { dispose }; // Live tab not present in this DOM

    const renderRows = () => {
        grid.replaceChildren();
        if (bus.mappings.length === 0) {
            const empty = document.createElement('div');
            empty.style.cssText = 'color:#778;font-size:10px;';
            empty.textContent = 'No mappings yet. Add one to route a live feature to a renderer param.';
            grid.appendChild(empty);
            return;
        }
        bus.mappings.forEach((mapping) => grid.appendChild(buildRow(bus, mapping, renderRows)));
    };

    window.addEventListener('live-input-features-changed', renderRows, { signal });
    for (const [id, source] of Object.entries(bus.deviceSources)) {
        const connectBtn = /** @type {HTMLButtonElement|null} */ (document.getElementById(`btn-live-${id}-connect`));
        const disconnectBtn = document.getElementById(`btn-live-${id}-disconnect`);
        const status = document.getElementById(`live-${id}-status`);
        const showStatus = (/** @type {string} */ message) => { if (status) status.textContent = message; };
        source.onStatus = showStatus;
        showStatus(source.status);
        connectBtn?.addEventListener('click', async () => {
            connectBtn.disabled = true;
            try {
                await source.connect();
                const connected = 'access' in source ? source.access : source.device;
                if (!connected) return;
                bus.registerSource(id, { hz: source.hz, features: source.features, sample: () => source.sample() });
                renderRows();
            } catch {
                // The source reports permission, availability and connection errors.
            } finally {
                connectBtn.disabled = false;
            }
        }, { signal });
        disconnectBtn?.addEventListener('click', () => source.disconnect(), { signal });
    }

    if (enabledToggle) {
        enabledToggle.checked = bus.enabled;
        enabledToggle.addEventListener('change', () => {
            bus.enabled = enabledToggle.checked;
            if (bus.enabled) bus.resetBaselines();
            bus.saveToLocalStorage();
        }, { signal });
    }

    if (addBtn) {
        addBtn.addEventListener('click', () => {
            const [first] = bus.listFeatures();
            bus.addMapping(first ? { source: first.source, feature: first.feature } : {});
            bus.saveToLocalStorage();
            renderRows();
        }, { signal });
    }

    if (exportBtn) {
        exportBtn.addEventListener('click', () => {
            const blob = new Blob([JSON.stringify(bus.toJSON(), null, 2)], { type: 'application/json' });
            const url = URL.createObjectURL(blob);
            const link = document.createElement('a');
            link.href = url;
            link.download = 'live-input-bus-mapping.json';
            document.body.appendChild(link);
            link.click();
            link.remove();
            URL.revokeObjectURL(url);
        }, { signal });
    }

    if (importBtn && importFile) {
        importBtn.addEventListener('click', () => importFile.click(), { signal });
        importFile.addEventListener('change', async () => {
            const file = importFile.files?.[0];
            if (!file) return;
            try {
                const parsed = JSON.parse(await file.text());
                bus.loadFromMappings(parsed.mappings);
                if (parsed.enabled !== undefined) bus.enabled = !!parsed.enabled;
                bus.saveToLocalStorage();
                if (enabledToggle) enabledToggle.checked = bus.enabled;
                renderRows();
            } catch (err) {
                console.warn('[LiveInputBus] Failed to import mapping profile:', err);
                showToast({ kind: 'error', reason: 'live-mapping-import', title: 'Mapping not imported', message: 'That file is not a Live Input mapping profile (expected JSON exported from this tab).' });
            } finally {
                importFile.value = '';
            }
        }, { signal });
    }

    renderRows();
    return { dispose };
}
