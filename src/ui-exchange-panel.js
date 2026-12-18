import { assetUrl } from './asset-url.js';
import { showToast, describeBadFile } from './ui/toast.js';

export function setupExchangePanel(player) {
    const btnExport = document.getElementById('btn-exchange-export');
    const btnImport = document.getElementById('btn-exchange-import');
    const importFile = document.getElementById('exchange-import-file');
    const librarySelect = document.getElementById('exchange-library-select');
    const btnLoadBundled = document.getElementById('btn-exchange-load-bundled');

    if (!btnExport || !btnImport || !importFile || !librarySelect || !btnLoadBundled) {
        return;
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
    });

    // Trigger file dialog
    btnImport.addEventListener('click', () => {
        importFile.click();
    });

    // Handle file selection
    importFile.addEventListener('change', (e) => {
        const target = /** @type {HTMLInputElement} */ (e.target);
        const file = target?.files?.[0];
        if (!file) return;

        const reader = new FileReader();
        reader.onload = (event) => {
            try {
                const result = event.target?.result;
                if (typeof result === 'string') {
                    const parsed = JSON.parse(result);
                    if (player) {
                        player.loadRoutine(parsed, false);
                        if (!player.isPlaying) {
                            player.play();
                        }
                    }
                }
            } catch (err) {
                console.warn("[Exchange] Failed to parse routine JSON:", err);
                showToast({ kind: 'error', reason: 'routine-import', title: 'Routine not loaded', message: describeBadFile(file.name, 'routine JSON') });
            }
        };
        reader.onerror = () => showToast({ kind: 'error', reason: 'routine-import', title: 'Routine not loaded', message: `"${file.name}" could not be read.` });
        reader.readAsText(file);
        // Clear input to allow re-uploading the same file
        target.value = '';
    });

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
    });
}
