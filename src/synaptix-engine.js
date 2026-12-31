import { SynaptiXCouplingModel, SYNAPTIX_REGIONS } from './synaptix-coupling.js';
import { ZONE_REGIONS, regionMeans } from './telemetry/field-stats.js';
import { regionShapes } from './telemetry/region-shapes.js';
import { defaultRegionAtlas } from './anatomy/atlas-state.js';
import { DEFAULT_VOXEL_DIM, fitField, normalizeVoxelDim, voxelCountFor } from './voxel-dim.js';
import { readBinTensor, readCsvValues, readNpyTensor } from './tensor-file.js';

/** Region an activation lands in, by quarter of the network's depth. */
const DEPTH_REGIONS = ['occipital', 'temporal', 'parietal', 'frontal'];

/**
 * How strongly a projected activation shows at a position: full inside the
 * region's extent, fading outside it and gently away from its centre.
 * @param {import('./telemetry/region-shapes.js').RegionShape} shape
 * @param {number[]} p Normalised, −1 to 1.
 */
function regionWeight(shape, p) {
    if (!shape.count) return 0;
    let outside = 0;
    let offCentre = 0;
    for (let axis = 0; axis < 3; axis++) {
        outside += Math.max(0, shape.min[axis] - p[axis], p[axis] - shape.max[axis]) ** 2;
        offCentre += (p[axis] - shape.center[axis]) ** 2;
    }
    return Math.exp(-outside * 8.0 - offCentre * 1.5);
}

/**
 * [SynaptiX] AITensorProjector — Maps transformer/ViT activation tensors into the voxelDim³ brain volume.
 *
 * Default anatomical mapping (layer depth → region of the atlas in effect):
 *   Early layers  (0–25%)   → Occipital  — visual/feature extraction
 *   Lower-mid     (25–50%)  → Temporal   — language/sequence
 *   Upper-mid     (50–75%)  → Parietal   — integration/attention
 *   Deep layers   (75–100%) → Frontal    — reasoning/decision
 *
 * Extension point: pass a custom `projectorFn(activation, layerIdx, totalLayers)` to `setProjector()`.
 */
export class AITensorProjector {
    /**
     * @param {number} [voxelDim] - Grid the projector emits into. Defaults to
     *   32³; `SynaptiXEngine` keeps it in step with the renderer's field.
     */
    constructor(voxelDim = DEFAULT_VOXEL_DIM) {
        this.customProjector = null;
        this.voxelDim = normalizeVoxelDim(voxelDim);
        /** Whose regions to project into; null is the default atlas. @type {Readonly<import('./anatomy/region-atlas.js').RegionAtlas>|null} */
        this.regionAtlas = null;
    }

    setProjector(fn) {
        this.customProjector = fn;
    }

    project(activation, layerIndex = 0, totalLayers = 1) {
        if (this.customProjector) {
            return this.customProjector(activation, layerIndex, totalLayers);
        }
        return this.defaultProject(activation, layerIndex, totalLayers);
    }

