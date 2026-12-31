// @ts-check
// Extracted from main.js
import { SynaptiXEngine } from './synaptix-engine.js';
import { assetUrl } from './asset-url.js';
import { TensorPlayer } from './tensor-player.js';
import { WEBGPU_ONLY_NOTE, applyVoxelDimCapabilities } from './ui-backend-capabilities.js';
import { showToast, describeBadFile, userFacingMessage } from './ui/toast.js';
import { changeVoxelDim } from './main-auto-resolution.js';
import { loadInferenceModel } from './ui/inference-loading.js';
import { appWindow } from './app-window.js';

/** @param {string} id */
const byId = (id) => document.getElementById(id);
/** @param {string} id */
const selectById = (id) => /** @type {HTMLSelectElement|null} */ (document.getElementById(id));
/** @param {string} id */
const inputById = (id) => /** @type {HTMLInputElement|null} */ (document.getElementById(id));
/** @param {string} id */
const buttonById = (id) => /** @type {HTMLButtonElement|null} */ (document.getElementById(id));

/**
 * @param {Pick<import('./app-context.js').AppContext,
 *   'renderer'|'rendererInfo'|'player'|'controls'|'inputs'|'labels'|'inferenceEngine'|'aiPrompt'>} app
 */
export function setupSynaptiXIntegration({ renderer, rendererInfo, player, controls, inputs, labels, inferenceEngine, aiPrompt }) {
    const styleSynaptix = selectById('style-mode-synaptix');
    const synaptixShowcaseButton = document.getElementById('btn-synaptix-showcase');

    const tensorPlayer = new TensorPlayer(renderer);
    const synaptixEngine = new SynaptiXEngine(renderer);
    renderer.synaptixEngine = synaptixEngine;

    /** @param {number} styleValue */
    const syncStyleDropdowns = (styleValue) => {
        const styleString = String(styleValue);
        const mainStyle = selectById('style-mode');
        if (mainStyle) mainStyle.value = styleString;
        if (styleSynaptix) styleSynaptix.value = styleString;
    };

    const syncSynaptiXUiFromRenderer = () => {
        if (inputs.partnerInfluence) inputs.partnerInfluence.value = String(renderer.params.partnerInfluence);
        if (labels.partnerInfluence) labels.partnerInfluence.textContent = renderer.params.partnerInfluence.toFixed(2);
        if (inputs.resonanceThreshold) inputs.resonanceThreshold.value = String(renderer.params.resonanceThreshold);
        if (labels.resonanceThreshold) labels.resonanceThreshold.textContent = renderer.params.resonanceThreshold.toFixed(2);
        if (inputs.fusionParticles) inputs.fusionParticles.checked = synaptixEngine.fusionParticlesEnabled;
        if (inputs.dualAvatar) inputs.dualAvatar.checked = Boolean(renderer.params.dualAvatarEnabled ?? true);
        syncStyleDropdowns(renderer.params.style);
    };

    /**
     * @param {{ pattern?: string, phantomSequence?: string, partnerInfluence?: number, aiInfluence?: number,
     *   resonanceThreshold?: number, style?: number, sourceInfo?: string }} scene
     */
    const applySynaptiXScene = ({
        pattern,
        phantomSequence,
        partnerInfluence,
        aiInfluence,
        resonanceThreshold,
        style = 4.0,
        sourceInfo
    }) => {
        if (phantomSequence) {
            synaptixEngine.generatePhantomFrames(phantomSequence);
        }
        if (pattern) {
            synaptixEngine.generatePattern(pattern);
        }
        synaptixEngine.pauseFrames();
        renderer.setSynaptiXParams({
            style,
            partnerInfluence: partnerInfluence ?? aiInfluence ?? renderer.params.partnerInfluence,
            resonanceThreshold: resonanceThreshold ?? renderer.params.resonanceThreshold
        });
        if (sourceInfo) {
            synaptixEngine.lastSourceInfo = sourceInfo;
        }
        syncSynaptiXUiFromRenderer();
    };

    const runSynaptiXShowcase = async (routinePath = assetUrl('routines/synaptix_multi_brain.json')) => {
        applySynaptiXScene({
            partnerInfluence: 0.72,
            resonanceThreshold: 0.16,
            sourceInfo: 'Built-in Multi-Brain paired phantoms'
        });
        synaptixEngine.generatePairedPhantomFrames('social-coupling');
        synaptixEngine.playFrames(3);
        await player.loadRoutineFromFile(routinePath, false);
        player.play();
        return true;
    };

    player.registerHandler('synaptix', (/** @type {Record<string, any>} */ evt) => {
        const action = evt.action || 'pattern';
        if (action === 'pattern' && evt.pattern) {
            applySynaptiXScene({
                pattern: evt.pattern,
                partnerInfluence: evt.partnerInfluence,
                aiInfluence: evt.aiInfluence,
                resonanceThreshold: evt.resonanceThreshold,
                style: evt.style ?? 4.0,
                sourceInfo: evt.sourceInfo
            });
            return;
        }
        if (action === 'phantom-sequence') {
            applySynaptiXScene({
                phantomSequence: evt.sequence || 'resonance',
                partnerInfluence: evt.partnerInfluence,
                aiInfluence: evt.aiInfluence,
                resonanceThreshold: evt.resonanceThreshold,
                style: evt.style ?? 4.0,
                sourceInfo: evt.sourceInfo
            });
            return;
        }
        if (action === 'play-frames') {
            synaptixEngine.playFrames(evt.rate || 4);
            return;
        }
        if (action === 'paired-phantom-sequence') {
            synaptixEngine.generatePairedPhantomFrames(evt.sequence || 'social-coupling');
            renderer.setSynaptiXParams({ style: 4, partnerInfluence: evt.partnerInfluence ?? 0.72 });
            return;
        }
        if (action === 'pause-frames') {
            synaptixEngine.pauseFrames();
            return;
        }
        if (action === 'params') {
            renderer.setSynaptiXParams(evt.params || {});
            syncSynaptiXUiFromRenderer();
        }
    });

    player.registerHandler('mirror_coupling', (/** @type {Record<string, any>} */ evt) => {
        synaptixEngine.setCouplingConfig({
            enabled: evt.enabled ?? true,
            strength: evt.strength ?? renderer.params.couplingStrength,
            windowSeconds: evt.windowSeconds ?? renderer.params.couplingWindowSeconds,
        });
    });
    player.registerHandler('empathy_pulse', (/** @type {Record<string, any>} */ evt) => synaptixEngine.triggerEmpathyPulse(evt));
    player.registerHandler('divergence_storm', (/** @type {Record<string, any>} */ evt) => synaptixEngine.triggerDivergenceStorm(evt));

    // [Phase 1 WASM] Wire WASM simulation engine toggle
    const wasmToggleBtn    = buttonById('btn-wasm-toggle');
    const wasmBenchmarkBtn = buttonById('btn-wasm-benchmark');
    const wasmStatusDiv    = byId('wasm-status');

    if (wasmToggleBtn) {
        if (rendererInfo.usingWebGL) {
            wasmToggleBtn.textContent = '⚙️ WebGL2 Renderer (WASM compute unavailable)';
            wasmToggleBtn.disabled = true;
            wasmToggleBtn.style.opacity = '0.6';
            wasmToggleBtn.title = WEBGPU_ONLY_NOTE;
            const wasmLabel = wasmToggleBtn.closest('.control-group')?.querySelector('label');
            if (wasmLabel && !wasmLabel.querySelector('.webgpu-only-badge')) {
                const badge = document.createElement('span');
                badge.className = 'webgpu-only-badge';
                badge.textContent = 'WebGPU only';
                wasmLabel.append(' ', badge);
            }
            if (wasmStatusDiv) wasmStatusDiv.textContent = 'WASM simulation is only wired into the WebGPU renderer path.';
        }
        wasmToggleBtn.addEventListener('click', async () => {
            if (rendererInfo.usingWebGL) return;
            if (!renderer.wasmMode) {
                wasmToggleBtn.textContent = '⏳ Loading WASM…';
                wasmToggleBtn.disabled = true;
                const ok = await renderer.enableWasmMode();
                wasmToggleBtn.disabled = false;
                if (ok) {
                    wasmToggleBtn.textContent = '🧠 C++ WASM Engine (active)';
                    wasmToggleBtn.style.borderColor = 'rgba(0,229,100,0.5)';
                    wasmToggleBtn.style.color = '#00e564';
                    if (wasmBenchmarkBtn) wasmBenchmarkBtn.style.display = '';
                    const engine = renderer.wasmEngine;
                    const features = engine?.buildFeatures;
                    const threads = engine?.threadCount ?? 1;
                    const detail = features
                        ? ` SIMD ${features.simd128 ? 'on' : 'off'}, ${threads} thread${threads === 1 ? '' : 's'}.`
                        : '';
                    // [Phase D] Always off the main thread now; 'shared' needs cross-origin isolation.
                    const handoff = engine?.handoff === 'shared' ? 'shared buffers' : 'transferred buffers';
                    if (wasmStatusDiv)    wasmStatusDiv.textContent =
                        `WASM engine active — tensor physics running on CPU (C++) in a worker, ${handoff}.${detail}`;
                } else {
                    wasmToggleBtn.textContent = '⚙️ WebGPU Compute (active) — WASM unavailable';
                    // The engine records why: a missing build, a stale params
                    // layout, or a pthreads build on a page without COOP/COEP.
                    if (wasmStatusDiv)    wasmStatusDiv.textContent =
                        `WASM unavailable: ${renderer.wasmEngine?.unavailableReason ?? 'build not found. Run: npm run build:wasm'}`;
                }
            } else {
                renderer.disableWasmMode();
                wasmToggleBtn.textContent = '⚙️ WebGPU Compute (active)';
                wasmToggleBtn.style.borderColor = 'rgba(0,200,180,0.3)';
                wasmToggleBtn.style.color = '#99aabb';
                if (wasmBenchmarkBtn) wasmBenchmarkBtn.style.display = 'none';
                if (wasmStatusDiv)    wasmStatusDiv.textContent = 'WebGPU compute shader active.';
            }
        });
    }

    // [Field Resolution] Runtime neural-field resolution selector. The renderer
    // resamples the live field across the change, so this is a quality knob
    // mid-session rather than a restart.
    const voxelDimSelect = selectById('select-voxel-dim');
    const voxelDimStatus = byId('voxel-dim-status');
    if (voxelDimSelect) {
        // [Capabilities] Grey out what this GPU cannot hold rather than let
        // setVoxelDim() fail with a device-limit error.
        const unavailableDims = applyVoxelDimCapabilities(voxelDimSelect, renderer.capabilities);
        if (unavailableDims.length && voxelDimStatus) {
            voxelDimStatus.textContent = `${unavailableDims.map((d) => `${d}³`).join(', ')} unavailable: this GPU's limits are too small (Activity → GPU Diagnostics).`;
        }
        voxelDimSelect.value = String(renderer.voxelDim);
        voxelDimSelect.addEventListener('change', async () => {
            const dim = Number(voxelDimSelect.value);
            const previous = renderer.voxelDim;
            try {
                await changeVoxelDim(renderer, dim);
                if (voxelDimStatus) {
                    voxelDimStatus.textContent = rendererInfo.usingWebGL
                        ? `Field at ${dim}³. The WebGL2 fallback steps the field on the CPU — expect a frame-rate cost above 32³.`
                        : `Field at ${dim}³ (${renderer.voxelCount.toLocaleString()} voxels).`;
                }
            } catch (err) {
                // An unsupported dim, or a device whose limits cannot hold it.
                voxelDimSelect.value = String(previous);
                if (voxelDimStatus) voxelDimStatus.textContent = /** @type {Error} */ (err).message;
                console.warn('[Field Resolution] setVoxelDim failed:', err);
            }
        });
    }

    if (wasmBenchmarkBtn) {
        wasmBenchmarkBtn.addEventListener('click', async () => {
            // Runs in the engine's worker; the page stays responsive meanwhile.
            if (wasmStatusDiv) wasmStatusDiv.textContent = 'Benchmark running in the engine worker…';
            const result = await renderer.runWasmBenchmark(100);
            if (result && wasmStatusDiv) {
                const threads = renderer.wasmEngine?.threadCount ?? 1;
                wasmStatusDiv.textContent =
                    `Benchmark: 100 steps in ${result.elapsedMs.toFixed(1)} ms` +
                    ` (${result.stepsPerSec.toFixed(0)} steps/sec, ${threads} thread${threads === 1 ? '' : 's'})`;
            }
        });
    }

    // Audio Reactivity Button
    const audioBtn = document.createElement('button');
    audioBtn.id = 'btn-audio-reactivity';
    audioBtn.type = 'button';
    audioBtn.textContent = 'Enable Audio Reactivity 🎤';
    audioBtn.style.background = '#442';
    audioBtn.style.borderColor = '#dd4';
    audioBtn.style.color = '#ff9';
    audioBtn.style.marginTop = "5px";
    audioBtn.onclick = async () => {
        // Created in main-routine-engine.js (Brain DJ mode) and published on the
        // player; this module never had it in scope after the file split.
        const audioReactor = player.audioReactor;
        if (!audioReactor) return;
        if (!audioReactor.isActive) {
            await audioReactor.start();
            // Denied / no microphone: start() has shown a toast; leave the button as it was.
            if (!audioReactor.isActive) return;
            audioBtn.textContent = 'Disable Audio Reactivity 🔇';
            audioBtn.style.background = '#662';
            player.executeEvent({ type: 'respiration', duration: 4.0, continuous: true });
        } else {
            audioReactor.stop();
            audioBtn.textContent = 'Enable Audio Reactivity 🎤';
            audioBtn.style.background = '#442';
            // Respiration stays on (it is on by default); the breath rate falls
            // back to 1.0 once the reactor stops reporting energy. Never edit
            // player.routine in place — it shifts the playback cursor.
        }
    };
    controls.appendChild(audioBtn);

    // [SynaptiX] Wire AI tensor file loading
    const aiTensorFileInput = inputById('ai-tensor-file');
    if (aiTensorFileInput) {
        aiTensorFileInput.addEventListener('change', async () => {
            const file = aiTensorFileInput.files?.[0];
            if (!file) return;
            try {
                await synaptixEngine.loadTensorFile(file);
            } catch (error) {
                console.warn('[SynaptiX] Tensor import rejected:', error);
                showToast({ kind: 'error', reason: 'tensor-import', title: 'AI tensor not loaded', message: userFacingMessage(error, describeBadFile(file.name, 'a tensor file (.npy, .bin or .csv)')) });
                aiTensorFileInput.value = '';
                return;
            }
            aiTensorFileInput.value = '';
            if (renderer.params.style < 4.0) {
                renderer.setSynaptiXParams({ style: 4.0 });
                const mainStyle = selectById('style-mode');
                if (mainStyle) mainStyle.value = '4';
                if (styleSynaptix) styleSynaptix.value = '4';
            }
        });
    }

    // [SynaptiX] Wire AI pattern generation
    const aiPatternSelect = selectById('ai-pattern');
    const btnGenerateAI = byId('btn-generate-ai');
    if (btnGenerateAI && aiPatternSelect) {
        btnGenerateAI.addEventListener('click', () => {
            const pattern = aiPatternSelect.value;
            if (pattern && pattern !== 'none') {
                synaptixEngine.generatePattern(pattern);
                if (renderer.params.style < 4.0) {
                    renderer.setSynaptiXParams({ style: 4.0 });
                    syncStyleDropdowns(4);
                }
            }
        });
    }

    if (synaptixShowcaseButton) {
        synaptixShowcaseButton.addEventListener('click', () => {
            runSynaptiXShowcase().catch((error) => {
                console.warn('[SynaptiX] Showcase not loaded:', error);
                showToast({ kind: 'error', reason: 'routine-bundled', title: 'Showcase not loaded', message: 'The showcase routine could not be downloaded. Check the connection, then try again.' });
            });
        });
    }

    // [SynaptiX] Wire SynaptiX tab style dropdown
    if (styleSynaptix) {
        styleSynaptix.addEventListener('change', () => {
            const selectedStyle = parseFloat(styleSynaptix.value);
            renderer.setSynaptiXParams({ style: selectedStyle });
            const mainStyle = selectById('style-mode');
            if (mainStyle) mainStyle.value = String(selectedStyle);
        });
    }

    // [SynaptiX] Wire Layer scrubber
    const { aiLayer, fusionParticles, dualAvatar, frameRate, frameScrubber, liveSourceEnable } = inputs;
    if (aiLayer) {
        aiLayer.addEventListener('input', () => {
            const layer = parseInt(aiLayer.value, 10);
            const layerMax = Math.max(1, synaptixEngine.layerCount - 1);
            renderer.setSynaptiXParams({ aiLayer: layer / layerMax });
            if (labels.aiLayer) labels.aiLayer.textContent = String(layer);
            if (synaptixEngine.frameSequence.length > 0) {
                const frameIndex = Math.round((layer / layerMax) * (synaptixEngine.frameSequence.length - 1));
                synaptixEngine.scrubToFrame(frameIndex);
            }
        });
    }

    // [SynaptiX] Wire Fusion Particles toggle
    if (fusionParticles) {
        fusionParticles.addEventListener('change', () => {
            synaptixEngine.fusionParticlesEnabled = fusionParticles.checked;
        });
    }

    // [Multi-Brain] Two cortices vs. one cortex with the partner overlaid
    // (src/multi-brain-layout.js). The `multi_brain` routine event drives the
    // same param.
    if (dualAvatar) {
        dualAvatar.addEventListener('change', () => {
            renderer.setParams({ dualAvatarEnabled: dualAvatar.checked });
        });
    }

    // [SynaptiX] Wire preset pattern buttons
    /** @type {NodeListOf<HTMLElement>} */ (document.querySelectorAll('.synaptix-preset')).forEach((btn) => {
        btn.addEventListener('click', () => {
            const pattern = btn.dataset.pattern;
            if (pattern) {
                synaptixEngine.generatePattern(pattern);
                // Auto-switch to SynaptiX style if not already
                if (renderer.params.style < 4.0) {
                    renderer.setSynaptiXParams({ style: 4.0 });
                    syncStyleDropdowns(4);
                }
            }
        });
    });

    // [SynaptiX] Wire Token Playback controls
    const btnFramePlay = byId('btn-frame-play');
    const btnFramePause = byId('btn-frame-pause');
    if (btnFramePlay) {
        btnFramePlay.addEventListener('click', () => {
            const rate = frameRate ? parseInt(frameRate.value, 10) : 4;
            synaptixEngine.playFrames(rate);
        });
    }
    if (btnFramePause) {
        btnFramePause.addEventListener('click', () => {
            synaptixEngine.pauseFrames();
        });
    }
    if (frameRate) {
        frameRate.addEventListener('input', () => {
            const rate = parseInt(frameRate.value, 10);
            synaptixEngine.framePlaybackRate = rate;
            if (labels.frameRate) labels.frameRate.textContent = String(rate);
        });
    }
    if (frameScrubber) {
        frameScrubber.addEventListener('input', () => {
            const idx = parseInt(frameScrubber.value, 10);
            synaptixEngine.scrubToFrame(idx);
            if (labels.frameIndex) labels.frameIndex.textContent = String(idx);
        });
    }

    for (const input of [inputs.couplingStrength, inputs.couplingWindowSeconds]) {
        input?.addEventListener('input', () => synaptixEngine.setCouplingConfig({
            strength: Number(inputs.couplingStrength?.value ?? 1),
            windowSeconds: Number(inputs.couplingWindowSeconds?.value ?? 2),
        }));
    }

    const partnerWsUrl = inputById('partner-websocket-url');
    const partnerWsStatus = byId('partner-websocket-status');
    document.getElementById('btn-partner-websocket')?.addEventListener('click', () => {
        const url = partnerWsUrl?.value?.trim();
        if (!url) return;
        try {
            const socket = synaptixEngine.connectPartnerWebSocket(url);
            if (partnerWsStatus) partnerWsStatus.textContent = 'status: connecting';
            socket.addEventListener?.('open', () => { if (partnerWsStatus) partnerWsStatus.textContent = 'status: connected'; });
            socket.addEventListener?.('close', () => { if (partnerWsStatus) partnerWsStatus.textContent = 'status: disconnected; showing last frame'; });
        } catch (error) {
            if (partnerWsStatus) partnerWsStatus.textContent = `status: ${/** @type {Error} */ (error).message}`;
        }
    });
    document.getElementById('btn-partner-websocket-disconnect')?.addEventListener('click', () => {
        synaptixEngine.disconnectPartnerWebSocket();
        if (partnerWsStatus) partnerWsStatus.textContent = 'status: disconnected; showing last frame';
    });

    // [SynaptiX] Live Source: an external feed if the host page defines
    // window.setSynaptiXLiveSource(engine), else the built-in AI dreaming —
    // SqueezeNet activations, stepped by src/main-update-loop.js. Turning it on
    // is what downloads the model and ONNX Runtime; until they are ready (or if
    // they cannot be had) it runs on synthetic activations.
    const liveSourceStatus = byId('live-source-status');
    if (liveSourceEnable) {
        liveSourceEnable.addEventListener('change', () => {
            if (liveSourceEnable.checked) {
                if (typeof appWindow.setSynaptiXLiveSource === 'function') {
                    appWindow.setSynaptiXLiveSource(synaptixEngine);
                    if (liveSourceStatus) liveSourceStatus.textContent = 'status: connected (callback)';
                } else {
                    if (liveSourceStatus) liveSourceStatus.textContent = 'status: loading AI model';
                    void loadInferenceModel(inferenceEngine);
                }
            } else {
                synaptixEngine.setLiveCallback(null);
                if (liveSourceStatus) liveSourceStatus.textContent = 'status: disconnected';
            }
        });
    }

    appWindow.setPartnerFrame = (data) => {
        if (!data) return false;
        if (data instanceof Float32Array) {
            synaptixEngine.setPartnerTensorData(data, 'callback');
            synaptixEngine.lastSourceInfo = 'Live partner frame pushed';
            return true;
        }
        if (Array.isArray(data) || typeof data.length === 'number') {
            const activeLayer = Math.round((renderer.params.aiLayer || 0) * Math.max(0, synaptixEngine.layerCount - 1));
            synaptixEngine.projectActivation(data, activeLayer, Math.max(1, synaptixEngine.layerCount));
            synaptixEngine.lastSourceInfo = `Live AI activation projected (${data.length} values)`;
            return true;
        }
        return false;
    };
    appWindow.setLiveAIFrame = appWindow.setPartnerFrame;

    appWindow.setSynaptiXPrompt = (prompt) => {
        aiPrompt.value = String(prompt || 'visual cortex resonance prompt');
    };

    appWindow.runSynaptiXHallucinationDemo = async () => {
        aiPrompt.value = 'hallucination uncanny conflict prompt';
        await loadInferenceModel(inferenceEngine);
        const result = await inferenceEngine.stepSynaptiX(synaptixEngine, renderer, {
            prompt: aiPrompt.value,
            tokenIndex: inferenceEngine.tokenCounter
        });
        if (result) {
            renderer.setSynaptiXParams({
                style: 4.0,
                partnerInfluence: 0.82,
                resonanceThreshold: 0.12
            });
        }
        return result;
    };

    appWindow.runSynaptiXShowcase = runSynaptiXShowcase;
    appWindow.__synaptixDebug = {
        runShowcase: runSynaptiXShowcase,
        triggerEmpathy: (/** @type {Record<string, any>} */ options) => synaptixEngine.triggerEmpathyPulse(options),
        triggerDivergence: (/** @type {Record<string, any>} */ options) => synaptixEngine.triggerDivergenceStorm(options),
        setCoupling: (/** @type {Record<string, any>} */ options) => synaptixEngine.setCouplingConfig(options),
        setLegacyInfluence: (/** @type {number} */ value) => renderer.setParams({ aiInfluence: value }),
        benchmark: (/** @type {{ warmupFrames?: number, sampleFrames?: number }} */ options) => renderer.benchmarkSynaptiX(options),
        getState: () => ({
            style: renderer.params.style,
            partnerInfluence: renderer.params.partnerInfluence,
            aiInfluence: renderer.params.aiInfluence,
            resonanceThreshold: renderer.params.resonanceThreshold,
            currentPattern: synaptixEngine.currentPattern,
            frameCount: synaptixEngine.frameSequence.length,
            frameIndex: synaptixEngine.frameIndex,
            sourceInfo: synaptixEngine.lastSourceInfo,
            isRoutinePlaying: player.isPlaying,
            coupling: synaptixEngine.getCouplingState(),
            effects: { ...synaptixEngine.effects },
            performance: renderer.getSynaptiXPerformanceStats?.() || null,
            dualAvatarEnabled: renderer.params.dualAvatarEnabled ?? true,
        })
    };

    return { synaptixEngine, tensorPlayer };
}
