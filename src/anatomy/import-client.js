// @ts-check
// src/anatomy/import-client.js
// [Anatomy] The page's side of an import. Every import gets a worker of its own:
// cancelling one is ending its worker, and the memory a big file took goes with
// it. Only a recording's worker stays, to read the frames it plays.

import { RecordingSource } from './recording-source.js';

/**
 * @typedef {import('./import-host.js').ImportResult} ImportResult
 * @typedef {Object} AnatomyImport
 * @property {Promise<{ result: ImportResult, source: RecordingSource|null }>} finished `source` plays a recording.
 *   Rejects with an Error whose text is for the person; with an AbortError after cancel().
 * @property {() => void} cancel
 */

const createWorker = () => new Worker(new URL('./import-worker.js', import.meta.url), { type: 'module' });

/** An Error whose text is written for the person, or one that callers replace with a general message. @param {{ message: string, expected: boolean }} failure */
const errorOf = ({ message, expected }) => Object.assign(new Error(message), expected ? {} : { name: 'ImportError' });

/**
 * @param {File} file
 * @param {{
 *   table?: File|null, options?: import('./import-host.js').ImportOptions, onProgress?: (share: number) => void,
 *   onPlaybackError?: (error: unknown) => void, spawn?: () => Worker,
 * }} [settings] `spawn` is for tests.
 * @returns {AnatomyImport}
 */
export function importAnatomyFile(file, { table = null, options = {}, onProgress = () => { }, onPlaybackError = () => { }, spawn = createWorker } = {}) {
    const worker = spawn();
    /** @type {Map<number, { resolve: (field: Float32Array) => void, reject: (error: unknown) => void }>} */
    const frames = new Map();
    let nextId = 1;
    /** @type {(error: unknown) => void} */
    let abandon = () => { };

    /** @param {number} frame @param {number} dim @param {string} normalisation @param {AbortSignal} signal @returns {Promise<Float32Array>} */
    const requestFrame = (frame, dim, normalisation, signal) => new Promise((resolve, reject) => {
        const id = nextId++;
        frames.set(id, { resolve, reject });
        worker.postMessage({ type: 'frame', id, frame, dim, normalisation });
        signal.addEventListener('abort', () => {
            if (!frames.delete(id)) return;
            worker.postMessage({ type: 'cancel', id });
            reject(signal.reason);
        }, { once: true });
    });

    /** @type {AnatomyImport['finished']} */
    const finished = new Promise((resolve, reject) => {
        abandon = reject;
        worker.onmessage = ({ data }) => {
            if (data.type === 'progress') onProgress(data.share);
            else if (data.type === 'frame') {
                frames.get(data.id)?.resolve(data.field);
                frames.delete(data.id);
            } else if (data.type === 'failed' && data.id !== undefined) {
                frames.get(data.id)?.reject(errorOf(data));
                frames.delete(data.id);
            } else if (data.type === 'failed') {
                worker.terminate();
                reject(errorOf(data));
            } else if (data.type === 'done') {
                /** @type {ImportResult} */
                const result = data.result;
                if (result.kind !== 'recording') {
                    worker.terminate();
                    resolve({ result, source: null });
                    return;
                }
                const source = new RecordingSource(result, requestFrame, onPlaybackError);
                const close = source.close.bind(source);
                source.close = () => {
                    close();
                    worker.terminate();
                };
                resolve({ result, source });
            }
        };
        // The worker's script did not load, or the browser ended it.
        worker.onerror = (event) => {
            event.preventDefault?.();
            worker.terminate();
            const error = new Error('The importer stopped unexpectedly. The file may be too large for this device, or the connection dropped while the importer was loading.');
            for (const { reject: fail } of frames.values()) fail(error);
            frames.clear();
            reject(error);
        };
        worker.postMessage({ type: 'import', file, table, options });
    });
    return {
        finished,
        cancel: () => {
            worker.terminate();
            abandon(new DOMException('Import cancelled', 'AbortError'));
        },
    };
}
