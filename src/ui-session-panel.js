// @ts-check
import { SessionRecorder } from './session-recorder.js';
import { SessionPlayer } from './session-player.js';
import { analyzeSession, sessionAnalysisToCsv } from './session-analysis.js';
import { showToast, describeMediaError, describeBadFile, userFacingMessage } from './ui/toast.js';

// The tab's markup ships with the shell (src/ui/templates/tab-session.js).
/** @param {string} id */
const byId = (id) => /** @type {HTMLElement} */ (document.getElementById(id));
/** @param {string} id */
const input = (id) => /** @type {HTMLInputElement} */ (document.getElementById(id));
/** @param {string} id */
const button = (id) => /** @type {HTMLButtonElement} */ (document.getElementById(id));

/** @param {number} ms */
function formatTime(ms) {
    const value = Math.max(0, ms || 0);
    const minutes = Math.floor(value / 60000).toString().padStart(2, '0');
    const seconds = ((value % 60000) / 1000).toFixed(1).padStart(4, '0');
    return `${minutes}:${seconds}`;
}

/** @param {HTMLCanvasElement} canvas @param {ReturnType<typeof analyzeSession>} analysis */
function drawHeatmap(canvas, analysis) {
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    const max = Math.max(1, ...analysis.heatmap.flat());
    const cell = canvas.width / 16;
    for (let y = 0; y < 16; y++) for (let x = 0; x < 16; x++) {
        const value = analysis.heatmap[y][x] / max;
        ctx.fillStyle = `rgb(${Math.round(255 * value)},${Math.round(80 + 175 * value)},${Math.round(140 + 115 * (1 - value))})`;
        ctx.fillRect(x * cell, y * cell, cell - 1, cell - 1);
    }
    ctx.fillStyle = '#b7d8e8';
    ctx.font = '10px sans-serif';
    ctx.fillText('audio RMS + energy →', 6, 252);
    ctx.save();
    ctx.translate(10, 190);
    ctx.rotate(-Math.PI / 2);
    ctx.fillText('occipital activation →', 0, 0);
    ctx.restore();
}

function createOverlay() {
    const overlay = document.createElement('div');
    overlay.id = 'session-playback-overlay';
    overlay.hidden = true;
    const image = document.createElement('img');
    image.id = 'session-playback-frame';
    image.alt = 'Synchronized session thumbnail';
    const caption = document.createElement('div');
    caption.id = 'session-playback-caption';
    const meter = document.createElement('div');
    meter.id = 'session-playback-audio';
    const fill = document.createElement('span');
    meter.appendChild(fill);
    overlay.append(image, caption, meter);
    document.body.appendChild(overlay);
    return { overlay, image, caption, fill };
}

/**
 * @param {Pick<import('./app-context.js').AppContext, 'renderer'|'tensorPlayer'|'player'|'synaptixEngine'>} app
 * @param {import('./bci/bci-session.js').BCISession|null} bciSession
 */
