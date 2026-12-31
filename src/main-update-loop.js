// @ts-check
// [Neuro-Weaver] The app's per-frame work, registered as tasks on the one UI
// scheduler (src/frame-tasks.js): first what drives the field (playback,
// training, SynaptiX, audio, live inputs), then the controls and readouts that
// show the result, and the session recorder last.
//
// `features` starts empty and fills up as src/main-features.js loads each chunk,
// so everything read from it is optional.
import { setupAutoResolution } from './main-auto-resolution.js';
import { setChecked, setDisabled, setMax, setStyle, setText, setValue } from './ui/dom-write.js';

/** @param {string} id */
const element = (id) => document.getElementById(id);
/** @param {string} id */
const select = (id) => /** @type {HTMLSelectElement|null} */ (document.getElementById(id));

/** Seconds since the last call, capped so a resumed tab does not jump. */
function frameDelta() {
    let last = 0;
    /** @param {number} timestamp */
    return (timestamp) => {
        const dt = last > 0 ? Math.min(0.5, (timestamp - last) / 1000) : 0;
        last = timestamp;
        return dt;
    };
}

/** mm:ss @param {number} seconds */
const formatTime = (seconds) => `${Math.floor(seconds / 60).toString().padStart(2, '0')}:${Math.floor(seconds % 60).toString().padStart(2, '0')}`;

/**
 * @param {Pick<import('./app-context.js').AppContext,
 *   'renderer'|'inputs'|'tensorPlayer'|'synaptixEngine'|'inferenceEngine'|'aiPrompt'|'audioReactor'|'player'|'features'|'frameTasks'>} app
 */
function registerFieldTasks({ renderer, inputs, tensorPlayer, synaptixEngine, inferenceEngine, aiPrompt, audioReactor, player, features, frameTasks }) {
    frameTasks.add('auto-resolution', setupAutoResolution(renderer));

    frameTasks.add('tensor-playback', (timestamp) => {
        const session = features.session;
        if (session?.player.active) session.updatePlayback(timestamp);
        else tensorPlayer.update(timestamp);
    });

    // Training objectives are wall-clock hold durations. The cap keeps a resume
    // from jumping without under-counting on slow renderers or busy phones.
    const trainingDelta = frameDelta();
    frameTasks.add('training', (timestamp) => {
        if (features.training) features.training.update(trainingDelta(timestamp));
    });

    frameTasks.add('synaptix', (timestamp) => synaptixEngine.update(timestamp));
    // [Personality] Sustain driver + field-resolution follow (src/personality/controller.js).
    frameTasks.add('personality', (timestamp) => features.personality?.update(timestamp));

    const liveSourceStatus = element('live-source-status');
    let lastStep = 0;
    let stepPending = false;
    frameTasks.add('inference', (timestamp) => {
        if (timestamp - lastStep < 1000 / Math.max(1, inferenceEngine.liveFrameRate)) return;
        lastStep = timestamp;
        // One step at a time: a SqueezeNet run can take longer than the interval.
        if (!inputs.liveSourceEnable?.checked || synaptixEngine.liveCallback || stepPending) return;
        stepPending = true;
        inferenceEngine.stepSynaptiX(synaptixEngine, renderer, {
            prompt: aiPrompt.value,
            tokenIndex: inferenceEngine.tokenCounter,
        }).then((result) => {
            if (!result) return;
            if (inputs.liveSourceEnable?.checked) setText(liveSourceStatus, `status: ${inferenceEngine.status} token=${result.token}`);
        }).catch((error) => {
            console.warn('[SynaptiX] Live inference step failed:', error);
        }).finally(() => { stepPending = false; });
    });

    frameTasks.add('audio', () => {
        if (!audioReactor.isActive) return;
        audioReactor.update(renderer, player);
        const sound = audioReactor.getFeatures();

        // Audio->param mapping lives in the user-editable Reactivity Router
        // matrix (src/reactivity-router.js), defaulting to the 'classic' preset.
        features.reactivity?.apply(renderer);

        if (sound.onset > 0.6 && Math.random() > 0.6) {
            const r = 1.0 + Math.random() * 0.3;
            const theta = Math.random() * Math.PI * 2;
            const phi = Math.random() * Math.PI;
            renderer.injectStimulus(
                r * Math.sin(phi) * Math.cos(theta),
                r * Math.sin(phi) * Math.sin(theta),
                r * Math.cos(phi),
                sound.onset * 2.5,
            );
        }
    });

    frameTasks.add('sonification', (timestamp) => {
        if (features.sonification?.isActive) features.sonification.update(renderer, player, synaptixEngine, timestamp);
    });

    // Live Input Bus (src/live-input-bus.js): one shared tick for every source.
    const busDelta = frameDelta();
    frameTasks.add('live-input', (timestamp) => {
        if (features.liveInput) features.liveInput.tick(busDelta(timestamp), timestamp);
    });
}