    defaultProject(activation, layerIndex, totalLayers) {
        const VOXEL_DIM = this.voxelDim; // [Field Resolution] was a module const 32
        const VOXEL_COUNT = voxelCountFor(VOXEL_DIM);
        // Normalize activation to Float32Array
        let flat;
        if (activation instanceof Float32Array) {
            flat = activation;
        } else if (Array.isArray(activation)) {
            flat = new Float32Array(activation);
        } else if (activation && typeof activation.length === 'number') {
            flat = new Float32Array(activation);
        } else {
            console.warn('[SynaptiX] Invalid activation type for projection');
            return new Float32Array(VOXEL_COUNT);
        }

        // Clamp and normalize activation values
        let minVal = Infinity, maxVal = -Infinity;
        for (let i = 0; i < flat.length; i++) {
            const v = flat[i];
            if (v < minVal) minVal = v;
            if (v > maxVal) maxVal = v;
        }
        const range = maxVal - minVal || 1.0;
        const normalized = new Float32Array(flat.length);
        for (let i = 0; i < flat.length; i++) {
            normalized[i] = Math.max(0.0, Math.min(1.0, (flat[i] - minVal) / range));
        }

        // Determine target region based on layer depth
        const depthRatio = totalLayers > 1 ? layerIndex / (totalLayers - 1) : 0.5;
        const region = DEPTH_REGIONS[Math.min(DEPTH_REGIONS.length - 1, Math.floor(depthRatio * DEPTH_REGIONS.length))];
        const { left, right } = regionShapes(this.regionAtlas ?? defaultRegionAtlas(VOXEL_DIM))[region];
        const result = new Float32Array(VOXEL_COUNT);

        // Fill volume: interpolate normalized activations across the target region
        // Strategy: treat activation as a 1D signal, map it onto spatial coordinates
        // within the anatomically-appropriate region via a space-filling approach.
        let idx = 0;
        for (let z = 0; z < VOXEL_DIM; z++) {
            const wz = (z / VOXEL_DIM) * 2.0 - 1.0;
            for (let y = 0; y < VOXEL_DIM; y++) {
                const wy = (y / VOXEL_DIM) * 2.0 - 1.0;
                for (let x = 0; x < VOXEL_DIM; x++) {
                    const wx = (x / VOXEL_DIM) * 2.0 - 1.0;

                    const p = [wx, wy, wz];
                    const weight = Math.max(regionWeight(left, p), regionWeight(right, p));

                    // Sample from normalized activation using a deterministic hash of position
                    const hash = Math.abs(
                        Math.sin(x * 12.9898 + y * 78.233 + z * 37.719) * 43758.5453
                    ) % 1.0;
                    const actIdx = Math.floor(hash * normalized.length);
                    const actVal = normalized[actIdx];

                    result[idx++] = actVal * weight;
                }
            }
        }
        return result;
    }
}

export class SynaptiXEngine {
    constructor(renderer) {
        this.renderer = renderer;
        this.currentPattern = null;
        // [Field Resolution] Phantoms and projections are generated at the
        // renderer's live resolution, not a hardcoded 32³. `voxelDim` is a
        // getter so a setVoxelDim() on the renderer is picked up without the
        // engine having to be told about it.
        this.projector = new AITensorProjector(this.voxelDim);
        this.fusionParticlesEnabled = true;
        this.frameSequence = [];       // Partner Float32Array frames
        this.avatarFrameSequence = []; // Optional paired avatar-A phantom frames
        this.frameIndex = 0;
        this.isPlayingFrames = false;
        this.framePlaybackRate = 4;    // frames per second
        this.lastFrameTime = 0;
        this.liveCallback = null;      // External live source callback
        this.layerCount = 1;
        this.lastSourceInfo = 'No partner tensor loaded';
        this.partnerSourceType = 'none';
        this.partnerSocket = null;
        this.couplingModel = new SynaptiXCouplingModel({ windowSeconds: 2, sampleRate: 10 });
        /** @type {{empathyPulse: {region: string, intensity: number, startedAt: number, endsAt: number}|null, divergenceStorm: {intensity: number, startedAt: number, endsAt: number}|null}} */
        this.effects = { empathyPulse: null, divergenceStorm: null };
        /** @type {import('./telemetry/field-stats.js').FieldStats|null} */
        this._lastFieldSample = null;
        /** @type {{resonance: number, humanEnergy: number, aiEnergy: number, avatarAEnergy: number, partnerEnergy: number, globalCoupling: number, regions: Record<string, number>}} */
        this.resonanceStats = {        // Computed each update
            resonance: 0.0,
            humanEnergy: 0.0,
            aiEnergy: 0.0,
            avatarAEnergy: 0.0,
            partnerEnergy: 0.0,
            globalCoupling: 0.0,
            regions: Object.fromEntries(SYNAPTIX_REGIONS.map((name) => [name, 0]))
        };
    }

    /**
     * [Field Resolution] The resolution every phantom, projection and incoming
     * partner frame is validated against — the renderer's live `voxelDim`,
     * read through rather than copied, so `renderer.setVoxelDim()` needs no
     * corresponding call here.
     * @returns {number}
     */
    get voxelDim() {
        return normalizeVoxelDim(this.renderer?.voxelDim);
    }

    /** The renderer's region atlas, which phantoms and projections are placed by. */
    get regionAtlas() {
        return this.renderer?.getRegionAtlas?.() ?? defaultRegionAtlas(this.voxelDim);
    }

