import { assetUrl } from './asset-url.js';
import { importRoutineFile } from './nwroutine-gallery.js';
import { showToast, describeBadFile } from './ui/toast.js';

/**
 * @param {import('./routine-player.js').RoutinePlayer} player
 * @returns {import('./app-context.js').Disposable}
 */
export function setupExchangePanel(player) {
    const listeners = new AbortController();
    const { signal } = listeners;
    const dispose = () => listeners.abort();
    const btnExport = document.getElementById('btn-exchange-export');
    const btnImport = document.getElementById('btn-exchange-import');
    const importFile = document.getElementById('exchange-import-file');
    const librarySelect = document.getElementById('exchange-library-select');
    const btnLoadBundled = document.getElementById('btn-exchange-load-bundled');

    if (!btnExport || !btnImport || !importFile || !librarySelect || !btnLoadBundled) {
        return { dispose };
    }

    // Export current routine
    btnExport.addEventListener('click', () => {
        if (!player || !player.routine) return;
        const dataStr = "data:text/json;charset=utf-8," + encodeURIComponent(JSON.stringify(player.routine, null, 2));
        const downloadAnchorNode = document.createElement('a');
        downloadAnchorNode.setAttribute("href", dataStr);
        downloadAnchorNode.setAttribute("download", `neuro-routine-${new Date().toISOString().replace(/[:.]/g, '-')}.json`);
        document.body.appendChild(downloadAnchorNode);
        downloadAnchorNode.click();
        downloadAnchorNode.remove();
    }, { signal });

    // Trigger file dialog
    btnImport.addEventListener('click', () => {
        importFile.click();
    }, { signal });

    // Handle file selection
    importFile.addEventListener('change', (e) => {
        const target = /** @type {HTMLInputElement} */ (e.target);
        const file = target?.files?.[0];
        if (!file) return;

        const reader = new FileReader();
        reader.onload = (event) => {
            const result = event.target?.result;
            if (typeof result !== 'string' || !player) return;
            try {
                load(result);
            } catch (error) {
                console.warn('[Exchange] Routine not loaded:', error);
                showToast({ kind: 'error', reason: 'routine-import', title: 'Routine not loaded', message: describeBadFile(file.name, 'routine JSON') });
            }
        };
        /** @param {string} result */
        const load = (result) => {
            // A file from disk is untrusted, whichever button opened it
            // (docs/nwroutine.md): validate it and apply the sandbox.
            const imported = importRoutineFile({ text: result, fileName: file.name, extraAllowedTypes: [...player.handlers.keys()] });
            if (!imported.valid) {
                console.warn('[Exchange] Import rejected:', imported.errors);
                const sandboxed = imported.errors.some((e) => e.includes('disallowed in imported packages'));
                showToast({
                    kind: 'error', reason: 'routine-import', title: 'Routine not loaded',
                    message: sandboxed
                        ? `"${file.name}" uses device events that imported files may not run. Import it from the gallery and tick "I trust this file" to allow them.`
                        : describeBadFile(file.name, 'routine JSON'),
                });
                return;
            }
            if (imported.warnings.length) console.warn('[Exchange] Import warnings:', imported.warnings);
            player.loadPackage(imported.package, false);
            if (!player.isPlaying) {
                player.play();
            }
        };
        reader.onerror = () => showToast({ kind: 'error', reason: 'routine-import', title: 'Routine not loaded', message: `"${file.name}" could not be read.` });
        reader.readAsText(file);
        // Clear input to allow re-uploading the same file
        target.value = '';
    }, { signal });

    // Load bundled routine
    btnLoadBundled.addEventListener('click', () => {
        const selectElement = /** @type {HTMLSelectElement} */ (librarySelect);
        const selected = selectElement.value;
        if (!selected || !player) return;

        player.loadRoutineFromFile(assetUrl('routines/' + selected), false).then(() => {
            if (!player.isPlaying) {
                player.play();
            }
        }).catch(err => {
            console.warn(`[Exchange] Failed to load bundled routine ${selected}:`, err);
            showToast({ kind: 'error', reason: 'routine-bundled', title: 'Routine not loaded', message: `The bundled routine "${selected}" could not be downloaded. Check the connection, then try again.` });
        });
    }, { signal });

    return { dispose };
}