export function setupSessionPanel({ renderer, tensorPlayer, player: routinePlayer, synaptixEngine }, bciSession) {
    const listeners = new AbortController();
    const { signal } = listeners;
    const status = byId('session-status');
    const preview = /** @type {HTMLVideoElement} */ (byId('session-camera-preview'));
    const scrubber = input('session-scrubber');
    const time = byId('session-time');
    const overlay = createOverlay();
    /** @type {Blob|null} */
    let sessionBlob = null;
    /** @type {ReturnType<typeof analyzeSession>|null} */
    let analysis = null;
    /** @type {string|null} */
    let frameUrl = null;
    let shownVisualIndex = -1;
    /** @type {Set<string>} */
    const liveUrls = new Set();

    /** @param {string|null} url */
    const revoke = (url) => {
        if (!url) return;
        URL.revokeObjectURL(url);
        liveUrls.delete(url);
    };
    /** @param {Blob} blob */
    const makeUrl = (blob) => {
        const url = URL.createObjectURL(blob);
        liveUrls.add(url);
        return url;
    };

    /** @param {any} state What SessionPlayer reports for the frame at the playhead. */
    const updateFrame = (state) => {
        if (state.stopped) {
            overlay.overlay.hidden = true;
            overlay.image.removeAttribute('src');
            revoke(frameUrl);
            frameUrl = null;
            shownVisualIndex = -1;
            return;
        }
        overlay.overlay.hidden = false;
        if (state.visual && state.visualIndex !== shownVisualIndex) {
            overlay.image.removeAttribute('src');
            revoke(frameUrl);
            frameUrl = makeUrl(new Blob([state.visual.payload], { type: player.manifest?.streams?.visualMimeType || 'image/webp' }));
            overlay.image.src = frameUrl;
            shownVisualIndex = state.visualIndex;
        } else if (!state.visual) {
            revoke(frameUrl);
            frameUrl = null;
            overlay.image.removeAttribute('src');
            shownVisualIndex = -1;
        }
        overlay.caption.textContent = state.note ? `${state.note.mood ? `${state.note.mood}: ` : ''}${state.note.text}` : '';
        overlay.fill.style.width = `${Math.round(Math.max(0, Math.min(1, state.audio?.rms || state.audio?.energy || 0)) * 100)}%`;
        scrubber.value = String(state.playheadMs);
        time.textContent = `${formatTime(state.playheadMs)} / ${formatTime(state.durationMs)}`;
        button('btn-session-play').textContent = state.isPlaying ? '❚❚' : '▶';
    };

    const player = new SessionPlayer(renderer, tensorPlayer, bciSession, routinePlayer, { onFrame: updateFrame, synaptixEngine });
    const stopRecording = async () => {
        if (recorder.state !== 'recording') return;
        status.textContent = 'Finalizing local session…';
        try {
            sessionBlob = await recorder.stop();
            button('btn-session-download').disabled = false;
            status.textContent = `Ready to download · ${recorder.counts.tensor} tensor · ${recorder.counts.visual} visual · ${recorder.counts.audio} audio · ${recorder.counts.note} notes`;
        } catch (error) {
            status.textContent = /** @type {Error} */ (error).message;
        } finally {
            preview.style.display = 'none';
            button('btn-session-record').disabled = false;
            button('btn-session-record-stop').disabled = true;
        }
    };
    const recorder = new SessionRecorder(renderer, { onAutoStop: stopRecording });

    byId('btn-session-record').addEventListener('click', async () => {
        const camera = input('session-camera').checked;
        const audio = input('session-audio').checked;
        button('btn-session-record').disabled = true;
        sessionBlob = null;
        button('btn-session-download').disabled = true;
        try {
            await recorder.start({ camera, audio, localOnly: input('session-consent').checked, videoElement: /** @type {any} */ (preview) });
            preview.style.display = camera ? 'block' : 'none';
            button('btn-session-record-stop').disabled = false;
            status.textContent = `Recording tensor${camera ? ' + camera' : ''}${audio ? ' + audio features' : ''}…`;
        } catch (error) {
            button('btn-session-record').disabled = false;
            const device = camera && audio ? 'camera and microphone' : camera ? 'camera' : 'microphone';
            const message = /** @type {Error} */ (error)?.name === 'Error' ? userFacingMessage(error, 'Recording could not start.') : describeMediaError(error, device);
            status.textContent = `Recording not started: ${message}`;
            if (camera || audio) showToast({ kind: 'error', reason: 'session-media', title: 'Recording not started', message });
            console.warn('[Session] Recording not started:', error);
        }
    }, { signal });
    byId('btn-session-record-stop').addEventListener('click', stopRecording, { signal });
    byId('btn-session-note').addEventListener('click', async () => {
        try {
            await recorder.addNote(input('session-note').value, input('session-mood').value);
            input('session-note').value = '';
            status.textContent = 'Timestamped note added';
        } catch (error) { status.textContent = /** @type {Error} */ (error).message; }
    }, { signal });
    byId('btn-session-download').addEventListener('click', () => {
        if (!sessionBlob) return;
        const url = makeUrl(sessionBlob);
        const link = document.createElement('a');
        link.href = url;
        link.download = `neuro-weaver-${new Date().toISOString().replace(/[:.]/g, '-')}.nwsession`;
        link.click();
        setTimeout(() => revoke(url), 1000);
    }, { signal });

    const sessionFile = input('session-file');
    sessionFile.addEventListener('change', async () => {
        const file = sessionFile.files?.[0];
        if (!file) return;
        try {
            const parsed = await player.load(file);
            // [Field Resolution] Analyse at the grid the session was recorded at.
            analysis = analyzeSession(parsed.chunks, undefined, parsed.voxelDim);
            drawHeatmap(/** @type {HTMLCanvasElement} */ (byId('session-heatmap')), analysis);
            byId('session-analysis-summary').textContent = `${analysis.sampleCount} aligned samples · Pearson r (RMS) ${analysis.pearsonRms.toFixed(3)} · r (energy) ${analysis.pearsonEnergy.toFixed(3)}`;
            button('btn-session-csv').disabled = analysis.sampleCount === 0;
            scrubber.max = String(player.durationMs);
            scrubber.disabled = false;
            ['btn-session-play', 'btn-session-pause', 'btn-session-stop'].forEach((id) => { button(id).disabled = false; });
            status.textContent = `Loaded ${parsed.chunks.length} synchronized chunks`;
        } catch (error) {
            console.warn('[Session] Import rejected:', error);
            const message = userFacingMessage(error, describeBadFile(file.name, 'a Neuro-Weaver session (.nwsession)'));
            status.textContent = `Import rejected: ${message}`;
            showToast({ kind: 'error', reason: 'session-import', title: 'Session not loaded', message });
        }
        sessionFile.value = '';
    }, { signal });
    byId('btn-session-play').addEventListener('click', () => player.isPlaying ? player.pause() : player.play(), { signal });
    byId('btn-session-pause').addEventListener('click', () => player.pause(), { signal });
    byId('btn-session-stop').addEventListener('click', () => player.stop(), { signal });
    scrubber.addEventListener('input', () => player.seek(Number(scrubber.value)), { signal });
    byId('btn-session-csv').addEventListener('click', () => {
        if (!analysis) return;
        const url = makeUrl(new Blob([sessionAnalysisToCsv(analysis)], { type: 'text/csv;charset=utf-8' }));
        const link = document.createElement('a');
        link.href = url;
        link.download = 'neuro-weaver-session-analysis.csv';
        link.click();
        setTimeout(() => revoke(url), 1000);
    }, { signal });

    const unsubscribe = routinePlayer?.subscribe((/** @type {any} */ event) => {
        if (event.type === 'session_note') overlay.caption.textContent = `${event.mood ? `${event.mood}: ` : ''}${event.text || ''}`;
    });
    const release = () => {
        unsubscribe?.();
        recorder.discard();
        for (const url of liveUrls) URL.revokeObjectURL(url);
        liveUrls.clear();
    };
    // The page can come back from the back/forward cache, so the controls keep
    // their listeners here; only dispose() removes them.
    window.addEventListener('beforeunload', release, { once: true, signal });

    const controller = {
        recorder,
        player,
        /** @param {number} timestamp */
        updatePlayback: (timestamp) => player.update(timestamp),
        /** @param {number} timestamp */
        updateRecording: (timestamp) => recorder.update(timestamp),
        getState: () => ({ recorderState: recorder.state, playerActive: player.active, isPlaying: player.isPlaying,
            playheadMs: player.playheadMs, durationMs: player.durationMs, counts: { ...recorder.counts }, liveObjectUrls: liveUrls.size }),
        /** @param {import('./session-format.js').SessionChunk[]} chunks @param {number} [voxelDim] */
        analyze: (chunks, voxelDim) => analyzeSession(chunks, undefined, voxelDim),
        dispose: () => {
            if (player.active) player.stop(); // hand the field back
            listeners.abort();
            release();
            overlay.overlay.remove();
        },
    };
    /** @type {any} */ (window).__sessionDebug = controller;
    return controller;
}