    /** @param {any} activation @param {number} layerIndex @param {number} totalLayers */
    _project(activation, layerIndex, totalLayers) {
        this.projector.voxelDim = this.voxelDim;
        this.projector.regionAtlas = this.regionAtlas;
        return this.projector.project(activation, layerIndex, totalLayers);
    }

    /**
     * Which voxels a phantom may light up: the atlas's own, as the statistics count them.
     * @param {string} region
     * @returns {(index: number) => boolean}
     */
    _inRegion(region) {
        const { labels, regions } = this.regionAtlas;
        const inside = regions.map((row) => ZONE_REGIONS[row.zone] === region);
        return (index) => inside[labels[index]];
    }

    setPartnerTensorData(data, sourceType = this.partnerSourceType || 'external') {
        const VOXEL_DIM = this.voxelDim; // [Field Resolution] was a module const 32
        const VOXEL_COUNT = voxelCountFor(VOXEL_DIM);
        if (data.length !== VOXEL_COUNT) {
            console.warn(`[SynaptiX] Tensor size mismatch: expected ${VOXEL_COUNT}, got ${data.length}`);
            return false;
        }
        this.renderer.setPartnerTensorData(data);
        this.partnerSourceType = sourceType;
        return true;
    }

    // Deprecated compatibility alias.
    setTensorData(data) {
        return this.setPartnerTensorData(data, 'legacy-ai');
    }

    async loadTensorFile(file) {
        const ext = file.name.split('.').pop().toLowerCase();
        let payload;
        if (ext === 'npy') {
            payload = await this.loadNPY(file);
        } else if (ext === 'bin') {
            payload = await this.loadBinary(file);
        } else if (ext === 'csv') {
            payload = await this.loadCSV(file);
        } else {
            // The import UI turns this into a designed message (main-synaptix-integration.js).
            throw new Error(`"${file.name}" is not a supported tensor format: use .npy, .bin or .csv.`);
        }
        if (payload.frames) {
            this.loadFrameSequence(payload.frames);
            if (this.frameSequence.length > 0) {
                this.scrubToFrame(0);
            }
            this.lastSourceInfo = `Sequence loaded: ${file.name} (${this.frameSequence.length} frames)`;
            console.log(`[SynaptiX] Loaded frame sequence from file (${this.frameSequence.length} frames)`);
            return;
        }
        this.setPartnerTensorData(payload.tensor, 'file');
        this.layerCount = payload.layerCount || 1;
        this.lastSourceInfo = payload.projected
            ? `Projected activations: ${file.name} (${payload.sourceLength} values → ${this.voxelDim}^3)`
            : `Tensor loaded: ${file.name}`;
        console.log('[SynaptiX] Partner tensor loaded from file');
    }

    async loadBinary(file) {
        return this._parseTensorPayload(await readBinTensor(file));
    }

    async loadNPY(file) {
        return this._parseTensorPayload(await readNpyTensor(file));
    }

    async loadCSV(file) {
        return this._parseTensorPayload(await readCsvValues(file));
    }

    // [SynaptiX] Project an external activation tensor into the voxelDim³ volume
    projectActivation(activation, layerIndex = 0, totalLayers = 1) {
        const projected = this._project(activation, layerIndex, totalLayers);
        this.layerCount = Math.max(1, totalLayers);
        this.lastSourceInfo = `Projected external activation (${layerIndex + 1}/${this.layerCount})`;
        this.setPartnerTensorData(projected, 'ai-projection');
    }

    setProjector(fn) {
        this.projector.setProjector(fn);
    }

    // ── Frame Sequence Playback (token-level LLM trace) ──

    loadFrameSequence(frames) {
        const VOXEL_DIM = this.voxelDim; // [Field Resolution] was a module const 32
        const VOXEL_COUNT = voxelCountFor(VOXEL_DIM);
        // frames: Array<Float32Array> or Array<Array<number>>
        this.frameSequence = frames.map(f => {
            if (f instanceof Float32Array) return f;
            return new Float32Array(f);
        }).filter(f => f.length === VOXEL_COUNT);
        this.frameIndex = 0;
        this.avatarFrameSequence = [];
        this.isPlayingFrames = false;
        this.layerCount = this.frameSequence.length > 0 ? this.frameSequence.length : 1;
        console.log(`[SynaptiX] Loaded ${this.frameSequence.length} frames`);
    }

