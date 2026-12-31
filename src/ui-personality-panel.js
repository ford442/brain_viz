// @ts-check
// [Personality] Persona tab wiring (markup: src/ui/templates/tab-personality.js).
// Logic lives in src/personality/; this file is DOM only. docs/personality.md.
//
// Records can come from a stranger's file, so every name, trait and
// description is written with textContent — never innerHTML.

import { PersonalityController } from './personality/controller.js';
import { BUILTIN_PERSONALITIES } from './personality/library.js';
import { parsePersonalityJson, recordsFromAnyJson } from './personality/adapters.js';
import { encodePersonalityVolume, resolveNeuromodulatorProfile } from './personality/expand.js';
import { PERSONALITY_FORMAT, PERSONALITY_VERSION, normalizePersonality } from './personality/schema.js';


/** @typedef {Readonly<import('./personality/schema.js').PersonalityRecord>} PersonalityRecord */

const STORAGE_KEY = 'nw.personality.imported';

const SOURCE_LABELS = /** @type {Record<string, string>} */ ({
    weeks_on_fire: 'Weeks on Fire',
    the_jokesters: 'The Jokesters',
    neuro_weaver: 'Neuro-Weaver',
});

/** @returns {PersonalityRecord[]} */
function loadStored() {
    try {
        const raw = localStorage.getItem(STORAGE_KEY);
        if (!raw) return [];
        const { records } = parsePersonalityJson(raw);
        return records;
    } catch {
        return [];
    }
}

/** @param {PersonalityRecord[]} records */
function saveStored(records) {
    try {
        localStorage.setItem(STORAGE_KEY, JSON.stringify(records));
        return true;
    } catch (err) {
        console.warn('[Personality] Could not store imported records', err);
        return false;
    }
}

/**
 * @param {string} filename
 * @param {unknown} data
 */
