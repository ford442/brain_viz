// @ts-check
import { BUILTIN_PATTERNS } from './tensor-player.js';
import { BCISession } from './bci/bci-session.js';
import { MuseAdapter } from './bci/muse-adapter.js';
import { OpenBCIAdapter } from './bci/openbci-adapter.js';
import { REGION_NAMES } from './bci/tensor-resampler.js';
import { showToast, describeBadFile, userFacingMessage } from './ui/toast.js';

// The tab's markup ships with the shell (src/ui/templates/tab-bci.js).
/** @param {string} id */
const byId = (id) => /** @type {HTMLElement} */ (document.getElementById(id));
/** @param {string} id */
const input = (id) => /** @type {HTMLInputElement} */ (document.getElementById(id));
/** @param {string} id */
const button = (id) => /** @type {HTMLButtonElement} */ (document.getElementById(id));
/** @param {string} id */
const select = (id) => /** @type {HTMLSelectElement} */ (document.getElementById(id));

/**
 * @param {Pick<import('./app-context.js').AppContext, 'renderer'|'tensorPlayer'|'player'>} app
 * @returns {BCISession & import('./app-context.js').Disposable}
 */
export function setupBciPanel({ renderer, tensorPlayer, player }) {
    const listeners = new AbortController();
    const { signal } = listeners;
    /**
     * @param {string} id
     * @param {string} type
     * @param {() => unknown} run
     */
    const on = (id, type, run) => byId(id).addEventListener(type, run, { signal });
    const session = new BCISession(renderer, tensorPlayer);
    const source = select('bci-device-source');
    const urlRow = byId('bci-openbci-url-row');
    const status = byId('bci-device-status');
    const qualityBar = byId('bar-bci-quality');
    const qualityValue = byId('val-bci-quality');
    const bands = byId('bci-band-values');
    const channelQuality = byId('bci-channel-quality');
    const mapping = byId('bci-channel-mapping');
    const calibrationStatus = byId('bci-calibration-status');
    const download = button('btn-bci-download');
    /** @type {Blob|null} */
    let recordingBlob = null;
    /** @type {ReturnType<typeof setInterval>|null} */
    let calibrationTimer = null;

    const activateTab = () => /** @type {HTMLElement|null} */ (document.querySelector('.tab-btn[data-tab="tab-bci"]'))?.click();
    const renderMapping = () => {
        mapping.replaceChildren();
        for (const [channel, region] of Object.entries(session.mapping)) {
            const row = document.createElement('div');
            row.style.cssText = 'display:flex;gap:5px;align-items:center;margin:3px 0;font-size:10px;';
            const label = document.createElement('span');
            label.textContent = channel;
            label.style.width = '48px';
            const choice = document.createElement('select');
            choice.style.flex = '1';
            for (const name of REGION_NAMES) choice.add(new Option(name, name));
            choice.value = String(region);
            choice.addEventListener('change', () => session.setMapping(channel, choice.value), { signal });
            row.append(label, choice);
            mapping.appendChild(row);
        }
    };

    const connectSelected = async () => {
        const selected = source.value;
        const connect = button('btn-bci-connect');
        connect.disabled = true;
        try {
            const adapter = selected === 'muse'
                ? new MuseAdapter()
                : new OpenBCIAdapter(input('bci-openbci-url').value.trim());
            await session.connect(adapter, { mappingId: selected });
            renderMapping();
            player?.triggerSignal('bci_connected');
        } catch (error) {
            console.warn('[BCI] Connection failed', error);
            session._setStatus({ state: 'error', message: /** @type {Error} */ (error).message });
            if (player?.waitingForSignal === 'bci_connected') player.waitingForSignal = 'bci_connection_failed';
            player?.triggerSignal('bci_connection_failed');
        } finally {
            connect.disabled = false;
        }
    };

    /** @param {{ adapter?: string, url?: string }} [request] */
    const requestConnection = ({ adapter = 'muse', url } = {}) => {
        source.value = adapter === 'openbci' ? 'cyton' : 'muse';
        if (url) input('bci-openbci-url').value = url;
        source.dispatchEvent(new Event('change'));
        activateTab();
        if (adapter === 'openbci') return connectSelected();
        session._setStatus({ state: 'permission', message: 'Click Scan / Connect to grant Muse access' });
        return Promise.resolve(false);
    };
    // The routine events bci_connect / bci_calibrate reach the panel through this.
    Object.assign(session, { requestConnection });

    const onStatus = (/** @type {Record<string, any>} */ next) => {
        status.textContent = `${next.message || next.state}${next.protocol ? ` · ${next.protocol}` : ''}${next.battery != null ? ` · ${Math.round(next.battery)}% battery` : ''}`;
        status.dataset.state = next.state;
    };
    const onFeatures = (/** @type {Record<string, any>} */ features) => {
        const percent = Math.round(features.quality * 100);
        qualityValue.textContent = `${percent}%`;
        qualityBar.style.width = `${percent}%`;
        qualityBar.style.background = percent >= 70 ? '#00dd88' : percent >= 40 ? '#ffcc44' : '#ff5566';
        bands.textContent = `α ${features.bands.alpha.toFixed(2)} · β ${features.bands.beta.toFixed(2)} · γ ${features.bands.gamma.toFixed(2)} · ${session.updateRate} Hz`;
        channelQuality.textContent = Object.entries(features.channels)
            .map(([name, value]) => `${name} ${Math.round(/** @type {{ quality: number }} */ (value).quality * 100)}%`).join(' · ');
    };
    session.onStatus = onStatus;
    session.onFeatures = onFeatures;

    on('bci-device-source', 'change', () => {
        urlRow.style.display = source.value === 'muse' ? 'none' : 'block';
        session.mappingId = source.value;
        const presets = source.value === 'muse' ? 'muse' : source.value;
        session.mapping = session._loadMapping(presets,
            presets === 'muse' ? session.resampler.mapping : {});
        renderMapping();
    });
    on('btn-bci-connect', 'click', connectSelected);
    on('btn-bci-disconnect', 'click', () => session.disconnect());
    on('btn-bci-reset-mapping', 'click', () => { session.resetMapping(); renderMapping(); });

    const stopCalibrationTimer = () => {
        if (calibrationTimer) clearInterval(calibrationTimer);
        calibrationTimer = null;
    };
    on('btn-bci-calibrate', 'click', () => {
        if (calibrationTimer) return;
        let elapsed = 0;
        session.startCalibration('neutral');
        calibrationStatus.textContent = 'Eyes open · 10s';
        calibrationTimer = setInterval(() => {
            elapsed++;
            if (elapsed === 10) {
                session.startCalibration('relaxed');
            }
            calibrationStatus.textContent = elapsed < 10
                ? `Eyes open · ${10 - elapsed}s`
                : `Eyes closed · ${20 - elapsed}s`;
            if (elapsed >= 20) {
                stopCalibrationTimer();
                session.finishCalibration();
                calibrationStatus.textContent = 'Calibration complete';
            }
        }, 1000);
    });

    on('btn-bci-record', 'click', async () => {
        await session.startRecording();
        recordingBlob = null;
        download.disabled = true;
    });
    on('btn-bci-record-stop', 'click', async () => {
        recordingBlob = await session.stopRecording();
        download.disabled = !recordingBlob;
    });
    on('btn-bci-download', 'click', () => {
        if (!recordingBlob) return;
        const link = document.createElement('a');
        link.href = URL.createObjectURL(recordingBlob);
        link.download = `${session.recordingName || 'neuro-weaver-bci'}-${new Date().toISOString().replace(/[:.]/g, '-')}.nwbci`;
        link.click();
        setTimeout(() => URL.revokeObjectURL(link.href), 1000);
    });
    const replayFile = input('bci-replay-file');
    on('bci-replay-file', 'change', async () => {
        const file = replayFile.files?.[0];
        if (!file) return;
        try {
            await session.replay(file, { realtime: false });
        } catch (error) {
            console.warn('[BCI] Replay rejected:', error);
            showToast({ kind: 'error', reason: 'bci-replay', title: 'Recording not loaded', message: userFacingMessage(error, describeBadFile(file.name, 'a BCI recording (.nwbci)')) });
        }
        replayFile.value = '';
    });

    const patternSelect = select('bci-pattern');
    /** @param {string} id */
    const loadPattern = async (id) => {
        const pattern = BUILTIN_PATTERNS.find((entry) => entry.id === id);
        if (!pattern) return;
        await session.disconnect();
        tensorPlayer.loadFrames(await Promise.resolve(pattern.generate(tensorPlayer)));
        tensorPlayer.play();
    };
    on('btn-bci-play', 'click', () => {
        if (tensorPlayer.isPlaying) tensorPlayer.pause();
        else if (tensorPlayer.totalFrames) tensorPlayer.play();
        else loadPattern(patternSelect.value || 'alpha-waves');
    });
    on('btn-bci-pause', 'click', () => tensorPlayer.pause());
    on('btn-bci-stop', 'click', () => tensorPlayer.stop());
    on('bci-pattern', 'change', () => patternSelect.value && loadPattern(patternSelect.value));
    const speed = input('bci-speed');
    on('bci-speed', 'input', () => {
        tensorPlayer.setSpeed(Number(speed.value));
        byId('val-bci-speed').textContent = `${Number(speed.value).toFixed(1)}×`;
    });
    const scrubber = input('bci-scrubber');
    on('bci-scrubber', 'input', () => tensorPlayer.seek(Number(scrubber.value)));
    const onFrameChange = (/** @type {number} */ frame, /** @type {number} */ total) => {
        byId('bci-frame-label').textContent = `${frame}/${total}`;
        scrubber.max = String(Math.max(1, total - 1));
        scrubber.value = String(frame);
    };
    tensorPlayer.onFrameChange = onFrameChange;
    const tensorFile = input('bci-tensor-file');
    on('bci-tensor-file', 'change', async () => {
        const file = tensorFile.files?.[0];
        if (!file) return;
        try {
            const frames = file.name.endsWith('.npy') ? await tensorPlayer.loadNPY(file)
                : file.name.endsWith('.csv') ? await tensorPlayer.loadCSVSeries(file)
                : await tensorPlayer.loadBinary(file);
            if (!frames?.length) throw new Error(`"${file.name}" contains no tensor frames.`);
            tensorPlayer.loadFrames(frames);
            tensorPlayer.play();
        } catch (error) {
            console.warn('[BCI] Tensor import rejected:', error);
            showToast({ kind: 'error', reason: 'tensor-import', title: 'Tensor series not loaded', message: userFacingMessage(error, describeBadFile(file.name, 'a tensor series (.npy, .bin or .csv)')) });
        }
        tensorFile.value = '';
    });

    renderMapping();
    /** @type {any} */ (window).__bciDebug = {
        getState: () => ({ ...session.status, source: session.source, updateRate: session.updateRate,
            tensorUpdateCount: session.tensorUpdateCount, features: session.latestFeatures, mapping: session.mapping }),
        session,
        connect: connectSelected,
        disconnect: () => session.disconnect(),
        replay: (/** @type {Parameters<BCISession['replay']>[0]} */ recording) => session.replay(recording),
    };
    if (player) player.bciSession = session;
    return Object.assign(session, {
        dispose: () => {
            listeners.abort();
            stopCalibrationTimer();
            // Only the callbacks this panel set.
            if (session.onStatus === onStatus) session.onStatus = null;
            if (session.onFeatures === onFeatures) session.onFeatures = null;
            if (tensorPlayer.onFrameChange === onFrameChange) tensorPlayer.onFrameChange = null;
        },
    });
}