/** Sliders that mirror a renderer param another part of the app can change. */
const MIRRORED_PARAMS = /** @type {const} */ (['amplitude', 'flowSpeed', 'pointCloudDensity', 'fiberCoupling', 'partnerInfluence', 'resonanceThreshold']);

/**
 * @param {Pick<import('./app-context.js').AppContext,
 *   'renderer'|'inputs'|'labels'|'synaptixEngine'|'modeSelector'|'frameTasks'>} app
 */
function registerControlTasks({ renderer, inputs, labels, synaptixEngine, modeSelector, frameTasks }) {
    const mainStyle = select('style-mode');
    const synaptixStyle = select('style-mode-synaptix');

    frameTasks.add('sync-controls', () => {
        for (const key of MIRRORED_PARAMS) {
            setValue(inputs[key], renderer.params[key]);
            setText(labels[key], renderer.params[key].toFixed(2));
        }
        setChecked(inputs.dualAvatar, Boolean(renderer.params.dualAvatarEnabled ?? true));
        if (inputs.aiLayer) {
            const layerMax = Math.max(1, synaptixEngine.layerCount - 1);
            const layer = Math.round((renderer.params.aiLayer || 0) * layerMax);
            setMax(inputs.aiLayer, layerMax);
            setValue(inputs.aiLayer, layer);
            setText(labels.aiLayer, layer);
        }
        for (const dropdown of [mainStyle, synaptixStyle]) {
            if (dropdown && parseFloat(dropdown.value) !== renderer.params.style) setValue(dropdown, renderer.params.style);
        }
        modeSelector.syncActive(renderer.params.style);
    });

    const sourceStatus = element('synaptix-source-status');
    const meters = /** @type {const} */ ([
        ['humanEnergy', element('bar-human-energy'), element('val-human-energy')],
        ['aiEnergy', element('bar-ai-energy'), element('val-ai-energy')],
        ['resonance', element('bar-resonance'), element('val-resonance')],
    ]);

    frameTasks.add('sync-synaptix', () => {
        setText(sourceStatus, synaptixEngine.lastSourceInfo);
        // Every frame: the stats feed the coupling model's time window.
        const stats = synaptixEngine.computeResonanceStats(renderer._lastHumanTensor);
        for (const [key, bar, value] of meters) {
            setStyle(bar, 'width', `${stats[key]}%`);
            setText(value, `${stats[key].toFixed(1)}%`);
        }

        if (!inputs.frameScrubber) return;
        const frames = synaptixEngine.frameSequence.length;
        setDisabled(inputs.frameScrubber, frames === 0);
        setMax(inputs.frameScrubber, Math.max(0, frames - 1));
        setText(labels.frameTotal, frames);
        if (frames > 0) {
            setText(labels.frameIndex, synaptixEngine.frameIndex);
            setValue(inputs.frameScrubber, synaptixEngine.frameIndex);
        }
    });
}

/**
 * @param {Pick<import('./app-context.js').AppContext,
 *   'renderer'|'player'|'transport'|'directorLabels'|'frameTasks'>} app
 */
function registerReadoutTasks({ renderer, player, transport, directorLabels, frameTasks }) {
    const routineDot = element('routine-status-dot');
    frameTasks.add('sync-transport', () => {
        const playing = player.isPlaying;
        routineDot?.classList.toggle('active', playing);
        setText(transport.btnPlay, playing ? '⏸' : '▶');
        transport.statusDot.classList.toggle('status-pulse', playing);
        setStyle(transport.statusDot, 'background', playing ? '#00e5e5' : (player.lastPauseTime > 0 ? '#ffaa00' : '#445566'));
        setText(transport.timeDisplay, `${formatTime(player.currentTime)} / ${formatTime(player.duration)}`);
        setStyle(transport.progressFill, 'width', player.duration > 0 ? `${(player.currentTime / player.duration) * 100}%` : '0%');
    });

    frameTasks.add('sync-director', () => {
        if (!directorLabels) return;
        setText(directorLabels.RotX, renderer.rotation.x.toFixed(3));
        setText(directorLabels.RotY, renderer.rotation.y.toFixed(3));
        setText(directorLabels.Zoom, renderer.zoom.toFixed(2));
    });
}

/** @param {import('./app-context.js').AppContext} app */
export function startMainUpdateLoop(app) {
    registerFieldTasks(app);
    registerControlTasks(app);
    registerReadoutTasks(app);
    // Capture after the live inputs have updated, with this frame's timestamp as
    // the shared origin for tensor, thumbnail and audio feature samples.
    app.frameTasks.add('session-record', (timestamp) => app.features.session?.updateRecording(timestamp));
    app.frameTasks.start();
}
