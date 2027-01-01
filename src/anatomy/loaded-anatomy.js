// @ts-check
// src/anatomy/loaded-anatomy.js
// [Anatomy] What is loaded instead of the procedural brain, and how it got there:
// a surface, a region table and a recording, each replaced or taken off on its
// own. The Anatomy panel (src/ui-anatomy-panel.js) is its view.
//
// An import that fails, or is cancelled, changes nothing.

import { assetUrl } from '../asset-url.js';
import { createCortexMesh } from './cortex-mesh.js';
import { importAnatomyFile } from './import-client.js';
import { atlasFromVolumes, importRegionTable, isRegionTable, withRegions } from './loaded-atlas.js';
import { RecordingPlayback } from './recording-playback.js';

const SAMPLE = 'anatomy/mni152-cortex.glb';
const TABLE_FILE = /\.(tsv|csv|txt|lut|json)$/i;
const MAX_REGION_TABLE_BYTES = 1024 ** 2;

/**
 * @typedef {import('./parcellation.js').ImportReport} ImportReport
 * @typedef {Readonly<import('./region-atlas.js').RegionAtlas>} RegionAtlas
 * @typedef {'surface'|'regions'|'recording'} Part
 * @typedef {{ atlas: RegionAtlas|null, apply: () => void, discard: () => void }} Imported
 */

export class LoadedAnatomy {
    /**
     * @param {Pick<import('../app-context.js').AppContext, 'renderer'|'player'|'tensorPlayer'>} app
     * @param {{ importFile?: typeof importAnatomyFile, onChange?: () => void, onPlaybackError?: (error: unknown) => void }} [options]
     */
    constructor({ renderer, player, tensorPlayer }, { importFile = importAnatomyFile, onChange = () => { }, onPlaybackError = () => { } } = {}) {
        this.renderer = renderer;
        this.player = player;
        this.tensorPlayer = tensorPlayer;
        this.importFile = importFile;
        this.onChange = onChange;
        this.onPlaybackError = onPlaybackError;
        /** Files come from the person, or it is the brain this app ships. */
        this.isSample = false;
        /** @type {{ report: ImportReport, file: File, frame: string }|null} */
        this.surface = null;
        /** `withSurface`: it came in the surface's file, and goes with it. @type {{ report: ImportReport, file: File, withSurface: boolean }|null} */
        this.regions = null;
        /** @type {{ report: ImportReport, preview: { dim: number, values: Uint8Array }, playback: RecordingPlayback }|null} */
        this.loadedRecording = null;
        /** The atlas as imported, which the editor's changes start from. @type {RegionAtlas} */
        this.baseAtlas = renderer.getRegionAtlas();
        /** @type {AbortController|null} */
        this.running = null;
    }

    /** The recording, unless the BCI panel has since given the player something else. */
    get recording() {
        const { loadedRecording } = this;
        return loadedRecording && this.tensorPlayer.recording === loadedRecording.playback ? loadedRecording : null;
    }

    /** Whether the table differs from the imported one. */
    get edited() {
        return this.renderer.getRegionAtlas().regions.some((row, label) => {
            const base = this.baseAtlas.regions[label];
            return row.zone !== base.zone || row.decay !== base.decay || row.diffusion !== base.diffusion || row.flowBias !== base.flowBias;
        });
    }

    cancel() {
        this.running?.abort(new DOMException('Import cancelled', 'AbortError'));
    }

    /** The cortex this app ships. @param {(share: number) => void} [onProgress] */
    async openSample(onProgress = () => { }) {
        await this.exclusively(async (signal) => {
            let blob;
            try {
                const response = await fetch(assetUrl(SAMPLE), { signal });
                if (!response.ok) throw new Error(`HTTP ${response.status}`);
                blob = await response.blob();
            } catch (error) {
                signal.throwIfAborted();
                console.warn('[Anatomy] sample brain:', error);
                throw new Error('The sample brain could not be downloaded. Check the connection, then try again.');
            }
            const loaded = await this.importOne(new File([blob], 'mni152-cortex.glb'), null, {}, onProgress, signal);
            loaded.apply();
            this.isSample = true;
        });
    }

    /**
     * Files a person chose together: volumes and surfaces, and tables that go with
     * them or with what is loaded. All of them are taken, or none.
     * @param {readonly File[]} files
     * @param {{ onProgress?: (share: number) => void }} [options]
     * @returns {Promise<string>} What happened that no report says.
     */
    async open(files, { onProgress = () => { } } = {}) {
        let outcome = '';
        await this.exclusively(async (signal) => {
            const data = files.filter((file) => !TABLE_FILE.test(file.name));
            /** @type {File|null} */
            let names = null;
            /** @type {string|null} */
            let edits = null;
            for (const file of files.filter((candidate) => TABLE_FILE.test(candidate.name))) {
                if (/\.json$/i.test(file.name) && isRegionTable(await file.slice(0, 200).text())) {
                    if (file.size > MAX_REGION_TABLE_BYTES) throw new Error(`"${file.name}" is too large to be a region table.`);
                    edits = await file.text();
                } else if (names) throw new Error('Choose one table of region names at a time.');
                else names = file;
            }
            if (names && !data.length) {
                if (!this.regions || this.regions.withSurface) throw new Error(`"${names.name}" names the regions of a parcellation. Choose both files together.`);
                data.push(this.regions.file);
            }
            /** @type {Imported[]} */
            const imported = [];
            try {
                for (const [index, file] of data.entries()) {
                    imported.push(await this.importOne(file, names, {}, (share) => onProgress((index + share) / data.length), signal));
                }
                // Refused now, or not at all.
                if (edits !== null) importRegionTable(imported.map(({ atlas }) => atlas).filter((atlas) => atlas !== null).at(-1) ?? this.renderer.getRegionAtlas(), edits);
            } catch (error) {
                for (const { discard } of imported) discard();
                throw error;
            }
            for (const { apply } of imported) apply();
            if (imported.length) this.isSample = false;
            if (edits !== null) {
                const { atlas, applied, skipped } = importRegionTable(this.renderer.getRegionAtlas(), edits);
                this.renderer.setRegionAtlas(atlas);
                outcome = `${applied} ${applied === 1 ? 'region' : 'regions'} set from the table.${skipped ? ` ${skipped} are not in this atlas.` : ''}`;
            }
        });
        return outcome;
    }

