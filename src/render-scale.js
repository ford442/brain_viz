// @ts-check
// src/render-scale.js
// [Render Scale] How many pixels the canvas gets, on both backends —
// docs/performance.md → Render resolution.
//
//   pixel ratio = min(devicePixelRatio, maxPixelRatio) × quality × governor
//
// Neither backend used to read devicePixelRatio (soft on every high-density
// screen), and WebGPU shrank the canvas by `cognitiveLoad`, a physics input. The
// governor reads measured frame times instead, and on 'auto' never goes below
// one pixel per CSS pixel: what the app drew before it knew about density.
import { DEFAULT_GPU_BUDGET_MS, DEFAULT_FRAME_INTERVAL_BUDGET_MS } from './clipmap/frame-budget.js';
import { clampCanvasSize } from './canvas-size.js';

/** Beyond 2× the eye gains little and the cost keeps growing with the square. */
export const DEFAULT_MAX_PIXEL_RATIO = 2;

/** 'auto' is 'high' with the governor on. */
export const RENDER_QUALITIES = Object.freeze({ auto: 1, high: 1, medium: 0.75, low: 0.5 });
/** @typedef {keyof typeof RENDER_QUALITIES} RenderQuality */

/** Governor factor per level; the ratio is floored at 1 whatever the level. */
const LEVELS = Object.freeze([1, 0.85, 0.7, 0.6, 0.5]);
/** Frames are averaged over a window this long. The field governor takes 8 s, so pixels give way first. */
const WINDOW_MS = 1000;
const MIN_FRAMES = 4;
/** Windows in a row before a step down / up. */
const WINDOWS_OVER = 2;
const WINDOWS_UNDER = 5;
/** The wait for a step up doubles, to this at most, when the last one had to be undone within as many windows. */
const MAX_WINDOWS_UNDER = 80;

export class RenderScale {
    constructor() {
        this.maxPixelRatio = DEFAULT_MAX_PIXEL_RATIO;
        /** @type {RenderQuality} */
        this.quality = 'auto';
        this.level = 0;
        /** Windows under budget to wait for before the next step up. */
        this._patience = WINDOWS_UNDER;
        /** Windows since the last step up. */
        this._sinceRaise = Infinity;
        this._ratio = 1;
        this._over = 0;
        this._under = 0;
        /** @type {{ at: number, last: number, frames: number, drawMs: number }|null} */
        this._window = null;
    }

    /** @param {RenderQuality} quality */
    setQuality(quality) {
        if (!Object.hasOwn(RENDER_QUALITIES, quality)) {
            throw new Error(`[Render Scale] quality must be one of ${Object.keys(RENDER_QUALITIES).join(', ')}; got ${String(quality)}`);
        }
        this.quality = quality;
        this.level = 0;
        this._patience = WINDOWS_UNDER;
        this._sinceRaise = Infinity;
        this._restart();
    }

    /** @param {number} devicePixelRatio */
    _target(devicePixelRatio) {
        const density = devicePixelRatio > 0 ? devicePixelRatio : 1;
        return Math.min(density, this.maxPixelRatio) * RENDER_QUALITIES[this.quality];
    }

    /**
     * Drawing-buffer pixels per CSS pixel.
     * @param {number} devicePixelRatio
     */
    pixelRatio(devicePixelRatio) {
        this._ratio = this._ratioAt(this.level, devicePixelRatio);
        return this._ratio;
    }

    /** @param {number} level @param {number} devicePixelRatio */
    _ratioAt(level, devicePixelRatio) {
        const target = this._target(devicePixelRatio);
        return this.quality === 'auto' ? Math.max(Math.min(1, target), target * LEVELS[level]) : target;
    }

    _restart() {
        this._window = null;
        this._over = 0;
        this._under = 0;
    }