    playFrames(rate = 4) {
        this.isPlayingFrames = true;
        this.framePlaybackRate = rate;
        this.lastFrameTime = performance.now();
    }

    pauseFrames() {
        this.isPlayingFrames = false;
    }

    scrubToFrame(index) {
        if (this.frameSequence.length === 0) return;
        this.frameIndex = Math.max(0, Math.min(this.frameSequence.length - 1, Math.floor(index)));
        this.setPartnerTensorData(fitField(this.frameSequence[this.frameIndex], this.voxelDim), this.avatarFrameSequence.length ? 'paired-phantom' : 'sequence');
        if (this.avatarFrameSequence[this.frameIndex]) {
            this.renderer.tensorPlaybackMode = true;
            this.renderer.setVoxelData(fitField(this.avatarFrameSequence[this.frameIndex], this.voxelDim));
        }
    }

    update(timestamp) {
        // Frame auto-advance
        if (this.isPlayingFrames && this.frameSequence.length > 0) {
            const dt = (timestamp - this.lastFrameTime) / 1000;
            const frameDelta = dt * this.framePlaybackRate;
            if (frameDelta >= 1.0) {
                this.frameIndex = (this.frameIndex + Math.floor(frameDelta)) % this.frameSequence.length;
                this.scrubToFrame(this.frameIndex);
                this.lastFrameTime = timestamp;
            }
        }

        // Live callback polling skeleton
        if (this.liveCallback) {
            const liveData = this.liveCallback();
            if (liveData) {
                this.setPartnerTensorData(liveData, 'callback');
            }
        }

        if ((this.renderer?.params?.style || 0) >= 4.0) {
            const stats = this._observeField();
            this._updateEffects(timestamp);
            this.renderer?.setSynaptiXCoupling?.({
                ...stats,
                enabled: this.couplingModel.enabled,
                strength: this.couplingModel.strength,
                empathyPulse: this.effects.empathyPulse,
                divergenceStorm: this.effects.divergenceStorm,
            });
        }
    }

    setLiveCallback(callback) {
        this.liveCallback = callback;
        this.lastSourceInfo = callback ? 'Live callback source connected' : 'Live callback source disconnected';
    }

    setCouplingConfig(options = {}) {
        this.couplingModel.configure(options);
        if (options.windowSeconds !== undefined) {
            this.renderer.setParams({ couplingWindowSeconds: this.couplingModel.windowSeconds });
        }
        if (options.strength !== undefined) {
            this.renderer.setParams({ couplingStrength: this.couplingModel.strength });
        }
        return this.getCouplingState();
    }

    triggerEmpathyPulse({ region = 'frontal', intensity = 1, duration = 1.5 } = {}) {
        const safeRegion = SYNAPTIX_REGIONS.includes(region) ? region : 'frontal';
        const now = performance.now();
        this.effects.empathyPulse = {
            region: safeRegion,
            intensity: Math.max(0, Math.min(1, Number(intensity) || 0)),
            startedAt: now,
            endsAt: now + Math.max(0.1, Number(duration) || 1.5) * 1000,
        };
    }

    triggerDivergenceStorm({ intensity = 1, duration = 2 } = {}) {
        const now = performance.now();
        this.effects.divergenceStorm = {
            intensity: Math.max(0, Math.min(1, Number(intensity) || 0)),
            startedAt: now,
            endsAt: now + Math.max(0.1, Number(duration) || 2) * 1000,
        };
    }

    connectPartnerWebSocket(url, { WebSocketImpl = globalThis.WebSocket } = {}) {
        const VOXEL_DIM = this.voxelDim; // [Field Resolution] was a module const 32
        const VOXEL_COUNT = voxelCountFor(VOXEL_DIM);
        this.disconnectPartnerWebSocket();
        if (!WebSocketImpl) throw new Error('WebSocket is unavailable');
        const socket = new WebSocketImpl(url);
        this.partnerSocket = socket;
        socket.binaryType = 'arraybuffer';
        socket.onopen = () => {
            this.partnerSourceType = 'websocket';
            this.lastSourceInfo = `Partner WebSocket connected: ${url}`;
        };
        socket.onmessage = (event) => {
            if (!(event.data instanceof ArrayBuffer) || event.data.byteLength !== VOXEL_COUNT * 4) {
                console.warn(`[SynaptiX] Ignored partner WebSocket frame: expected ${VOXEL_COUNT * 4} bytes`);
                return;
            }
            this.setPartnerTensorData(new Float32Array(event.data), 'websocket');
        };
        socket.onerror = () => {
            this.lastSourceInfo = `Partner WebSocket error: ${url}`;
        };
        socket.onclose = () => {
            if (this.partnerSocket === socket) this.partnerSocket = null;
            this.lastSourceInfo = 'Partner WebSocket disconnected; showing last frame';
        };
        return socket;
    }

