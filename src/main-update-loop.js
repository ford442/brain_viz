// @ts-nocheck — checkJs backlog; see the comment in jsconfig.json before removing.
// main-update-loop.js — RAF loop syncing UI, SynaptiX, audio reactivity, and routine transport
import { FrameGuard } from './frame-guard.js';
import { showControlsFailedCard } from './error-boundary.js';
import { setupAutoResolution } from './main-auto-resolution.js';

/**
 * `features` starts empty and fills up as src/main-features.js loads each chunk,
 * so everything read from it is optional.
 */
export function startMainUpdateLoop({ renderer, player, inputs, labels, tensorPlayer, synaptixEngine, inferenceEngine, audioReactor, transport, directorLabels, modeSelector, aiPromptRef, features }) {
    let lastAIStep = 0;
    let aiStepPending = false;
    let lastTrainingTime = 0;
    let lastBusTime = 0;
    const liveSourceStatus = document.getElementById('live-source-status');
    const autoResolution = setupAutoResolution(renderer);

    const step = (timestamp) => {
        autoResolution(timestamp);
        const { session, training, personality, sonification, reactivity, liveInput } = features;
        if (session?.player.active) session.updatePlayback(timestamp);
        else tensorPlayer.update(timestamp);

        if (training) {
            // Training objectives represent wall-clock hold durations. Keep a
            // guard against huge resume jumps without under-counting on slow
            // software renderers or overloaded mobile devices.
            const dt = lastTrainingTime > 0 ? Math.min(0.5, (timestamp - lastTrainingTime) / 1000) : 0;
            lastTrainingTime = timestamp;
            training.update(dt);
        }

        if (synaptixEngine) synaptixEngine.update(timestamp);
        // [Personality] Sustain driver + field-resolution follow (src/personality/controller.js).
        personality?.update(timestamp);

        if (timestamp - lastAIStep >= (1000 / Math.max(1, inferenceEngine.liveFrameRate))) {
            lastAIStep = timestamp;
            // One step at a time: a SqueezeNet run can take longer than the interval.
            if (inputs.liveSourceEnable?.checked && !synaptixEngine.liveCallback && !aiStepPending) {
                aiStepPending = true;
                inferenceEngine.stepSynaptiX(synaptixEngine, renderer, {
                    prompt: aiPromptRef.value,
                    tokenIndex: inferenceEngine.tokenCounter
                }).then((result) => {
                    if (!result) return;
                    if (inputs.liveSourceEnable?.checked && liveSourceStatus) {
                        liveSourceStatus.textContent = `status: ${inferenceEngine.status} token=${result.token}`;
                    }
                }).catch((err) => {
                    console.warn('[SynaptiX] Live inference step failed:', err);
                }).finally(() => { aiStepPending = false; });
            }
        }

        if (audioReactor.isActive) {
            audioReactor.update(renderer, player);
            const features = audioReactor.getFeatures();

            // Audio->param mapping now lives in the user-editable Reactivity
            // Router matrix (src/reactivity-router.js), defaulting to the
            // 'classic' preset that reproduces the old fixed bass/energy/
            // brightness mapping. See src/main-reactivity-integration.js.
            reactivity?.apply(renderer);

            if (features.onset > 0.6 && Math.random() > 0.6) {
                const r = 1.0 + Math.random() * 0.3;
                const theta = Math.random() * Math.PI * 2;
                const phi = Math.random() * Math.PI;
                const x = r * Math.sin(phi) * Math.cos(theta);
                const y = r * Math.sin(phi) * Math.sin(theta);
                const z = r * Math.cos(phi);
                renderer.injectStimulus(x, y, z, features.onset * 2.5);
            }
        }

        if (sonification?.isActive) {
            sonification.update(renderer, player, synaptixEngine, timestamp);
        }

        if (liveInput) {
            // Live Input Bus mapping matrix (src/live-input-bus.js): one shared
            // tick for every registered source (audio/BCI/training), instead of
            // each live-data panel sampling and applying its own mapping.
            const dt = lastBusTime > 0 ? Math.min(0.5, (timestamp - lastBusTime) / 1000) : 0;
            lastBusTime = timestamp;
            liveInput.tick(dt, timestamp);
        }

        if (inputs.amplitude) inputs.amplitude.value = renderer.params.amplitude;
        if (labels.amplitude) labels.amplitude.textContent = renderer.params.amplitude.toFixed(2);
        if (inputs.flowSpeed) inputs.flowSpeed.value = renderer.params.flowSpeed;
        if (labels.flowSpeed) labels.flowSpeed.textContent = renderer.params.flowSpeed.toFixed(2);
        if (inputs.pointCloudDensity) inputs.pointCloudDensity.value = renderer.params.pointCloudDensity;
        if (labels.pointCloudDensity) labels.pointCloudDensity.textContent = renderer.params.pointCloudDensity.toFixed(2);
        if (inputs.fiberCoupling) inputs.fiberCoupling.value = renderer.params.fiberCoupling;
        if (labels.fiberCoupling) labels.fiberCoupling.textContent = renderer.params.fiberCoupling.toFixed(2);
        if (inputs.partnerInfluence) inputs.partnerInfluence.value = renderer.params.partnerInfluence;
        if (labels.partnerInfluence) labels.partnerInfluence.textContent = renderer.params.partnerInfluence.toFixed(2);
        if (inputs.resonanceThreshold) inputs.resonanceThreshold.value = renderer.params.resonanceThreshold;
        if (labels.resonanceThreshold) labels.resonanceThreshold.textContent = renderer.params.resonanceThreshold.toFixed(2);
        if (inputs.dualAvatar) inputs.dualAvatar.checked = renderer.params.dualAvatarEnabled ?? true;
        if (inputs.aiLayer) {
            const layerMax = Math.max(1, synaptixEngine.layerCount - 1);
            inputs.aiLayer.max = String(layerMax);
            const layerVal = Math.round((renderer.params.aiLayer || 0) * layerMax);
            inputs.aiLayer.value = layerVal;
            if (labels.aiLayer) labels.aiLayer.textContent = layerVal;
        }

        const synaptixSourceStatus = document.getElementById('synaptix-source-status');
        if (synaptixSourceStatus) synaptixSourceStatus.textContent = synaptixEngine.lastSourceInfo;

        const stats = synaptixEngine.computeResonanceStats(renderer._lastHumanTensor);
        const barHuman = document.getElementById('bar-human-energy');
        const barAI = document.getElementById('bar-ai-energy');
        const barResonance = document.getElementById('bar-resonance');
        const valHuman = document.getElementById('val-human-energy');
        const valAI = document.getElementById('val-ai-energy');
        const valResonance = document.getElementById('val-resonance');
        if (barHuman) barHuman.style.width = `${stats.humanEnergy}%`;
        if (barAI) barAI.style.width = `${stats.aiEnergy}%`;
        if (barResonance) barResonance.style.width = `${stats.resonance}%`;
        if (valHuman) valHuman.textContent = `${stats.humanEnergy.toFixed(1)}%`;
        if (valAI) valAI.textContent = `${stats.aiEnergy.toFixed(1)}%`;
        if (valResonance) valResonance.textContent = `${stats.resonance.toFixed(1)}%`;

        if (inputs.frameScrubber && synaptixEngine.frameSequence.length > 0) {
            inputs.frameScrubber.max = String(synaptixEngine.frameSequence.length - 1);
            inputs.frameScrubber.disabled = false;
            if (labels.frameTotal) labels.frameTotal.textContent = synaptixEngine.frameSequence.length;
            if (labels.frameIndex) labels.frameIndex.textContent = synaptixEngine.frameIndex;
            if (parseInt(inputs.frameScrubber.value, 10) !== synaptixEngine.frameIndex) {
                inputs.frameScrubber.value = synaptixEngine.frameIndex;
            }
        } else if (inputs.frameScrubber) {
            inputs.frameScrubber.disabled = true;
            inputs.frameScrubber.max = '0';
            if (labels.frameTotal) labels.frameTotal.textContent = '0';
        }

        const mainStyle = document.getElementById('style-mode');
        const synaptixStyle = document.getElementById('style-mode-synaptix');
        if (mainStyle && parseFloat(mainStyle.value) !== renderer.params.style) {
            mainStyle.value = String(renderer.params.style);
        }
        if (synaptixStyle && parseFloat(synaptixStyle.value) !== renderer.params.style) {
            synaptixStyle.value = String(renderer.params.style);
        }
        modeSelector.syncActive(renderer.params.style);

        const routineDot = document.getElementById('routine-status-dot');
        if (routineDot) {
            routineDot.classList.toggle('active', player.isPlaying);
        }

        if (player.isPlaying) {
            transport.btnPlay.innerHTML = "⏸";
            transport.statusDot.style.background = '#00e5e5';
            transport.statusDot.classList.add('status-pulse');
        } else {
            transport.btnPlay.innerHTML = "▶";
            transport.statusDot.classList.remove('status-pulse');
            transport.statusDot.style.background = (player.lastPauseTime > 0) ? '#ffaa00' : '#445566';
        }

        const fmt = (t) => Math.floor(t / 60).toString().padStart(2, '0') + ':' + Math.floor(t % 60).toString().padStart(2, '0');
        transport.timeDisplay.textContent = `${fmt(player.currentTime)} / ${fmt(player.duration)}`;
        transport.progressFill.style.width = player.duration > 0 ? `${(player.currentTime / player.duration) * 100}%` : '0%';

        if (directorLabels) {
            directorLabels.RotX.textContent = renderer.rotation.x.toFixed(3);
            directorLabels.RotY.textContent = renderer.rotation.y.toFixed(3);
            directorLabels.Zoom.textContent = renderer.zoom.toFixed(2);
        }

        // Capture after live inputs have updated, using this RAF timestamp as the
        // shared origin for tensor, thumbnail, and audio feature samples.
        session?.updateRecording(timestamp);
    };

    const guard = new FrameGuard('UI update loop', showControlsFailedCard);
    const updateLoop = (timestamp) => {
        if (guard.run(() => step(timestamp))) requestAnimationFrame(updateLoop);
    };

    requestAnimationFrame(updateLoop);
}