function downloadJson(filename, data) {
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/**
 * The Persona tab plus its embedding hook for the_jokesters / weeks_on_fire:
 * visualizerAPI.loadPersonality(json, 'human'|'partner').
 * @param {any} renderer
 * @param {any} synaptixEngine
 */
export function setupPersonality(renderer, synaptixEngine) {
    const controller = setupPersonalityPanel(renderer, synaptixEngine);
    const api = /** @type {any} */ (window).visualizerAPI;
    if (api) {
        api.personality = controller;
        api.loadPersonality = (/** @type {unknown} */ json, side = 'human') => {
            const { records, errors } = recordsFromAnyJson(typeof json === 'string' ? JSON.parse(json) : json);
            if (!records.length) throw new Error(errors[0] ?? '[Personality] no record');
            return side === 'partner' ? controller.loadPartner(records[0]) : Boolean(controller.loadHuman(records[0]));
        };
    }
    return controller;
}

/**
 * @param {import('./personality/controller.js').PersonalityRenderer} renderer
 * @param {import('./personality/controller.js').PersonalitySynaptiX|null} synaptixEngine
 * @returns {PersonalityController & { dispose: () => void }}
 */
function setupPersonalityPanel(renderer, synaptixEngine) {
    const listeners = new AbortController();
    const { signal } = listeners;
    const controller = Object.assign(new PersonalityController(renderer, synaptixEngine), {
        dispose: () => listeners.abort(),
    });

    const byId = (/** @type {string} */ id) => document.getElementById(id);
    const humanSelect = /** @type {HTMLSelectElement|null} */ (byId('personality-human-select'));
    const partnerSelect = /** @type {HTMLSelectElement|null} */ (byId('personality-partner-select'));
    const details = byId('personality-details');
    const status = byId('personality-status');
    const sustain = /** @type {HTMLInputElement|null} */ (byId('personality-sustain'));
    const importFile = /** @type {HTMLInputElement|null} */ (byId('personality-import-file'));
    const captureName = /** @type {HTMLInputElement|null} */ (byId('personality-capture-name'));
    if (!humanSelect || !partnerSelect || !details || !status) return controller;

    /** @type {PersonalityRecord[]} */
    let stored = loadStored();

    /** @returns {PersonalityRecord[]} built-ins, then this browser's records (a stored id shadows nothing: ids are unique per list) */
    const allRecords = () => {
        const builtinIds = new Set(BUILTIN_PERSONALITIES.map((r) => r.id));
        return [...BUILTIN_PERSONALITIES, ...stored.filter((r) => !builtinIds.has(r.id))];
    };
    const find = (/** @type {string} */ id) => allRecords().find((r) => r.id === id) ?? null;

    /** @param {string} msg @param {boolean} [error] */
    const say = (msg, error = false) => {
        status.textContent = msg;
        status.style.color = error ? '#ff6677' : '#00ffaa';
    };

    /** @param {HTMLSelectElement} select @param {string} [preferred] */
    const fill = (select, preferred) => {
        const keep = preferred ?? select.value;
        select.replaceChildren();
        /** @type {Map<string, HTMLOptGroupElement>} */
        const groups = new Map();
        for (const record of allRecords()) {
            const isLocal = stored.some((r) => r.id === record.id) && !BUILTIN_PERSONALITIES.some((r) => r.id === record.id);
            const groupLabel = isLocal ? 'This browser' : (SOURCE_LABELS[record.source.project] ?? record.source.project);
            let group = groups.get(groupLabel);
            if (!group) {
                group = document.createElement('optgroup');
                group.label = groupLabel;
                groups.set(groupLabel, group);
                select.appendChild(group);
            }
            const opt = document.createElement('option');
            opt.value = record.id;
            opt.textContent = record.name;
            group.appendChild(opt);
        }
        if (keep && find(keep)) select.value = keep;
    };

    /** @param {PersonalityRecord|null} record */
    const showDetails = (record) => {
        details.replaceChildren();
        if (!record) return;
        const title = document.createElement('div');
        title.style.fontWeight = 'bold';
        title.style.color = record.display.color;
        title.textContent = record.name;
        details.appendChild(title);

        const kind = record.source.kind.replace('_', ' ');
        const src = document.createElement('div');
        src.style.color = '#778899';
        src.textContent = `${SOURCE_LABELS[record.source.project] ?? record.source.project} · ${kind}${record.volume ? ` · stored ${record.volume.dim}³ volume` : ''}`;
        details.appendChild(src);

        if (record.description) {
            const desc = document.createElement('div');
            desc.style.margin = '3px 0';
            desc.textContent = record.description;
            details.appendChild(desc);
        }
        if (record.traits.length) {
            const traits = document.createElement('div');
            traits.style.color = '#ccddee';
            traits.textContent = record.traits.map((t) => `• ${t}`).join('  ');
            details.appendChild(traits);
        }
        const p = resolveNeuromodulatorProfile(record);
        const mod = document.createElement('div');
        mod.style.color = '#778899';
        mod.style.marginTop = '3px';
        mod.textContent = `decay ${p.decayRate} · diffusion ${p.diffusionRate} · rhythm ${record.seed.rhythm.hz} Hz · sustain ${record.seed.sustain}`;
        details.appendChild(mod);
    };

    const switchToSynaptiX = () => {
        if ((renderer.params.style ?? 0) >= 4) return;
        const mainStyle = /** @type {HTMLSelectElement|null} */ (byId('style-mode'));
        if (mainStyle) {
            mainStyle.value = '4';
            mainStyle.dispatchEvent(new Event('change'));
        } else {
            renderer.setParams({ style: 4.0 });
        }
    };

    const loadHuman = () => {
        const record = find(humanSelect.value);
        if (!record) return;
        try {
            controller.loadHuman(record);
            say(`Human side: ${record.name}`);
        } catch (err) {
            say(/** @type {Error} */ (err).message, true);
        }
    };

    const loadPartner = () => {
        const record = find(partnerSelect.value);
        if (!record) return false;
        try {
            if (!controller.loadPartner(record)) {
                say('SynaptiX is not available on this renderer', true);
                return false;
            }
            say(`Partner side: ${record.name}`);
            return true;
        } catch (err) {
            say(/** @type {Error} */ (err).message, true);
            return false;
        }
    };

    fill(humanSelect, 'jk.user.sample');
    fill(partnerSelect, 'wof.lillith');
    showDetails(find(humanSelect.value));

    humanSelect.addEventListener('change', () => showDetails(find(humanSelect.value)), { signal });
    partnerSelect.addEventListener('change', () => showDetails(find(partnerSelect.value)), { signal });
    byId('btn-personality-load-human')?.addEventListener('click', loadHuman, { signal });
    byId('btn-personality-load-partner')?.addEventListener('click', () => {
        if (loadPartner()) switchToSynaptiX();
    }, { signal });
    byId('btn-personality-compare')?.addEventListener('click', () => {
        loadHuman();
        if (loadPartner()) {
            switchToSynaptiX();
            const h = find(humanSelect.value), p = find(partnerSelect.value);
            say(`Comparing ${h?.name ?? '—'} ⇄ ${p?.name ?? '—'}`);
        }
    }, { signal });
    byId('btn-personality-clear')?.addEventListener('click', () => {
        controller.clearHuman();
        controller.clearPartner();
        say('Cleared — the field keeps evolving on its own');
    }, { signal });
    sustain?.addEventListener('change', () => {
        controller.sustainEnabled = sustain.checked;
    }, { signal });

    byId('btn-personality-import')?.addEventListener('click', () => importFile?.click(), { signal });
    importFile?.addEventListener('change', async () => {
        const file = importFile.files?.[0];
        importFile.value = '';
        if (!file) return;
        const { records, errors } = parsePersonalityJson(await file.text());
        if (records.length) {
            const ids = new Set(records.map((r) => r.id));
            stored = [...stored.filter((r) => !ids.has(r.id)), ...records];
            saveStored(stored);
            fill(humanSelect, records[0].id);
            fill(partnerSelect);
            showDetails(records[0]);
        }
        if (errors.length) console.warn('[Personality] Import problems:', errors);
        say(`Imported ${records.length} record${records.length === 1 ? '' : 's'}${errors.length ? `, skipped ${errors.length} (see console)` : ''}`, records.length === 0);
    }, { signal });

    byId('btn-personality-export')?.addEventListener('click', () => {
        const record = find(humanSelect.value);
        if (record) downloadJson(`${record.id}.nwpersona.json`, record);
    }, { signal });

    byId('btn-personality-capture')?.addEventListener('click', async () => {
        const name = (captureName?.value ?? '').trim() || `Capture ${new Date().toLocaleString()}`;
        try {
            const field = await renderer.getVoxelDataSnapshot();
            const p = renderer.params;
            const record = normalizePersonality({
                format: PERSONALITY_FORMAT,
                version: PERSONALITY_VERSION,
                id: `capture.${Date.now().toString(36)}`,
                name: name.slice(0, 80),
                description: 'Captured from a live Neuro-Weaver field.',
                source: { project: 'neuro_weaver', kind: 'captured', capturedAt: new Date().toISOString() },
                profile: {
                    diffusionRate: Math.min(0.5, Math.max(0, p.diffusionRate ?? 0.1)),
                    decayRate: Math.min(1, Math.max(0.8, p.decayRate ?? 0.96)),
                    pulseSaturation: Math.min(3, Math.max(0, p.pulseSaturation ?? 1)),
                    trailLength: Math.min(5, Math.max(0, p.trailLength ?? 1)),
                    retentionBias: {
                        frontal: Math.min(2, Math.max(-1, p.retentionBiasX ?? 0.5)),
                        occipital: Math.min(2, Math.max(-1, p.retentionBiasY ?? 0)),
                        temporal: Math.min(2, Math.max(-1, p.retentionBiasZ ?? 0.2)),
                        parietal: Math.min(2, Math.max(-1, p.retentionBiasW ?? 0.2)),
                    },
                },
                seed: { sustain: 0 },
                volume: encodePersonalityVolume(field, renderer.voxelDim),
            });
            stored = [...stored, record];
            const kept = saveStored(stored);
            fill(humanSelect, record.id);
            fill(partnerSelect);
            showDetails(record);
            downloadJson(`${record.id}.nwpersona.json`, record);
            say(kept ? `Captured "${record.name}"` : `Captured "${record.name}" (downloaded; browser storage is full)`);
        } catch (err) {
            say(/** @type {Error} */ (err).message, true);
        }
    }, { signal });

    byId('btn-personality-forget')?.addEventListener('click', () => {
        stored = [];
        try { localStorage.removeItem(STORAGE_KEY); } catch { /* storage unavailable */ }
        fill(humanSelect);
        fill(partnerSelect);
        showDetails(find(humanSelect.value));
        say('Forgot imported and captured records');
    }, { signal });

    return controller;
}