    /**
     * The surface once more, with its axes read another way. The regions stay the
     * ones in use, edits included; those from the surface's own file turn with it.
     * @param {string} frame An AXIS_FRAMES key.
     * @param {(share: number) => void} [onProgress]
     */
    async reorient(frame, onProgress = () => { }) {
        const { surface } = this;
        if (!surface) return;
        await this.exclusively(async (signal) => {
            const { apply } = await this.importOne(surface.file, null, { frame }, onProgress, signal);
            const { regions, baseAtlas } = this;
            const atlas = this.renderer.getRegionAtlas();
            apply();
            if (regions?.withSurface) this.renderer.setRegionAtlas(withRegions(this.baseAtlas, atlas.regions));
            else if (regions) {
                this.setBase(baseAtlas, regions);
                this.renderer.setRegionAtlas(atlas);
            }
        });
    }

    /**
     * One import at a time: a new one ends the one before.
     * @param {(signal: AbortSignal) => Promise<void>} work
     */
    async exclusively(work) {
        this.cancel();
        const running = new AbortController();
        this.running = running;
        this.onChange();
        try {
            await work(running.signal);
        } finally {
            if (this.running === running) this.running = null;
            this.onChange();
        }
    }

    /**
     * Read one file. Nothing changes until apply().
     * @param {File} file
     * @param {File|null} table
     * @param {import('./import-host.js').ImportOptions} options
     * @param {(share: number) => void} onProgress
     * @param {AbortSignal} signal
     * @returns {Promise<Imported>}
     */
    async importOne(file, table, options, onProgress, signal) {
        signal.throwIfAborted();
        const { renderer } = this;
        const { finished, cancel } = this.importFile(file, {
            table, options: { ...options, maxTriangles: renderer.capabilities.maxCortexTriangles }, onProgress,
            onPlaybackError: (error) => {
                this.tensorPlayer.stop();
                this.onPlaybackError(error);
            },
        });
        signal.addEventListener('abort', cancel, { once: true });
        const { result, source } = await finished.finally(() => signal.removeEventListener('abort', cancel));
        if (signal.aborted) {
            source?.close();
            signal.throwIfAborted();
        }
        const { report } = result;
        if (result.kind === 'cortex') {
            const mesh = createCortexMesh(result);
            const atlas = result.parcellation ? atlasFromVolumes({ id: result.id, ...result.parcellation }, renderer.voxelDim) : null;
            return {
                atlas,
                apply: () => {
                    renderer.setCortexMesh(mesh);
                    if (atlas) this.setBase(atlas, { report, file, withSurface: true });
                    else if (this.regions?.withSurface) this.setBase(null, null);
                    this.surface = { report, file, frame: result.frame };
                },
                discard: () => { },
            };
        }
        if (result.kind === 'parcellation') {
            const atlas = atlasFromVolumes(result, renderer.voxelDim);
            return { atlas, apply: () => this.setBase(atlas, { report, file, withSurface: false }), discard: () => { } };
        }
        const recording = /** @type {import('./recording-source.js').RecordingSource} */ (source);
        return {
            atlas: null,
            apply: () => {
                const playback = new RecordingPlayback(recording, renderer, this.player);
                this.tensorPlayer.loadRecording(playback);
                this.loadedRecording = { report, preview: result.preview, playback };
                this.tensorPlayer.play();
            },
            discard: () => recording.close(),
        };
    }

    /** @param {RegionAtlas|null} atlas Null for the procedural one. @param {LoadedAnatomy['regions']} regions */
    setBase(atlas, regions) {
        this.renderer.setRegionAtlas(atlas);
        this.baseAtlas = atlas ?? this.renderer.getRegionAtlas();
        this.regions = regions;
    }

    /** Back to the procedural brain, or one part of it. @param {Part} [part] */
    clear(part) {
        this.cancel();
        if (!part || part === 'surface') {
            if (this.surface) this.renderer.setCortexMesh(null);
            this.surface = null;
        }
        if (part ? part === 'regions' || (part === 'surface' && this.regions?.withSurface) : this.regions || this.edited) this.setBase(null, null);
        if (!part || part === 'recording') {
            if (this.recording) this.tensorPlayer.loadRecording(null);
            this.loadedRecording = null;
        }
        if (!this.surface && !this.regions) this.isSample = false;
        this.onChange();
    }

    /**
     * Change one row of the region table; without `values`, back to what was imported.
     * @param {number} label
     * @param {Partial<RegionAtlas['regions'][number]>} [values]
     */
    editRegion(label, values) {
        const rows = this.renderer.getRegionAtlas().regions.map((row, index) => (index === label ? { ...(values ? { ...row, ...values } : this.baseAtlas.regions[label]) } : row));
        this.renderer.setRegionAtlas(withRegions(this.baseAtlas, rows));
    }

    /** Every row back to what was imported. */
    resetRegions() {
        this.renderer.setRegionAtlas(this.regions ? this.baseAtlas : null);
    }
}
