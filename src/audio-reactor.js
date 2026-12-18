// @ts-nocheck — checkJs backlog; see the comment in jsconfig.json before removing.
// audio-reactor.js
// Handles Web Audio API integration for reactive brain visualization
import { showToast, describeMediaError } from './ui/toast.js';
export class AudioReactor {
    constructor() {
        this.audioContext = null;
        this.analyser = null;
        this.dataArray = null;
        this.source = null;
        this.isActive = false;
        this.stream = null;

        // Configuration
        this.fftSize = 512;
        this.smoothingTimeConstant = 0.8;

        // Raw Analysis State
        this.rawBass = 0;
        this.rawMid = 0;
        this.rawTreble = 0;
        this.rawVolume = 0;

        // Central Reactivity Bus (Normalized + Smoothed Features)
        this.features = {
            bass: 0,
            energy: 0,
            brightness: 0,
            onset: 0
        };

        // Onset / Beat Detection
        this.previousEnergy = 0;
        this.lastBeatTime = 0;

        // Synthesis Control
        this.activeOscillators = new Map(); // frequency -> OscillatorNode
    }

    async start() {
        if (this.isActive) return;
        try {
            const AudioContext = window.AudioContext || window.webkitAudioContext;
            this.audioContext = new AudioContext();

            this.stream = await navigator.mediaDevices.getUserMedia({ audio: true });

            this.analyser = this.audioContext.createAnalyser();
            this.analyser.fftSize = this.fftSize;
            this.analyser.smoothingTimeConstant = this.smoothingTimeConstant;

            this.source = this.audioContext.createMediaStreamSource(this.stream);
            this.source.connect(this.analyser);

            const bufferLength = this.analyser.frequencyBinCount;
            this.dataArray = new Uint8Array(bufferLength);

            this.isActive = true;
            console.log("[AudioReactor] Started listening to microphone.");
        } catch (error) {
            console.warn("[AudioReactor] Failed to start audio:", error);
            showToast({ kind: 'error', reason: 'microphone', title: 'Audio reactivity is off', message: describeMediaError(error, 'microphone') });
            this.isActive = false;
            try { this.audioContext?.close(); } catch { /* already closed */ }
            this.audioContext = null;
        }
    }

    stop() {
        if (!this.isActive) return;

        if (this.source) {
            this.source.disconnect();
            this.source = null;
        }
        if (this.stream) {
            this.stream.getTracks().forEach(track => track.stop());
            this.stream = null;
        }
        if (this.audioContext) {
            this.audioContext.close();
            this.audioContext = null;
        }

        this.isActive = false;
        console.log("[AudioReactor] Stopped.");
    }

    // --- Interactive Synthesis Control Layout ---
    playTone(frequency) {
        try {
            if (!this.audioContext) {
                const AudioContext = window.AudioContext || window.webkitAudioContext;
                this.audioContext = new AudioContext();
            }

            // Ensure analyser exists for visual reaction
            if (!this.analyser) {
                this.analyser = this.audioContext.createAnalyser();
                this.analyser.fftSize = this.fftSize;
                this.analyser.smoothingTimeConstant = this.smoothingTimeConstant;
                const bufferLength = this.analyser.frequencyBinCount;
                this.dataArray = new Uint8Array(bufferLength);
                // In synth mode, we might not have a microphone stream, so mark active
                this.isActive = true;
            }

            if (this.audioContext.state === 'suspended') {
                this.audioContext.resume();
            }

            if (this.activeOscillators.has(frequency)) return;

            const osc = this.audioContext.createOscillator();
            const gainNode = this.audioContext.createGain();

            osc.type = 'sawtooth';
            osc.frequency.setValueAtTime(frequency, this.audioContext.currentTime);

            gainNode.gain.setValueAtTime(0, this.audioContext.currentTime);
            gainNode.gain.linearRampToValueAtTime(0.3, this.audioContext.currentTime + 0.05);

            osc.connect(gainNode);
            gainNode.connect(this.analyser);
            gainNode.connect(this.audioContext.destination);

            osc.start();
            this.activeOscillators.set(frequency, { osc, gainNode });
        } catch (e) {
            console.warn('[AudioReactor] Failed to play tone:', e);
        }
    }

    stopTone(frequency) {
        try {
            if (!this.activeOscillators.has(frequency)) return;

            const { osc, gainNode } = this.activeOscillators.get(frequency);

            gainNode.gain.cancelScheduledValues(this.audioContext.currentTime);
            gainNode.gain.setValueAtTime(gainNode.gain.value, this.audioContext.currentTime);
            gainNode.gain.linearRampToValueAtTime(0, this.audioContext.currentTime + 0.1);

            osc.stop(this.audioContext.currentTime + 0.1);
            this.activeOscillators.delete(frequency);
        } catch (e) {
            console.warn('[AudioReactor] Failed to stop tone:', e);
        }
    }

    getFeatures() {
        return this.features;
    }

    update(renderer, player) {
        if (!this.isActive || !this.analyser) return;

        // Get Frequency Data
        this.analyser.getByteFrequencyData(this.dataArray);

        const bufferLength = this.analyser.frequencyBinCount;
        let bassSum = 0, midSum = 0, trebleSum = 0;

        const bassRange = Math.floor(bufferLength * 0.1);
        const midRange = Math.floor(bufferLength * 0.5);

        for (let i = 0; i < bufferLength; i++) {
            const val = this.dataArray[i] / 255.0;
            if (i < bassRange) {
                bassSum += val;
            } else if (i < midRange) {
                midSum += val;
            } else {
                trebleSum += val;
            }
        }

        this.rawBass = bassSum / bassRange;
        this.rawMid = midSum / (midRange - bassRange);
        this.rawTreble = trebleSum / (bufferLength - midRange);
        this.rawVolume = (this.rawBass + this.rawMid + this.rawTreble) / 3;

        // --- CENTRAL REACTIVITY BUS (Smoothed) ---
        const SMOOTHING = 0.2;

        this.features.bass = this.features.bass + (this.rawBass - this.features.bass) * SMOOTHING;
        this.features.energy = this.features.energy + (this.rawVolume - this.features.energy) * SMOOTHING;

        const rawBrightness = this.rawVolume > 0 ? (this.rawTreble / this.rawVolume) * 0.5 : 0;
        this.features.brightness = this.features.brightness + (Math.min(1.0, rawBrightness) - this.features.brightness) * SMOOTHING;

        // Onset Detection
        const energyDelta = this.rawVolume - this.previousEnergy;
        const rawOnset = energyDelta > 0.05 ? energyDelta * 5.0 : 0;

        if (rawOnset > this.features.onset) {
            this.features.onset = Math.min(1.0, rawOnset);
        } else {
            this.features.onset += (0 - this.features.onset) * 0.15; // Fast decay
        }

        this.previousEnergy = this.rawVolume;
    }
}