    disconnectPartnerWebSocket() {
        const socket = this.partnerSocket;
        this.partnerSocket = null;
        if (socket && socket.readyState < 2) socket.close();
    }

    getCouplingState() {
        return {
            enabled: this.couplingModel.enabled,
            strength: this.couplingModel.strength,
            windowSeconds: this.couplingModel.windowSeconds,
            ...this.couplingModel.stats,
        };
    }

    // ── Resonance Stats ──

    /** The human/AI readouts, from the renderer's newest field statistics. */
    computeResonanceStats() {
        if ((this.renderer?.params?.style || 0) >= 4.0) this._observeField();
        return this.resonanceStats;
    }

    /** Feed the newest field sample to the coupling model. Several callers a frame are fine. */
    _observeField() {
        const sample = this.renderer?.getFieldStats?.();
        if (sample && sample !== this._lastFieldSample) {
            this._lastFieldSample = sample;
            /** @param {'human'|'ai'} field */
            const means = (field) => Object.fromEntries(SYNAPTIX_REGIONS.map((name) => [name, sample.regions[name][field].mean]));
            this._syncResonanceStats(this.couplingModel.update(sample.time, means('human'), means('ai')));
        }
        return this.couplingModel.stats;
    }

    _syncResonanceStats(stats) {
        this.resonanceStats = {
            resonance: stats.globalCoupling * 100,
            humanEnergy: stats.avatarAEnergy,
            aiEnergy: stats.partnerEnergy,
            avatarAEnergy: stats.avatarAEnergy,
            partnerEnergy: stats.partnerEnergy,
            globalCoupling: stats.globalCoupling,
            regions: { ...stats.regions },
        };
        return this.resonanceStats;
    }

    _updateEffects(timestamp) {
        for (const key of ['empathyPulse', 'divergenceStorm']) {
            const effect = this.effects[key];
            if (effect && timestamp >= effect.endsAt) this.effects[key] = null;
        }
    }

    // ── Preset Patterns ──

    generatePattern(patternId) {
        const data = this.createPatternData(patternId);
        if (!data) return;
        this.setPartnerTensorData(data, 'phantom');
        this.currentPattern = patternId;
        console.log(`[SynaptiX] Generated pattern: ${patternId}`);
    }

    createPatternData(patternId) {
        const VOXEL_DIM = this.voxelDim; // [Field Resolution] was a module const 32
        const VOXEL_COUNT = voxelCountFor(VOXEL_DIM);
        const data = new Float32Array(VOXEL_COUNT);
        switch (patternId) {
            case 'attention-frontal':
                this._fillAttentionFrontal(data);
                break;
            case 'attention-occipital':
                this._fillAttentionOccipital(data);
                break;
            case 'attention-temporal':
                this._fillAttentionTemporal(data);
                break;
            case 'gradient-explode':
                this._fillGradientExplode(data);
                break;
            case 'embedding-space':
                this._fillEmbeddingSpace(data);
                break;
            case 'aligned-prefrontal':
                this._fillAlignedPrefrontal(data);
                break;
            case 'hallucination-spike':
                this._fillHallucinationSpike(data);
                break;
            case 'visual-mismatch':
                this._fillVisualMismatch(data);
                break;
            case 'full-resonance':
                this._fillFullResonance(data);
                break;
            default:
                return null;
        }
        return data;
    }

    generatePhantomFrames(sequenceId = 'resonance') {
        const sequences = {
            resonance: [
                'attention-occipital',
                'visual-mismatch',
                'aligned-prefrontal',
                'full-resonance'
            ],
            hallucination: [
                'attention-occipital',
                'hallucination-spike',
                'visual-mismatch',
                'hallucination-spike'
            ]
        };
        const patternIds = sequences[sequenceId] || sequences.resonance;
        const frames = patternIds
            .map((patternId) => this.createPatternData(patternId))
            .filter(Boolean);
        this.loadFrameSequence(frames);
        if (frames.length > 0) {
            this.scrubToFrame(0);
        }
        this.lastSourceInfo = `Built-in phantom sequence: ${sequenceId} (${frames.length} frames)`;
        return frames.length;
    }