    /**
     * Report one drawn frame.
     * @param {number} now ms
     * @param {number} devicePixelRatio
     * @param {{ drawMs?: number|null, cpuMs?: number }} [cost] GPU time of the
     *   render passes when it is measured; else what the frame spent on the CPU,
     *   which no pixel count can change.
     */
    observe(now, devicePixelRatio, { drawMs = null, cpuMs = 0 } = {}) {
        if (this.quality !== 'auto') return;
        const w = this._window;
        // Frames stop while the tab is hidden; that gap is not a slow frame.
        if (!w || now - w.last > 1000) {
            this._window = { at: now, last: now, frames: 0, drawMs: 0 };
            return;
        }
        w.drawMs += drawMs ?? Math.max(0, now - w.last - cpuMs);
        w.last = now;
        w.frames++;
        if (now - w.at < WINDOW_MS || w.frames < MIN_FRAMES) return;
        const interval = (now - w.at) / w.frames;
        const draw = w.drawMs / w.frames;
        this._window = { at: now, last: now, frames: 0, drawMs: 0 };
        this._sinceRaise++;

        const slow = interval > DEFAULT_FRAME_INTERVAL_BUDGET_MS;
        // Over budget because of the pixels, not the field or the CPU.
        this._over = slow && draw > DEFAULT_GPU_BUDGET_MS / 2 ? this._over + 1 : 0;
        const ratio = this._ratioAt(this.level, devicePixelRatio);
        if (this._over >= WINDOWS_OVER && this.level < LEVELS.length - 1 && this._ratioAt(this.level + 1, devicePixelRatio) < ratio) {
            this.level++;
            this._patience = this._sinceRaise <= this._patience ? Math.min(this._patience * 2, MAX_WINDOWS_UNDER) : WINDOWS_UNDER;
            this._sinceRaise = Infinity;
            this._restart();
            return;
        }
        if (this.level === 0) return;
        // Without a GPU time a vsync-bound interval hides the headroom: just try.
        const growth = (this._ratioAt(this.level - 1, devicePixelRatio) / ratio) ** 2;
        const fits = drawMs === null || draw * growth < DEFAULT_GPU_BUDGET_MS * 0.7;
        this._under = !slow && fits ? this._under + 1 : 0;
        if (this._under < this._patience) return;
        this._sinceRaise = 0;
        this.level--;
        this._restart();
    }

    getState() {
        return { quality: this.quality, maxPixelRatio: this.maxPixelRatio, pixelRatio: this._ratio, level: this.level };
    }
}

const displayDensity = () => globalThis.devicePixelRatio || 1;

/**
 * Drawing-buffer size for the canvas's current CSS size.
 * @param {RenderScale} renderScale
 * @param {{ clientWidth: number, clientHeight: number }} canvas
 * @param {number} maxDimension
 */
export function drawingBufferSize(renderScale, canvas, maxDimension) {
    const ratio = renderScale.pixelRatio(displayDensity());
    // Rounded, so a CSS size × 1.25 that is a whole number of pixels stays one.
    return clampCanvasSize(Math.round(canvas.clientWidth * ratio), Math.round(canvas.clientHeight * ratio), maxDimension);
}

/**
 * The render-resolution facade methods, the same on both backends.
 * @param {{ prototype: any }} Target
 */
export function applyRenderScaleMethods(Target) {
    /** @type {import('./renderer-contract.js').BrainRendererFacade['setRenderQuality']} */
    Target.prototype.setRenderQuality = function(quality) {
        this.renderScale.setQuality(quality);
    };

    /** @type {import('./renderer-contract.js').BrainRendererFacade['getRenderScaleState']} */
    Target.prototype.getRenderScaleState = function() {
        return this.renderScale.getState();
    };

    /**
     * Feed the governor the frame just drawn (see RenderScale#observe).
     * @param {{ drawMs?: number|null, cpuMs?: number }} cost
     */
    Target.prototype.observeRenderScale = function(cost) {
        this.renderScale.observe(performance.now(), displayDensity(), cost);
    };
}
