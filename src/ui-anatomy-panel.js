// @ts-check
// ui-anatomy-panel.js
// [Anatomy] Anatomy tab: load a surface, a parcellation or a recording, check
// which way round it is, edit the region table and play the recording
// (docs/anatomy.md). What is loaded lives in src/anatomy/loaded-anatomy.js.
import { AXIS_FRAMES } from './anatomy/axis-frames.js';
import { LoadedAnatomy } from './anatomy/loaded-anatomy.js';
import { ZONE_NAMES, exportRegionTable } from './anatomy/loaded-atlas.js';
import { PREVIEW_VIEWS, drawOrientation } from './anatomy/orientation-preview.js';
import { REGION_ROW_LIMITS } from './anatomy/region-atlas.js';
import { setDisabled, setMax, setText, setValue } from './ui/dom-write.js';
import { showToast, userFacingMessage } from './ui/toast.js';

const TASK_HZ = 15;
/** Pixels along each edge of an orientation view. */
const PREVIEW_SIZE = 128;
const SPEEDS = [0.5, 1, 2, 4, 8];

/** The numbers of a region's row, as the editor explains them. */
const ROW_CONTROLS = /** @type {const} */ ([
    { key: 'decay', label: 'Decay', help: 'How much of its activity a region keeps at each step.', digits: 3 },
    { key: 'diffusion', label: 'Diffusion', help: 'How fast activity spreads through it.', digits: 3 },
    { key: 'flowBias', label: 'Flow', help: 'Below −0.1, activity drifts from the front towards the back. Above that it has no effect.', digits: 2 },
]);

/**
 * @template {keyof HTMLElementTagNameMap} K
 * @param {K} tag
 * @param {Partial<HTMLElementTagNameMap[K]>} [properties]
 * @param {(Node|string)[]} children
 * @returns {HTMLElementTagNameMap[K]}
 */
function make(tag, properties = {}, ...children) {
    const element = Object.assign(document.createElement(tag), properties);
    element.append(...children);
    return element;
}

/** @param {number} seconds */
const clockTime = (seconds) => `${Math.floor(seconds / 60)}:${(seconds % 60).toFixed(1).padStart(4, '0')}`;

/**
 * @param {Pick<import('./app-context.js').AppContext, 'renderer'|'player'|'tensorPlayer'|'frameTasks'>} app
 * @returns {{ anatomy: LoadedAnatomy } & import('./app-context.js').Disposable}
 */