    generatePairedPhantomFrames(sequenceId = 'social-coupling') {
        const avatarPatterns = sequenceId === 'social-coupling'
            ? ['attention-occipital', 'attention-temporal', 'aligned-prefrontal', 'visual-mismatch', 'full-resonance', 'aligned-prefrontal']
            : ['attention-frontal', 'attention-occipital', 'visual-mismatch', 'full-resonance'];
        const avatarFrames = avatarPatterns.map((id) => this.createPatternData(id)).filter((frame) => frame !== null);
        const partnerFrames = avatarFrames.map((frame, frameIndex) => {
            const partner = new Float32Array(frame.length);
            const divergent = frameIndex === Math.max(1, avatarFrames.length - 3);
            for (let i = 0; i < frame.length; i++) {
                const noise = ((i * 1103515245 + frameIndex * 12345) >>> 16 & 255) / 255;
                partner[i] = divergent
                    ? Math.max(0, Math.min(1, (1 - frame[i]) * 0.55 + noise * 0.25))
                    : Math.max(0, Math.min(1, frame[i] * 0.9 + noise * 0.04));
            }
            return partner;
        });
        this.loadFrameSequence(partnerFrames);
        this.avatarFrameSequence = avatarFrames;
        this.couplingModel.reset();
        // As if the frames had just played, so the live samples continue the window.
        const now = this.renderer?.simClock?.time ?? 0;
        const atlas = this.regionAtlas;
        for (let i = 0; i < partnerFrames.length; i++) {
            const time = now - (partnerFrames.length - i) / this.couplingModel.sampleRate;
            this.couplingModel.update(time, regionMeans(avatarFrames[i], atlas), regionMeans(partnerFrames[i], atlas));
        }
        this._syncResonanceStats(this.couplingModel.stats);
        this.scrubToFrame(0);
        this.partnerSourceType = 'paired-phantom';
        this.currentPattern = `paired:${sequenceId}`;
        this.lastSourceInfo = `Paired phantom sequence: ${sequenceId} (${partnerFrames.length} frames)`;
        return partnerFrames.length;
    }

    _parseTensorPayload(floatArray) {
        const VOXEL_DIM = this.voxelDim; // [Field Resolution] was a module const 32
        const VOXEL_COUNT = voxelCountFor(VOXEL_DIM);
        if (floatArray.length === VOXEL_COUNT) {
            return { tensor: floatArray, layerCount: 1, projected: false, sourceLength: floatArray.length };
        }

        if (floatArray.length > VOXEL_COUNT && floatArray.length % VOXEL_COUNT === 0) {
            const frameCount = floatArray.length / VOXEL_COUNT;
            const frames = new Array(frameCount);
            for (let i = 0; i < frameCount; i++) {
                const start = i * VOXEL_COUNT;
                frames[i] = floatArray.slice(start, start + VOXEL_COUNT);
            }
            return { frames };
        }

        const projected = this._project(floatArray, 0, 1);
        console.warn(`[SynaptiX] Projected non-${this.voxelDim}^3 tensor payload of size ${floatArray.length} into ${this.voxelDim}^3 brain volume`);
        return {
            tensor: projected,
            layerCount: 1,
            projected: true,
            sourceLength: floatArray.length
        };
    }

    // ── Original Patterns ──

    _fillAttentionFrontal(data) {
        const VOXEL_DIM = this.voxelDim; // [Field Resolution] was a module const 32
        const inside = this._inRegion('frontal');
        let idx = 0;
        for (let z = 0; z < VOXEL_DIM; z++) {
            for (let y = 0; y < VOXEL_DIM; y++) {
                for (let x = 0; x < VOXEL_DIM; x++) {
                    const wx = (x / VOXEL_DIM) * 2.0 - 1.0;
                    const wy = (y / VOXEL_DIM) * 2.0 - 1.0;
                    const wz = (z / VOXEL_DIM) * 2.0 - 1.0;
                    let val = 0.0;
                    if (inside(idx)) {
                        const d = Math.sqrt(wx*wx + wy*wy + (wz-0.8)*(wz-0.8));
                        val = Math.exp(-d * d * 4.0) * (0.7 + 0.3 * Math.sin(x * 3.7 + y * 2.3));
                    }
                    data[idx++] = Math.min(1.0, val);
                }
            }
        }
    }

