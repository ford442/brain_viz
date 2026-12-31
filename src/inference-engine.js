// @ts-check
// The ONNX Runtime glue, its WASM and the model live in src/onnx-runtime.js,
// which is import()ed on first use (ensureReady()): this module is small enough
// to ship with the app and works without them, on synthetic activations.
const DEFAULT_LAYER_COUNT = 12;
const TOKEN_TRACE_LENGTH = 8;

/**
 * GET `url` into a Uint8Array, reporting progress. Falls back to a plain
 * arrayBuffer() when the body cannot be streamed.
 * @param {string} url
 * @param {(loaded: number, total: number) => void} onProgress
 */
async function fetchWithProgress(url, onProgress) {
    const response = await fetch(url);
    if (!response.ok) throw new Error(`HTTP ${response.status} for ${url}`);
    const total = Number(response.headers.get('content-length')) || 0;
    if (!response.body?.getReader) {
        const buf = new Uint8Array(await response.arrayBuffer());
        onProgress(buf.byteLength, total || buf.byteLength);
        return buf;
    }
    const reader = response.body.getReader();
    const chunks = [];
    let loaded = 0;
    onProgress(0, total);
    for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        chunks.push(value);
        loaded += value.byteLength;
        onProgress(loaded, total);
    }
    const out = new Uint8Array(loaded);
    let offset = 0;
    for (const chunk of chunks) { out.set(chunk, offset); offset += chunk.byteLength; }
    return out;
}

export class InferenceEngine {
    constructor() {
        /** @type {Awaited<ReturnType<typeof import('./onnx-runtime.js').createInferenceSession>>|null} */
        this.session = null;
        /** The src/onnx-runtime.js module, once loaded.
         * @type {typeof import('./onnx-runtime.js')|null} */
        this.runtime = null;
        this.isRunning = false;
        /** @type {string} */
        this.inputName = '';
        /** @type {string} */
        this.outputName = '';
        /** @type {Promise<boolean>|null} */
        this.initializingPromise = null;
        /** @type {unknown} */
        this.lastError = null;
        this.mode = 'synthetic';
        this.sequenceMode = 'token';
        this.layerCount = DEFAULT_LAYER_COUNT;
        this.liveFrameRate = 4;
        this.lastStepTime = 0;
        this.tokenCounter = 0;
        this.lastToken = 'seed';
        /** @type {Float32Array[]} */
        this.lastActivations = [];
        /** @type {Float32Array[]} */
        this.lastFrameSequence = [];
        this.status = 'idle';
    }

    /**
     * Load the model and ONNX Runtime if they are not loaded yet. Safe to call
     * on every use: a ready session resolves at once, a load in progress is
     * shared, and only a failed load is tried again.
     * @param {{ onProgress?: (p: { phase: 'model'|'runtime', loaded: number, total: number }) => void }} [opts]
     */
    async ensureReady(opts = {}) {
        if (this.session) return true;
        return this.initialize(undefined, opts);
    }

    /**
     * @param {string} [modelPath] Defaults to the bundled SqueezeNet.
     * @param {{ onProgress?: (p: { phase: 'model'|'runtime', loaded: number, total: number }) => void }} [opts]
     *   `model`: bytes of the .onnx fetched so far; `runtime`: the model is in
     *   memory and ONNX Runtime is fetching/compiling its WASM (no byte count).
     */
    async initialize(modelPath, opts = {}) {
        if (this.initializingPromise) {
            return this.initializingPromise;
        }

        this.initializingPromise = this.createSession(modelPath, opts.onProgress).finally(() => {
            this.initializingPromise = null;
        });

        return this.initializingPromise;
    }

    /**
     * @param {string|undefined} modelPath
     * @param {((p: { phase: 'model'|'runtime', loaded: number, total: number }) => void)|undefined} onProgress
     */
    async createSession(modelPath, onProgress) {
        try {
            this.status = 'loading';
            onProgress?.({ phase: 'model', loaded: 0, total: 0 });
            const runtime = await import('./onnx-runtime.js');
            const resolvedModelPath = new URL(modelPath ?? runtime.DEFAULT_MODEL_URL, window.location.href).toString();
            // Fetch the model ourselves (not by URL inside ORT) so the loading card can show bytes.
            const modelBytes = await fetchWithProgress(resolvedModelPath, (loaded, total) => onProgress?.({ phase: 'model', loaded, total }));
            onProgress?.({ phase: 'runtime', loaded: 0, total: 0 });
            const session = await runtime.createInferenceSession(modelBytes);

            this.runtime = runtime;
            this.session = session;
            this.inputName = session.inputNames[0];
            this.outputName = session.outputNames[0];
            this.isRunning = true;
            this.mode = 'onnx';
            this.status = 'onnx-ready';
            this.lastError = null;
            return true;
        } catch (e) {
            this.session = null;
            this.isRunning = false;
            this.mode = 'synthetic';
            this.status = 'synthetic-fallback';
            this.lastError = e;
            console.warn('[InferenceEngine] Falling back to synthetic activations:', e);
            return false;
        }
    }