export function setupAnatomyPanel({ renderer, player, tensorPlayer, frameTasks }) {
    const listeners = new AbortController();
    const { signal } = listeners;
    /** @template {HTMLElement} T @param {string} id @returns {T} */
    const byId = (id) => /** @type {T} */ (document.getElementById(id));
    /** @param {EventTarget} target @param {string} type @param {(event: any) => void} run */
    const on = (target, type, run) => target.addEventListener(type, run, { signal });

    const pane = byId('tab-anatomy');
    const source = /** @type {HTMLSelectElement} */ (byId('anatomy-source'));
    const chooser = /** @type {HTMLInputElement} */ (byId('anatomy-file'));
    const status = byId('anatomy-status');
    const progressRow = byId('anatomy-progress');
    const progress = /** @type {HTMLProgressElement} */ (progressRow.querySelector('progress'));
    const parts = byId('anatomy-parts');
    const orientation = byId('anatomy-orientation');
    const axesRow = byId('anatomy-axes-row');
    const axes = /** @type {HTMLSelectElement} */ (byId('anatomy-axes'));

    const anatomy = new LoadedAnatomy({ renderer, player, tensorPlayer }, {
        onChange: () => showLoaded(),
        onPlaybackError: (error) => fail('The recording stopped', error),
    });

    /** @param {string} title @param {unknown} error */
    const fail = (title, error) => {
        if (/** @type {any} */ (error)?.name === 'AbortError') {
            setText(status, 'Cancelled.');
            return;
        }
        console.warn('[Anatomy]', error);
        const message = userFacingMessage(error, 'The file could not be read. It may be damaged, or not what its name says.');
        setText(status, message);
        showToast({ kind: 'error', reason: 'anatomy', title, message });
    };

    /** @param {(onProgress: (share: number) => void) => Promise<string|void>} work */
    const run = async (work) => {
        progress.removeAttribute('value');
        setText(status, 'Reading…');
        try {
            const outcome = await work((share) => { progress.value = share; });
            setText(status, outcome || 'Loaded.');
        } catch (error) {
            // An import that a newer one replaced has nothing to say.
            if (!anatomy.running) fail('Not loaded', error);
        }
    };
    /** @param {Iterable<File>} files */
    const open = (files) => {
        const list = [...files];
        if (list.length) run((onProgress) => anatomy.open(list, { onProgress }));
    };

    // ─── Source ──────────────────────────────────────────────────────────
    on(source, 'change', () => {
        const wanted = source.value;
        showSource(); // until it is loaded
        if (wanted === 'procedural') {
            anatomy.clear();
            setText(status, '');
        } else if (wanted === 'sample') run((onProgress) => anatomy.openSample(onProgress));
        else chooser.click();
    });
    on(chooser, 'change', () => {
        open(chooser.files ?? []);
        chooser.value = ''; // the same file can be chosen again
    });
    on(/** @type {HTMLButtonElement} */ (progressRow.querySelector('button')), 'click', () => anatomy.cancel());
    // Anywhere on the tab: a file that misses the box would otherwise replace the page.
    on(pane, 'dragover', (/** @type {DragEvent} */ event) => {
        if (!event.dataTransfer?.types.includes('Files')) return;
        event.preventDefault();
        pane.classList.add('anatomy-over');
    });
    on(pane, 'dragleave', (/** @type {DragEvent} */ event) => {
        if (!pane.contains(/** @type {Node|null} */ (event.relatedTarget))) pane.classList.remove('anatomy-over');
    });
    on(pane, 'drop', (/** @type {DragEvent} */ event) => {
        pane.classList.remove('anatomy-over');
        if (!event.dataTransfer?.files.length) return;
        event.preventDefault();
        open(event.dataTransfer.files);
    });

    const showSource = () => {
        source.value = anatomy.isSample ? 'sample' : anatomy.surface || anatomy.regions || anatomy.recording ? 'files' : 'procedural';
    };

    // ─── What is loaded ──────────────────────────────────────────────────
    /** @param {string} title @param {import('./anatomy/loaded-anatomy.js').Part} part @param {import('./anatomy/loaded-anatomy.js').ImportReport} report */
    const partCard = (title, part, { file, summary, notes, warnings }) => {
        const remove = make('button', { type: 'button', textContent: 'Remove', ariaLabel: `Remove the ${title.toLowerCase()}` });
        remove.addEventListener('click', () => anatomy.clear(part));
        return make('div', { className: 'anatomy-part' },
            make('div', { className: 'anatomy-part-head' }, make('span', {}, make('strong', { textContent: title }), ` ${file}: ${summary}`), remove),
            make('ul', {}, ...warnings.map((text) => make('li', { className: 'anatomy-warning', textContent: text })), ...notes.map((text) => make('li', { textContent: text }))));
    };

    const showLoaded = () => {
        const { surface, regions, recording } = anatomy;
        progressRow.hidden = !anatomy.running;
        showSource();
        parts.replaceChildren();
        if (surface) parts.append(partCard('Surface', 'surface', surface.report));
        if (regions && !regions.withSurface) parts.append(partCard('Regions', 'regions', regions.report));
        if (recording) parts.append(partCard('Recording', 'recording', recording.report));
        axesRow.hidden = !surface;
        if (surface) axes.value = surface.frame;
        showOrientation();
        showRegions();
        showRecording();
    };

    // ─── Orientation ─────────────────────────────────────────────────────
    const views = PREVIEW_VIEWS.map((view) => {
        const canvas = make('canvas', { width: PREVIEW_SIZE, height: PREVIEW_SIZE });
        canvas.setAttribute('role', 'img');
        canvas.setAttribute('aria-label', `${view.caption}: ${view.sides[0]} is at the left edge, ${view.sides[1]} at the right`);
        return { view, canvas };
    });
    byId('anatomy-views').replaceChildren(...views.map(({ view, canvas }) => make('figure', { className: 'anatomy-view' },
        canvas, make('div', { className: 'anatomy-sides' }, ...view.sides.map((side) => make('span', { textContent: side }))), make('figcaption', { textContent: view.caption }))));
    axes.replaceChildren(...Object.entries(AXIS_FRAMES).map(([value, { label }]) => new Option(label, value)));
    on(axes, 'change', () => run((onProgress) => anatomy.reorient(axes.value, onProgress)));

    const showOrientation = () => {
        const { surface, regions, recording } = anatomy;
        orientation.hidden = !surface && !regions && !recording;
        if (orientation.hidden) return;
        const loaded = { cortex: surface && renderer.getCortexMesh(), atlas: regions && renderer.getRegionAtlas(), activity: recording?.preview };
        for (const { view, canvas } of views) {
            canvas.getContext('2d')?.putImageData(new ImageData(drawOrientation(view, PREVIEW_SIZE, loaded), PREVIEW_SIZE), 0, 0);
        }
    };

    // ─── Region table ────────────────────────────────────────────────────
    const editor = byId('anatomy-regions');
    const region = make('select');
    const zone = make('select', {}, ...ZONE_NAMES.map((name, value) => new Option(name, String(value))));
    const sliders = ROW_CONTROLS.map(({ key, label, help, digits }) => {
        const [min, max] = REGION_ROW_LIMITS[key];
        const input = make('input', { type: 'range', min: String(min), max: String(max), step: String(10 ** -digits), title: help });
        const value = make('span');
        on(input, 'input', () => edit({ [key]: Number(input.value) }));
        return { key, digits, input, value, row: make('label', {}, `${label}: `, value, input) };
    });
    const resetOne = make('button', { type: 'button', textContent: 'Reset region' });
    const resetAll = make('button', { type: 'button', textContent: 'Reset all' });
    const exportButton = make('button', { type: 'button', textContent: 'Export JSON' });
    const importButton = make('button', { type: 'button', textContent: 'Import JSON…' });
    editor.replaceChildren(
        make('label', {}, 'Region ', region), make('label', {}, 'Lobe ', zone), ...sliders.map(({ row }) => row),
        make('div', { className: 'control-group session-button-row' }, resetOne, resetAll),
        make('div', { className: 'control-group session-button-row' }, exportButton, importButton),
        make('div', { className: 'session-privacy' }, 'The lobe decides which stimuli and styles a region answers to. The Heatmap style gives every region the same decay and spread. ', ROW_CONTROLS[2].help));

    /** Applied once a frame: a drag sends many. @type {Record<string, number>|null} */
    let pendingEdit = null;
    /** @param {Record<string, number>} values */
    const edit = (values) => {
        pendingEdit = { ...pendingEdit, ...values };
        for (const { key, digits, input, value } of sliders) if (key in values) setText(value, Number(input.value).toFixed(digits));
    };
    const applyEdit = () => {
        if (!pendingEdit) return;
        anatomy.editRegion(Number(region.value), pendingEdit);
        pendingEdit = null;
        showRow();
    };
    const showRow = () => {
        const row = renderer.getRegionAtlas().regions[Number(region.value)];
        if (!row) return;
        setValue(zone, row.zone);
        for (const { key, digits, input, value } of sliders) {
            setValue(input, row[key]);
            setText(value, row[key].toFixed(digits));
        }
        setDisabled(resetAll, !anatomy.edited);
    };
    let shownNames = '';
    const showRegions = () => {
        pendingEdit = null;
        const names = renderer.getRegionAtlas().regions.map(({ name }) => name);
        if (names.join('\n') !== shownNames) {
            shownNames = names.join('\n');
            region.replaceChildren(...names.map((name, label) => new Option(`${label} ${name}`, String(label))));
            region.value = names.length > 1 ? '1' : '0';
        }
        showRow();
    };
    on(zone, 'change', () => edit({ zone: Number(zone.value) }));
    on(region, 'change', () => {
        showRow();
        renderer.setRegionHighlight({ label: Number(region.value) });
    });
    on(resetOne, 'click', () => {
        pendingEdit = null;
        anatomy.editRegion(Number(region.value));
        showRow();
    });
    on(resetAll, 'click', () => {
        pendingEdit = null;
        anatomy.resetRegions();
        showRow();
    });
    // The region being edited is lit in the 3D view.
    on(editor, 'focusin', () => renderer.setRegionHighlight({ label: Number(region.value) }));
    on(editor, 'focusout', (/** @type {FocusEvent} */ event) => {
        if (!editor.contains(/** @type {Node|null} */ (event.relatedTarget))) renderer.setRegionHighlight(null);
    });
    on(exportButton, 'click', () => {
        applyEdit();
        const atlas = renderer.getRegionAtlas();
        const url = URL.createObjectURL(new Blob([exportRegionTable(atlas)], { type: 'application/json' }));
        make('a', { href: url, download: `${atlas.id.replace(/[^\w.-]+/g, '_')}-regions.json` }).click();
        URL.revokeObjectURL(url);
    });
    on(importButton, 'click', () => chooser.click());

    // ─── Recording ───────────────────────────────────────────────────────
    const playButton = make('button', { type: 'button', textContent: 'Play' });
    const stopButton = make('button', { type: 'button', textContent: 'Stop' });
    const scrubber = make('input', { type: 'range', min: '0', max: '0', step: '0.01', value: '0', ariaLabel: 'Position in the recording' });
    const time = make('div', { className: 'session-status', textContent: 'Load a 4D .nii to play it as activity.' });
    const speed = make('select', {}, ...SPEEDS.map((value) => new Option(`${value}×`, String(value))));
    const normalisation = make('select', {}, new Option('Signal level', 'level'), new Option('Change from the average', 'change'));
    speed.value = '1';
    byId('anatomy-recording').replaceChildren(
        make('div', { className: 'control-group session-button-row' }, playButton, stopButton), scrubber, time,
        make('label', {}, 'Speed ', speed), make('label', {}, 'Show ', normalisation),
        make('div', { className: 'session-privacy' }, 'While a routine plays, the recording keeps to its clock. It takes the place of the simulated human field until you stop it.'));
    on(playButton, 'click', () => (tensorPlayer.isPlaying ? tensorPlayer.pause() : tensorPlayer.play()));
    on(stopButton, 'click', () => tensorPlayer.stop());
    on(speed, 'change', () => tensorPlayer.setSpeed(Number(speed.value)));
    on(scrubber, 'input', () => {
        const { recording } = anatomy;
        if (!recording) return;
        // Scrubbing a stopped recording shows it, paused where the scrubber is.
        if (!recording.playback.isShown) {
            tensorPlayer.play();
            tensorPlayer.pause();
        }
        recording.playback.seek(Number(scrubber.value));
    });
    on(normalisation, 'change', () => {
        const { recording } = anatomy;
        recording?.playback.source.setNormalisation(/** @type {import('./anatomy/recording.js').Normalisation} */ (normalisation.value));
        recording?.playback.show();
    });
    const showRecording = () => {
        const playback = anatomy.recording?.playback;
        for (const control of [playButton, stopButton, scrubber, normalisation, speed]) setDisabled(/** @type {any} */ (control), !playback);
        if (playback) normalisation.value = playback.source.normalisation;
        else setText(time, 'Load a 4D .nii to play it as activity.');
        showTime();
    };
    const showTime = () => {
        const playback = anatomy.recording?.playback;
        setText(playButton, playback && tensorPlayer.isPlaying ? 'Pause' : 'Play');
        if (!playback) return;
        const { duration } = playback.source;
        setMax(scrubber, duration);
        setValue(scrubber, playback.time);
        setText(time, `${clockTime(playback.time)} / ${clockTime(duration)}${playback.waiting ? ' · loading frames' : playback.isFollowing && tensorPlayer.isPlaying ? ' · on the routine’s clock' : ''}`);
    };

    let hadRecording = false;
    const task = frameTasks.add('anatomy', () => {
        applyEdit();
        // The BCI panel may have given the player something else.
        const hasRecording = Boolean(anatomy.recording);
        if (hadRecording && !hasRecording) showLoaded();
        hadRecording = hasRecording;
        if (hasRecording && pane.classList.contains('active')) showTime();
    }, { hz: TASK_HZ });

    showLoaded();
    return {
        anatomy,
        dispose() {
            task.dispose();
            listeners.abort();
            anatomy.cancel();
        },
    };
}