    _fillAttentionOccipital(data) {
        const VOXEL_DIM = this.voxelDim; // [Field Resolution] was a module const 32
        const inside = this._inRegion('occipital');
        let idx = 0;
        for (let z = 0; z < VOXEL_DIM; z++) {
            for (let y = 0; y < VOXEL_DIM; y++) {
                for (let x = 0; x < VOXEL_DIM; x++) {
                    const wx = (x / VOXEL_DIM) * 2.0 - 1.0;
                    const wy = (y / VOXEL_DIM) * 2.0 - 1.0;
                    const wz = (z / VOXEL_DIM) * 2.0 - 1.0;
                    let val = 0.0;
                    if (inside(idx)) {
                        const d = Math.sqrt(wx*wx + wy*wy + (wz+0.8)*(wz+0.8));
                        val = Math.exp(-d * d * 6.0) * (0.8 + 0.2 * Math.sin(x * 8.0 + z * 5.0));
                    }
                    data[idx++] = Math.min(1.0, val);
                }
            }
        }
    }

    _fillAttentionTemporal(data) {
        const VOXEL_DIM = this.voxelDim; // [Field Resolution] was a module const 32
        const inside = this._inRegion('temporal');
        let idx = 0;
        for (let z = 0; z < VOXEL_DIM; z++) {
            for (let y = 0; y < VOXEL_DIM; y++) {
                for (let x = 0; x < VOXEL_DIM; x++) {
                    const wx = (x / VOXEL_DIM) * 2.0 - 1.0;
                    const wy = (y / VOXEL_DIM) * 2.0 - 1.0;
                    const wz = (z / VOXEL_DIM) * 2.0 - 1.0;
                    let val = 0.0;
                    if (inside(idx)) {
                        const d = Math.sqrt((Math.abs(wx)-0.7)*(Math.abs(wx)-0.7) + wy*wy*0.5 + wz*wz*0.3);
                        val = Math.exp(-d * d * 3.0) * (0.6 + 0.4 * Math.sin(y * 2.0 + z * 4.0));
                    }
                    data[idx++] = Math.min(1.0, val);
                }
            }
        }
    }

    _fillGradientExplode(data) {
        const VOXEL_DIM = this.voxelDim; // [Field Resolution] was a module const 32
        let idx = 0;
        for (let z = 0; z < VOXEL_DIM; z++) {
            for (let y = 0; y < VOXEL_DIM; y++) {
                for (let x = 0; x < VOXEL_DIM; x++) {
                    const wx = (x / VOXEL_DIM) * 2.0 - 1.0;
                    const wy = (y / VOXEL_DIM) * 2.0 - 1.0;
                    const wz = (z / VOXEL_DIM) * 2.0 - 1.0;
                    const r = Math.sqrt(wx*wx + wy*wy + wz*wz);
                    const noise = Math.sin(x * 7.3) * Math.cos(y * 5.1) * Math.sin(z * 9.7);
                    const val = Math.exp(-r * r * 1.5) * (0.5 + 0.5 * noise);
                    data[idx++] = Math.min(1.0, Math.max(0.0, val));
                }
            }
        }
    }

    _fillEmbeddingSpace(data) {
        const VOXEL_DIM = this.voxelDim; // [Field Resolution] was a module const 32
        let idx = 0;
        for (let z = 0; z < VOXEL_DIM; z++) {
            for (let y = 0; y < VOXEL_DIM; y++) {
                for (let x = 0; x < VOXEL_DIM; x++) {
                    const wx = (x / VOXEL_DIM) * 2.0 - 1.0;
                    const wy = (y / VOXEL_DIM) * 2.0 - 1.0;
                    const wz = (z / VOXEL_DIM) * 2.0 - 1.0;
                    const val = 0.5 + 0.5 * Math.sin(wx * 3.0) * Math.cos(wy * 2.5) * Math.sin(wz * 4.0);
                    data[idx++] = Math.min(1.0, Math.max(0.0, val * 0.8));
                }
            }
        }
    }