    createDummyInput(tokenSeed = 0) {
        if (!this.runtime) throw new Error('ONNX Runtime is not loaded');
        const size = 1 * 3 * 224 * 224;
        const data = new Float32Array(size);
        for (let i = 0; i < size; i++) {
            const phase = tokenSeed * 0.17 + i * 0.00031;
            data[i] = 0.5 + 0.5 * Math.sin(phase) * Math.cos(phase * 0.61);
        }
        return this.runtime.createFloatTensor(data, [1, 3, 224, 224]);
    }

    async captureActivations(prompt = 'neuro-weaver', tokenIndex = 0) {
        if (this.session && this.isRunning) {
            return this.captureOnnxActivations(prompt, tokenIndex);
        }
        return this.captureSyntheticActivations(prompt, tokenIndex);
    }

    async captureOnnxActivations(prompt = 'neuro-weaver', tokenIndex = 0) {
        try {
            if (!this.session) throw new Error('No inference session');
            /** @type {Record<string, ReturnType<InferenceEngine['createDummyInput']>>} */
            const feeds = {};
            feeds[this.inputName] = this.createDummyInput(tokenIndex);
            const results = await this.session.run(feeds);
            const output = results[this.outputName];
            const layers = this.buildLayerSlicesFromVector(/** @type {Float32Array} */ (output.data), prompt, tokenIndex);
            this.lastActivations = layers;
            this.status = 'onnx-live';
            return {
                layers,
                token: this.deriveToken(prompt, tokenIndex),
                source: 'onnx',
                hallucinating: this.shouldHallucinate(prompt, tokenIndex)
            };
        } catch (e) {
            this.lastError = e;
            this.mode = 'synthetic';
            this.status = 'synthetic-fallback';
            return this.captureSyntheticActivations(prompt, tokenIndex);
        }
    }

    captureSyntheticActivations(prompt = 'neuro-weaver', tokenIndex = 0) {
        const layers = /** @type {Float32Array[]} */ (new Array(this.layerCount));
        const baseSeed = this.hashPrompt(prompt) + tokenIndex * 31;
        const hallucinating = this.shouldHallucinate(prompt, tokenIndex);
        for (let layer = 0; layer < this.layerCount; layer++) {
            const length = 192 + (layer % 4) * 64;
            const data = new Float32Array(length);
            const depth = layer / Math.max(1, this.layerCount - 1);
            for (let i = 0; i < length; i++) {
                const phase = baseSeed * 0.013 + i * 0.09 + layer * 0.37;
                const carrier = 0.5 + 0.5 * Math.sin(phase) * Math.cos(phase * (1.1 + depth));
                const attention = Math.max(0, Math.sin(phase * (2.0 + depth * 3.0)));
                const spike = Math.max(0, Math.sin(phase * 4.0 + tokenIndex * 0.7));
                let value = carrier * 0.55 + attention * 0.35 + spike * 0.1;
                if (hallucinating) {
                    value = Math.pow(Math.max(0, Math.sin(phase * 5.5 + layer)), 3.0) * (0.6 + depth * 0.6);
                }
                data[i] = value;
            }
            layers[layer] = data;
        }
        this.lastActivations = layers;
        this.status = hallucinating ? 'synthetic-hallucination' : 'synthetic-live';
        return {
            layers,
            token: this.deriveToken(prompt, tokenIndex),
            source: 'synthetic',
            hallucinating
        };
    }

