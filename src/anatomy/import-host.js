// @ts-check
// src/anatomy/import-host.js
// [Anatomy] The import worker's logic, without the worker: messages in, messages
// out, so tests/test_anatomy_worker.js can drive it under Node.
//
// One host handles one import. It works out what the file is, runs the parser
// for it, and answers once. A recording stays open afterwards and answers a
// `frame` message per time point.
//
//   in:  { type: 'import', file, table, options }
//        { type: 'frame', id, frame, dim, normalisation }   { type: 'cancel', id }
//   out: { type: 'progress', share }                        { type: 'done', result }
//        { type: 'frame', id, field }                       { type: 'failed', id?, message, expected }

/**
 * @typedef {{ frame?: string, maxTriangles?: number }} ImportOptions
 * @typedef {(import('./parcellation.js').ImportedParcellation & { kind: 'parcellation' })
 *   | (import('./cortex-glb.js').ImportedCortex & { kind: 'cortex' })
 *   | (import('./recording.js').RecordingInfo & { kind: 'recording' })} ImportResult
 */

/**
 * What a file is, from its first bytes; its name only decides the message for a
 * file we cannot read.
 * @param {Blob & { name: string }} file
 * @returns {Promise<'cortex'|'nifti'>}
 */
async function sniffAnatomyFile(file) {
    if (file.size === 0) throw new Error(`"${file.name}" is empty.`);
    const head = new Uint8Array(await file.slice(0, 4).arrayBuffer());
    const text = String.fromCharCode(...head);
    if (text === 'glTF') return 'cortex';
    if (head[0] === 0x1f && head[1] === 0x8b) return 'nifti';
    if (/\.glb$/i.test(file.name)) return 'cortex';
    if (/\.nii$/i.test(file.name)) return 'nifti';
    if (/\.gltf$/i.test(file.name)) throw new Error(`"${file.name}" keeps its data in other files. Export it as one .glb file.`);
    if (/\.gii$/i.test(file.name)) throw new Error(`"${file.name}" is a GIFTI surface, which this panel cannot read. Convert it to .glb with a mesh tool first.`);
    if (/\.(hdr|img)$/i.test(file.name)) throw new Error(`"${file.name}" is half of a .hdr/.img pair. Convert the pair to one .nii file, then import that.`);
    if (/\.mg[hz]$/i.test(file.name)) throw new Error(`"${file.name}" is a FreeSurfer volume. Convert it to .nii.gz first (mri_convert).`);
    throw new Error(`"${file.name}" is not a file this panel can read. Use .nii, .nii.gz or .glb.`);
}

/**
 * @param {Blob & { name: string }} file
 * @param {(Blob & { name: string })|null} table
 * @param {ImportOptions} options
 * @param {(share: number) => void} progress
 * @returns {Promise<{ result: ImportResult, recording: import('./recording.js').NiftiRecording|null }>}
 */
async function importFile(file, table, options, progress) {
    // Each parser, and the library under it, is its own chunk.
    if (await sniffAnatomyFile(file) === 'cortex') {
        const { importCortex } = await import('./cortex-glb.js');
        const cortex = await importCortex(file, { frame: options.frame, maxTriangles: options.maxTriangles ?? Infinity, progress });
        return { result: { kind: 'cortex', ...cortex }, recording: null };
    }
    const { readNiftiHeader } = await import('./nifti.js');
    if ((await readNiftiHeader(file)).frames > 1) {
        const { NiftiRecording } = await import('./recording.js');
        const recording = await NiftiRecording.open(file, progress);
        return { result: { kind: 'recording', ...recording.info() }, recording };
    }
    const [{ importParcellation }, { readLabelTable }] = await Promise.all([import('./parcellation.js'), import('./label-table.js')]);
    const parcellation = await importParcellation(file, { names: table ? await readLabelTable(table) : null, progress });
    return { result: { kind: 'parcellation', ...parcellation }, recording: null };
}

/** Every buffer of a result, moved to the page rather than copied. @param {unknown} value @returns {ArrayBuffer[]} */
function buffersOf(value) {
    if (ArrayBuffer.isView(value)) return value.buffer instanceof ArrayBuffer ? [value.buffer] : [];
    if (!value || typeof value !== 'object') return [];
    return [...new Set(Object.values(value).flatMap(buffersOf))];
}

/** @param {unknown} error */
function describeFailure(error) {
    const e = /** @type {Error} */ (error);
    // The browser would not allocate what the checks allowed: a phone, or many tabs.
    if (e instanceof RangeError) return { message: 'This file needs more memory than the browser can give it. Close other tabs, or use a smaller file.', expected: true };
    return { message: e?.message ?? String(error), expected: e?.name === 'Error' };
}

/** @param {(message: any, transfer?: Transferable[]) => void} post */
export function createImportHost(post) {
    /** @type {import('./recording.js').NiftiRecording|null} */
    let recording = null;
    /** @type {Map<number, AbortController>} */
    const running = new Map();
    // Frames share one reader, so they are read one after the other.
    let queue = Promise.resolve();

    /** @param {any} message @returns {Promise<void>} */
    async function handle(message) {
        if (message.type === 'cancel') {
            running.get(message.id)?.abort();
            return;
        }
        if (message.type === 'import') {
            let shown = -1;
            /** @param {number} share */
            const progress = (share) => {
                const percent = Math.floor(share * 100);
                if (percent > shown) post({ type: 'progress', share: (shown = percent) / 100 });
            };
            try {
                const { result, recording: opened } = await importFile(message.file, message.table ?? null, message.options ?? {}, progress);
                recording = opened;
                post({ type: 'done', result }, buffersOf(result));
            } catch (error) {
                post({ type: 'failed', ...describeFailure(error) });
            }
            return;
        }
        if (message.type === 'frame') {
            const { id, frame, dim, normalisation } = message;
            const abort = new AbortController();
            running.set(id, abort);
            queue = queue.then(async () => {
                try {
                    abort.signal.throwIfAborted();
                    if (!recording) throw new Error('No recording is open.');
                    const field = await recording.frame(frame, dim, normalisation, abort.signal);
                    post({ type: 'frame', id, field }, [field.buffer]);
                } catch (error) {
                    if (!abort.signal.aborted) post({ type: 'failed', id, ...describeFailure(error) });
                } finally {
                    running.delete(id);
                }
            });
            await queue;
        }
    }
    return { handle };
}