    // ── [NEW] Narrative Presets ──

    _fillAlignedPrefrontal(data) {
        const VOXEL_DIM = this.voxelDim; // [Field Resolution] was a module const 32
        // Human and AI agree: strong, clean frontal lobe activation
        const inside = this._inRegion('frontal');
        let idx = 0;
        for (let z = 0; z < VOXEL_DIM; z++) {
            for (let y = 0; y < VOXEL_DIM; y++) {
                for (let x = 0; x < VOXEL_DIM; x++) {
                    const wx = (x / VOXEL_DIM) * 2.0 - 1.0;
                    const wy = (y / VOXEL_DIM) * 2.0 - 1.0;
                    const wz = (z / VOXEL_DIM) * 2.0 - 1.0;
                    let val = 0.0;
                    if (inside(idx)) {
                        const d = Math.sqrt(wx*wx + (wy-0.2)*(wy-0.2) + (wz-0.7)*(wz-0.7));
                        val = Math.exp(-d * d * 5.0) * 0.95;
                    }
                    data[idx++] = val;
                }
            }
        }
    }

    _fillHallucinationSpike(data) {
        const VOXEL_DIM = this.voxelDim; // [Field Resolution] was a module const 32
        // Chaotic high-frequency spikes = confabulation signature
        let idx = 0;
        for (let z = 0; z < VOXEL_DIM; z++) {
            for (let y = 0; y < VOXEL_DIM; y++) {
                for (let x = 0; x < VOXEL_DIM; x++) {
                    const wx = (x / VOXEL_DIM) * 2.0 - 1.0;
                    const wy = (y / VOXEL_DIM) * 2.0 - 1.0;
                    const wz = (z / VOXEL_DIM) * 2.0 - 1.0;
                    const noise = Math.sin(x * 13.7) * Math.cos(y * 9.3) * Math.sin(z * 17.1);
                    const r = Math.sqrt(wx*wx + wy*wy + wz*wz);
                    const val = Math.exp(-r * r * 0.8) * (0.3 + 0.7 * noise * noise);
                    data[idx++] = Math.min(1.0, Math.max(0.0, val));
                }
            }
        }
    }

    _fillVisualMismatch(data) {
        const VOXEL_DIM = this.voxelDim; // [Field Resolution] was a module const 32
        // Occipital strong, but with phase-inverted interference pattern
        const inside = this._inRegion('occipital');
        let idx = 0;
        for (let z = 0; z < VOXEL_DIM; z++) {
            for (let y = 0; y < VOXEL_DIM; y++) {
                for (let x = 0; x < VOXEL_DIM; x++) {
                    const wx = (x / VOXEL_DIM) * 2.0 - 1.0;
                    const wy = (y / VOXEL_DIM) * 2.0 - 1.0;
                    const wz = (z / VOXEL_DIM) * 2.0 - 1.0;
                    let val = 0.0;
                    if (inside(idx)) {
                        const d = Math.sqrt(wx*wx + wy*wy + (wz+0.7)*(wz+0.7));
                        const envelope = Math.exp(-d * d * 4.0);
                        const interference = Math.sin(x * 6.0) * Math.cos(y * 6.0) * Math.sin(z * 6.0);
                        val = envelope * (0.5 + 0.5 * interference);
                    }
                    data[idx++] = Math.min(1.0, Math.max(0.0, val));
                }
            }
        }
    }

    _fillFullResonance(data) {
        const VOXEL_DIM = this.voxelDim; // [Field Resolution] was a module const 32
        // Broad, smooth activation across the whole brain = perfect alignment
        let idx = 0;
        for (let z = 0; z < VOXEL_DIM; z++) {
            for (let y = 0; y < VOXEL_DIM; y++) {
                for (let x = 0; x < VOXEL_DIM; x++) {
                    const wx = (x / VOXEL_DIM) * 2.0 - 1.0;
                    const wy = (y / VOXEL_DIM) * 2.0 - 1.0;
                    const wz = (z / VOXEL_DIM) * 2.0 - 1.0;
                    const r = Math.sqrt(wx*wx + wy*wy + wz*wz);
                    const val = Math.exp(-r * r * 2.0) * 0.85;
                    data[idx++] = val;
                }
            }
        }
    }
}