    /**
     * @param {Float32Array} vector
     * @param {string} prompt
     * @param {number} tokenIndex
     */
    buildLayerSlicesFromVector(vector, prompt, tokenIndex) {
        const layers = /** @type {Float32Array[]} */ (new Array(this.layerCount));
        const chunkSize = Math.max(32, Math.floor(vector.length / this.layerCount));
        for (let layer = 0; layer < this.layerCount; layer++) {
            const layerData = new Float32Array(chunkSize);
            const offset = (layer * chunkSize) % vector.length;
            for (let i = 0; i < chunkSize; i++) {
                const sample = vector[(offset + i) % vector.length];
                const phase = Math.sin((tokenIndex + 1) * 0.3 + i * 0.07 + layer * 0.29);
                layerData[i] = Math.max(0, sample * (0.75 + 0.25 * phase));
            }
            layers[layer] = layerData;
        }
        return layers;
    }

    /**
     * @param {Float32Array[]} layers
     * @param {import('./synaptix-engine.js').AITensorProjector} projector
     */
    buildTokenFrameSequence(layers, projector, prompt = 'neuro-weaver') {
        /** @type {Float32Array[]} */
        const frames = [];
        const tokenBias = this.hashPrompt(prompt) % layers.length;
        for (let tokenStep = 0; tokenStep < TOKEN_TRACE_LENGTH; tokenStep++) {
            const layerIndex = (tokenBias + tokenStep) % layers.length;
            const nextLayerIndex = (layerIndex + 1) % layers.length;
            const projectedA = projector.project(layers[layerIndex], layerIndex, layers.length);
            const projectedB = projector.project(layers[nextLayerIndex], nextLayerIndex, layers.length);
            const frame = new Float32Array(projectedA.length);
            const mixFactor = tokenStep / Math.max(1, TOKEN_TRACE_LENGTH - 1);
            for (let i = 0; i < frame.length; i++) {
                frame[i] = projectedA[i] * (1.0 - mixFactor) + projectedB[i] * mixFactor;
            }
            frames.push(frame);
        }
        this.lastFrameSequence = frames;
        return frames;
    }

    /**
     * @param {import('./synaptix-engine.js').SynaptiXEngine|null} synaptixEngine
     * @param {{ params?: { aiLayer?: number } }|null} renderer
     * @param {{ prompt?: string, tokenIndex?: number, layerIndex?: number }} [options]
     */
    async stepSynaptiX(synaptixEngine, renderer, options = {}) {
        if (!synaptixEngine) return null;
        const prompt = options.prompt || this.lastToken || 'neuro-weaver';
        const tokenIndex = options.tokenIndex ?? this.tokenCounter;
        const layerIndex = Math.max(0, Math.min(this.layerCount - 1, options.layerIndex ?? Math.round((renderer?.params?.aiLayer || 0) * Math.max(0, this.layerCount - 1))));
        const packet = await this.captureActivations(prompt, tokenIndex);
        const layers = packet.layers;
        if (!layers || layers.length === 0) return null;

        const selected = layers[layerIndex % layers.length];
        synaptixEngine.projectActivation(selected, layerIndex, layers.length);
        const frames = this.buildTokenFrameSequence(layers, synaptixEngine.projector, prompt);
        synaptixEngine.loadFrameSequence(frames);
        synaptixEngine.frameIndex = Math.min(synaptixEngine.frameIndex, Math.max(0, frames.length - 1));
        synaptixEngine.lastSourceInfo = `${packet.source} live token "${packet.token}" layer ${layerIndex + 1}/${layers.length}`;

        if (packet.hallucinating) {
            synaptixEngine.currentPattern = 'hallucination-spike';
            synaptixEngine.lastSourceInfo += ' [hallucination]';
        }

        this.lastToken = packet.token;
        this.tokenCounter += 1;
        return {
            token: packet.token,
            layerIndex,
            layerCount: layers.length,
            hallucinating: packet.hallucinating,
            frames
        };
    }

    /** @param {string} prompt @param {number} tokenIndex */
    deriveToken(prompt, tokenIndex) {
        const words = String(prompt).trim().split(/\s+/).filter(Boolean);
        if (words.length === 0) return `tok-${tokenIndex}`;
        return words[tokenIndex % words.length];
    }

    /** @param {string} prompt @param {number} tokenIndex */
    shouldHallucinate(prompt, tokenIndex) {
        const text = String(prompt).toLowerCase();
        return text.includes('hallucination') || text.includes('uncanny') || ((this.hashPrompt(text) + tokenIndex) % 11 === 0);
    }

    /** @param {string} prompt */
    hashPrompt(prompt) {
        let hash = 0;
        for (let i = 0; i < prompt.length; i++) {
            hash = ((hash << 5) - hash + prompt.charCodeAt(i)) | 0;
        }
        return Math.abs(hash);
    }
}
