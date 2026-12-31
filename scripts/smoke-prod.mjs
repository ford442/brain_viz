#!/usr/bin/env node
// scripts/smoke-prod.mjs
// [Neuro-Weaver] Production smoke test: drives the BUILT app in a real browser
// and fails on anything a user would notice — a console error, an uncaught
// exception, a failed or 4xx/5xx request, a hidden-but-broken #error card, a
// page that is not cross-origin isolated, or (the one nothing else caught) a
// canvas that initialised and then drew nothing.
//
//   npm run smoke:prod                              # serves ./dist under /brain-viz/ (COOP/COEP) itself
//   npm run smoke:prod -- http://localhost:4173/brain-viz/
//   npm run smoke:prod -- https://test.1ink.us/brain-viz/
//   npm run smoke:prod -- <url> --legs webgl,unsupported --out smoke-out
//   npm run smoke:prod -- --cpu-throttle 4          # as on a machine 4× slower
//
// Nothing here may depend on how fast the machine draws. Wait for a condition
// (framesRendered, elapsedTime, a field value), never for a length of time, and
// where the number of frames matters, take the app off wall time and draw an exact
// number of them (window.__routineDebug.frames, src/frame-stepper.js).
//
// Legs (default: all five):
//   static       index.html is plain UTF-8, its entry script is served as JavaScript,
//                COOP/COEP and Content-Security-Policy headers are present, version.json
//                parses (no app code runs). Every leg fails on a policy violation.
//   webgl        ?renderer=webgl — the CI-supported backend; every flow runs.
//   webgpu       the primary renderer on SwiftShader. Prints SKIP only when no
//                adapter comes up (the app then falls back to WebGL2, which is the
//                designed behaviour); if an adapter comes up and the canvas is blank
//                or frames stop, it FAILS. --require-webgpu makes "no adapter" fail too.
//   unsupported  no navigator.gpu and no WebGL2: the designed #error card must show.
//   stalled      a renderer that initialised and then stops drawing (requestAnimationFrame
//                frozen after start-up): the render watchdog must replace the page with the card.
//
// Output (--out, default smoke-out/): smoke-report.json (every console message,
// page error, failed request and HTTP error, per leg, plus each step's result)
// and screenshots/<leg>/<step>.png. Exit 0 = pass, 1 = failure.
//
// What counts as a failure is deliberately blunt; the only exceptions are in
// scripts/smoke-prod.allowlist.json (checked in, each entry with a reason).
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { launchBrowser } from './lib/chromium.mjs';
import { ON_DEMAND } from './lib/on-demand.mjs';
import { serveDist } from './lib/serve-dist.mjs';
import { hideAllButCanvas } from './lib/hide-chrome.mjs';
import { analyzeFrame, changedFraction, decodePng, MIN_CHANGED_FRACTION } from './lib/pixels.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const ALL_LEGS = ['static', 'webgl', 'webgpu', 'unsupported', 'stalled'];

// ---------------------------------------------------------------------------
// Arguments
// ---------------------------------------------------------------------------
/** @param {string[]} argv */
function parseArgs(argv) {
    const opts = { url: '', legs: ALL_LEGS, out: join(ROOT, 'smoke-out'), requireWebgpu: false, expectSha: '', cpuThrottle: 1, help: false };
    for (let i = 0; i < argv.length; i++) {
        const a = argv[i];
        const value = () => {
            const v = argv[++i];
            if (v === undefined) throw new Error(`${a} needs a value`);
            return v;
        };
        if (a === '--legs') opts.legs = value().split(',').map((s) => s.trim()).filter(Boolean);
        else if (a === '--out') opts.out = resolve(value());
        else if (a === '--expect-sha') opts.expectSha = value();
        else if (a === '--require-webgpu') opts.requireWebgpu = true;
        else if (a === '--cpu-throttle') {
            opts.cpuThrottle = Number(value());
            if (!(opts.cpuThrottle >= 1)) throw new Error('--cpu-throttle needs a factor >= 1');
        }
        else if (a === '-h' || a === '--help') opts.help = true;
        else if (a.startsWith('-')) throw new Error(`unknown option ${a}`);
        else if (!opts.url) opts.url = a;
        else throw new Error(`unexpected argument ${a}`);
    }
    for (const leg of opts.legs) if (!ALL_LEGS.includes(leg)) throw new Error(`unknown leg "${leg}" (${ALL_LEGS.join(', ')})`);
    return opts;
}

// ---------------------------------------------------------------------------
// Allowlist (scripts/smoke-prod.allowlist.json)
// ---------------------------------------------------------------------------
/**
 * @typedef {Object} AllowEntry
 * @property {string[]} kinds   'console' | 'pageerror' | 'requestfailed' | 'http'
 * @property {string[]} legs    legs it applies to
 * @property {string} pattern   regular expression tested against the message / URL
 * @property {string} reason
 */
/** @returns {AllowEntry[]} */
function loadAllowlist() {
    return JSON.parse(readFileSync(join(ROOT, 'scripts', 'smoke-prod.allowlist.json'), 'utf8')).allow;
}

// ---------------------------------------------------------------------------
// One leg = one fresh browser context + page, with everything it emits recorded
// ---------------------------------------------------------------------------
/**
 * @typedef {{ kind: string, text: string, url?: string, allowed?: string }} Event
 * @typedef {{ name: string, ok: boolean, ms: number, detail?: string, skipped?: boolean }} Step
 */

class Leg {
    /** @param {string} name @param {import('playwright').Page} page @param {string} outDir @param {AllowEntry[]} allow @param {string} origin */
    constructor(name, page, outDir, allow, origin) {
        this.name = name;
        this.page = page;
        this.outDir = outDir;
        this.allow = allow;
        this.origin = origin;
        /** @type {Event[]} */ this.events = [];
        /** @type {{ status: number, method: string, url: string }[]} */ this.network = [];
        /** @type {Step[]} */ this.steps = [];
        /** @type {string[]} */ this.warnings = [];
        this.shotIndex = 0;
        /** @type {ReturnType<typeof decodePng>|null} */ this.lastFrame = null;
        mkdirSync(outDir, { recursive: true });

        page.on('console', (m) => {
            const type = m.type();
            if (type === 'error') this.record({ kind: 'console', text: m.text(), url: m.location().url });
            else if (type === 'warning') this.events.push({ kind: 'console-warning', text: m.text() });
        });
        page.on('pageerror', (e) => this.record({ kind: 'pageerror', text: String(e.stack || e.message || e) }));
        page.on('requestfailed', (r) => this.record({ kind: 'requestfailed', text: `${r.failure()?.errorText ?? 'failed'} ${r.method()} ${r.url()}`, url: r.url() }));
        page.on('response', (r) => {
            this.network.push({ status: r.status(), method: r.request().method(), url: r.url() });
            if (r.status() >= 400) this.record({ kind: 'http', text: `${r.status()} ${r.request().method()} ${r.url()}`, url: r.url() });
        });
    }

    /** @param {Event} ev */
    record(ev) {
        const entry = this.allow.find((a) => a.kinds.includes(ev.kind) && a.legs.includes(this.name) && new RegExp(a.pattern).test(ev.text));
        if (entry) ev.allowed = entry.reason;
        this.events.push(ev);
    }

    /** Failures recorded since `mark` (an index into events). */
    failuresSince(mark = 0) {
        return this.events.slice(mark).filter((e) => !e.kind.endsWith('-warning') && !e.allowed);
    }

    /**
     * Run a named step. A step fails if it throws or if it caused (or was
     * concurrent with) a console error / page error / failed request.
     * @param {string} name @param {() => Promise<string|void>} fn
     */
    async step(name, fn) {
        const mark = this.events.length;
        const t0 = Date.now();
        /** @type {Step} */
        const step = { name, ok: true, ms: 0 };
        try {
            const detail = await fn();
            if (detail) step.detail = detail;
            const bad = this.failuresSince(mark);
            if (bad.length) {
                step.ok = false;
                step.detail = `${bad.length} error(s) during step: ${bad.slice(0, 3).map((e) => `[${e.kind}] ${e.text.split('\n')[0]}`).join(' | ')}`;
            }
        } catch (err) {
            step.ok = false;
            step.detail = String(/** @type {Error} */ (err).message || err).split('\n')[0];
            await this.shot(`FAIL-${name}`).catch(() => {});
        }
        step.ms = Date.now() - t0;
        this.steps.push(step);
        console.log(`  ${step.ok ? 'ok  ' : 'FAIL'} ${this.name}/${name}${step.detail ? ` — ${step.detail}` : ''} (${step.ms} ms)`);
        return step.ok;
    }

    /** Record a skipped step (never a pass: it shows as SKIP in the report). */
    skip(name, reason) {
        this.steps.push({ name, ok: true, ms: 0, skipped: true, detail: reason });
        console.log(`  SKIP ${this.name}/${name} — ${reason}`);
    }

    /** Screenshot (full page, as a user sees it) saved under screenshots/<leg>/. */
    async shot(name) {
        const file = join(this.outDir, `${String(++this.shotIndex).padStart(2, '0')}-${name.replace(/[^a-z0-9_-]+/gi, '_')}.png`);
        await this.page.screenshot({ path: file });
        return file;
    }

    /**
     * The canvas as pixels, with every overlay hidden (the controls and shortcut
     * panels cover a large part of it). Does not disturb the app: only
     * `visibility` of non-canvas body children changes for the capture.
     */
    async captureCanvas() {
        const restore = await hideAllButCanvas(this.page);
        try {
            return decodePng(await this.page.screenshot());
        } finally {
            await restore();
        }
    }

    /**
     * Assert the canvas is drawn (not blank). Optionally assert it changed from
     * the previous capture (`mustChange`).
     * @param {{ mustChange?: boolean, label?: string, tolerateBlank?: string }} [opts]
     *   `tolerateBlank`: a reason; a dark frame is then reported as a warning instead of failing
     *   (only for a state known to draw next to nothing, e.g. SynaptiX before any partner data).
     */
    async assertDrawn({ mustChange = false, label = '', tolerateBlank = '' } = {}) {
        await this.pipelinesReady();
        const frame = await this.captureCanvas();
        const stats = analyzeFrame(frame);
        if (stats.blank && tolerateBlank) {
            this.warnings.push(`${label || 'canvas'}: dark frame tolerated — ${tolerateBlank} (${(stats.drawnFraction * 100).toFixed(2)}% drawn)`);
            this.lastFrame = frame;
            return `dark (${tolerateBlank})`;
        }
        if (stats.blank) {
            await this.shot(`blank-${label || 'canvas'}`);
            throw new Error(`canvas is blank (${(stats.drawnFraction * 100).toFixed(2)}% of pixels differ from background rgb(${stats.background}))`);
        }
        let changed = null;
        if (mustChange && this.lastFrame) {
            changed = changedFraction(this.lastFrame, frame);
            if (changed < MIN_CHANGED_FRACTION) throw new Error(`frame did not change (${(changed * 100).toFixed(3)}% of pixels differ from the previous capture)`);
        }
        this.lastFrame = frame;
        return `${(stats.drawnFraction * 100).toFixed(1)}% drawn${changed === null ? '' : `, ${(changed * 100).toFixed(1)}% changed`}`;
    }

    /**
     * WebGPU compiles the Connectome, SynaptiX and cortical-patch pipelines the first time a style
     * needs them and draws nothing until they are ready (docs/webgl-fallback.md, "Async pipelines").
     * Wait for that, and turn a pipeline that failed to compile into a named failure instead of a
     * mysteriously blank canvas. No-op on the WebGL2 backend.
     */
    async pipelinesReady(timeoutMs = 90_000) {
        const status = () => this.page.evaluate(() => window.__routineDebug?.renderer?.getPipelineStatus?.() ?? null);
        if ((await status()) === null) return;
        try {
            await this.page.waitForFunction(() => (window.__routineDebug.renderer.getPipelineStatus().compiling?.length ?? 0) === 0, null, { timeout: timeoutMs, polling: 250 });
        } catch {
            const st = await status();
            throw new Error(`WebGPU pipelines still compiling after ${timeoutMs} ms: ${JSON.stringify(st?.compiling)}`);
        }
        const st = await status();
        if (st?.failed?.length) throw new Error(`WebGPU pipeline group(s) failed to compile: ${JSON.stringify(st.failed)}`);
    }

    /** Resolve once the renderer has drawn `n` more frames (or throw after `timeoutMs`). */
    async framesAdvance(n = 3, timeoutMs = 60_000) {
        const start = await this.page.evaluate(() => window.__routineDebug?.renderer?.framesRendered ?? 0);
        try {
            await this.page.waitForFunction(([s, k]) => (window.__routineDebug?.renderer?.framesRendered ?? 0) >= s + k, [start, n], { timeout: timeoutMs, polling: 100 });
        } catch {
            const now = await this.page.evaluate(() => window.__routineDebug?.renderer?.framesRendered ?? -1);
            throw new Error(`renderer stopped drawing: framesRendered ${start} -> ${now} in ${timeoutMs} ms`);
        }
    }

    /**
     * Run `fn` with the app off wall time: no frame is drawn and no routine time
     * passes until advanceFrames() is called.
     * @template T @param {() => Promise<T>} fn @returns {Promise<T>}
     */
    async held(fn) {
        await this.page.evaluate(() => window.__routineDebug.frames.hold());
        try {
            return await fn();
        } finally {
            await this.page.evaluate(() => window.__routineDebug?.frames.release()).catch(() => {});
        }
    }

    /**
     * Inside held(): draw exactly `n` frames (one field step each), advancing a
     * playing routine by `dt` seconds before each.
     * @param {number} [n] @param {number} [dt]
     */
    async advanceFrames(n = 1, dt = undefined) {
        await this.page.evaluate(([frames, seconds]) => window.__routineDebug.frames.step(frames, seconds ?? undefined), [n, dt ?? null]);
    }

    /**
     * The neural field: mean and peak magnitude, and the value of the voxel
     * holding each world-space point (docs/tensor-physics.md §4).
     * @param {number[][]} [points]
     * @returns {Promise<{ mean: number, max: number, at: number[] }>}
     */
    field(points = []) {
        return this.page.evaluate(async (pts) => {
            const r = window.__routineDebug.renderer;
            const data = await r.getVoxelDataSnapshot();
            const d = r.voxelDim;
            const axis = (w) => Math.min(d - 1, Math.max(0, Math.floor((w / 1.6 * 0.5 + 0.5) * d)));
            let sum = 0;
            let max = 0;
            for (const v of data) {
                sum += Math.abs(v);
                max = Math.max(max, Math.abs(v));
            }
            return { mean: sum / data.length, max, at: pts.map(([x, y, z]) => data[axis(z) * d * d + axis(y) * d + axis(x)]) };
        }, points);
    }

    summary() {
        const failed = this.steps.filter((s) => !s.ok);
        return { name: this.name, ok: failed.length === 0, steps: this.steps, events: this.events, warnings: this.warnings, firstLoad: /** @type {any} */ (this).firstLoad ?? null, network: this.network };
    }
}

// ---------------------------------------------------------------------------
// Page-level checks shared by the legs that load the app
// ---------------------------------------------------------------------------
/** @param {string} base @param {string} leg */
function legUrl(base, leg) {
    const u = new URL(base);
    // A software adapter never meets a real-time budget; keep the resolution the test picked.
    u.searchParams.set('autoResolution', '0');
    if (leg === 'webgl') u.searchParams.set('renderer', 'webgl');
    else if (leg === 'webgpu') u.searchParams.set('renderer', 'webgpu');
    return u.toString();
}

/** @param {Leg} leg @param {string} url @param {{ expectBackend: 'webgl'|'webgpu', expectSha: string }} o */
async function loadApp(leg, url, { expectBackend, expectSha }) {
    const loaded = await leg.step('load', async () => {
        await leg.page.goto(url, { waitUntil: 'load', timeout: 120_000 });
        await leg.page.waitForFunction(() => window.__routineDebug?.renderer?.isRunning === true || document.getElementById('error')?.classList.contains('visible'), null, { timeout: 180_000, polling: 250 });
        const state = await leg.page.evaluate(() => {
            const r = window.__routineDebug?.renderer;
            return {
                backend: r?.backendType ?? null,
                fallback: r?.rendererFallbackReason ?? null,
                coi: window.crossOriginIsolated,
                errorVisible: Boolean(document.getElementById('error')?.classList.contains('visible')),
                errorText: document.getElementById('error')?.innerText ?? '',
            };
        });
        if (state.errorVisible) throw new Error(`#error card is showing: ${state.errorText.replace(/\s+/g, ' ').trim()}`);
        if (state.coi !== true) throw new Error('crossOriginIsolated is not true (COOP/COEP headers missing on this host?)');
        if (state.backend !== expectBackend) {
            const err = new Error(`app is on the ${state.backend} backend, expected ${expectBackend} (${state.fallback ?? 'no fallback reason'})`);
            /** @type {any} */ (err).backendMismatch = true;
            throw err;
        }
        return `${state.backend}, crossOriginIsolated`;
    });
    if (!loaded) return false;

    // Everything the app fetches without being asked has arrived once the feature chunks have. The
    // 25 MB AI path must not be among it (docs/performance.md); check:bundle budgets the rest.
    await leg.step('first-load-network', async () => {
        await leg.page.waitForFunction(() => document.documentElement.dataset.nwFeatures, null, { timeout: 60_000 });
        const features = await leg.page.evaluate(() => document.documentElement.dataset.nwFeatures);
        if (features !== 'ready') throw new Error(`feature chunks did not all load: ${features}`);
        const files = await leg.page.evaluate(() => /** @type {PerformanceResourceTiming[]} */ (performance.getEntriesByType('resource'))
            .filter((e) => new URL(e.name).origin === location.origin)
            .map((e) => ({ path: new URL(e.name).pathname, bytes: e.encodedBodySize })));
        const early = files.filter((f) => ON_DEMAND.test(f.path));
        if (early.length) throw new Error(`fetched on first load but should wait for its feature: ${early.map((f) => f.path).join(', ')}`);
        /** @type {any} */ (leg).firstLoad = files;
        return `${files.length} same-origin files, ${(files.reduce((n, f) => n + f.bytes, 0) / 1000).toFixed(0)} kB as sent by this host; no ONNX Runtime, no model`;
    });

    await leg.step('error-card-hidden', async () => {
        const visible = await leg.page.evaluate(() => getComputedStyle(document.getElementById('error')).display !== 'none');
        if (visible) throw new Error('#error is displayed');
    });
    await leg.step('frames-advance', async () => {
        await leg.framesAdvance(3);
        return `framesRendered=${await leg.page.evaluate(() => window.__routineDebug.renderer.framesRendered)}`;
    });
    await leg.step('canvas-not-blank', async () => {
        const d = await leg.assertDrawn({ label: 'initial' });
        await leg.shot('initial');
        return d;
    });
    await leg.step('version', async () => {
        const res = await leg.page.request.get(new URL('version.json', url).toString());
        if (!res.ok()) throw new Error(`version.json -> ${res.status()}`);
        const v = await res.json();
        leg.version = v;
        if (expectSha && v.sha !== expectSha) throw new Error(`version.json sha ${v.sha} != expected ${expectSha}`);
        return `v${v.version} sha=${v.sha}${v.dirty ? ' (dirty)' : ''}`;
    });
    return true;
}

// ---------------------------------------------------------------------------
// Core user flows
// ---------------------------------------------------------------------------
const STYLE_NAMES = ['Organic', 'Cyber', 'Connectome', 'Heatmap', 'SynaptiX'];
// On WebGPU, SynaptiX with no partner/phantom data draws a silhouette at <3/255 — to a user, a black
// screen until a pattern is generated (reported as a known issue; the SynaptiX flow asserts it lights up).
const SYNAPTIX_IDLE = 'SynaptiX idle: no partner data yet';

/** Expand every collapsed accordion section of a tab pane, the way a user would (click the header). */
async function openSections(page, paneId) {
    const headers = page.locator(`#${paneId} .section-header:not(.expanded)`);
    for (let n = await headers.count(); n > 0; n = await headers.count()) {
        await headers.first().click();
    }
}

/** Reload the app so the next flow starts from a known camera, style and field (the hotkeys and routines leave state behind). */
async function freshStart(leg, url) {
    await leg.step('fresh-start', async () => {
        await leg.page.goto(url, { waitUntil: 'load', timeout: 120_000 });
        await leg.page.waitForFunction(() => window.__routineDebug?.renderer?.isRunning === true, null, { timeout: 180_000, polling: 250 });
        await leg.page.waitForFunction(() => document.documentElement.dataset.nwFeatures === 'ready', null, { timeout: 60_000 });
        await leg.framesAdvance(3);
        leg.lastFrame = null;
    });
}

/** @param {Leg} leg */
async function flowStyles(leg, url) {
    const { page } = leg;
    const readStyle = () => page.evaluate(() => window.__routineDebug.renderer.params.style);
    const settle = async () => { await leg.pipelinesReady(); await leg.framesAdvance(4); };

    // The style tabs (mode pills), clicked in reverse so each click is a real change.
    await leg.step('styles-tabs', async () => {
        for (let i = 4; i >= 0; i--) {
            await page.click(`.mode-pill[data-style="${i}"]`);
            await settle();
            const style = await readStyle();
            if (Math.round(style) !== i) throw new Error(`mode pill ${STYLE_NAMES[i]} should select style ${i} but params.style is ${style}`);
            await leg.assertDrawn({ mustChange: i < 4, label: `tab-${STYLE_NAMES[i]}`, tolerateBlank: i === 4 ? SYNAPTIX_IDLE : '' });
        }
        return 'SynaptiX → Organic';
    });

    await freshStart(leg, url);

    // Keys 1–5 each leave the renderer in the labelled mode, and start no routine.
    await leg.step('styles-hotkeys', async () => {
        await page.evaluate(() => /** @type {HTMLElement} */ (document.activeElement)?.blur?.());
        const seen = [];
        // Descending first, so key 1 is a real change too.
        for (const key of [5, 4, 3, 2, 1]) {
            await page.keyboard.press(String(key));
            await settle();
            const style = await readStyle();
            if (Math.round(style) !== key - 1) throw new Error(`key ${key} should select ${STYLE_NAMES[key - 1]} (style ${key - 1}) but params.style is ${style}`);
            if (await page.evaluate(() => window.__routineDebug.player.isPlaying)) throw new Error(`key ${key} started a routine`);
            await leg.assertDrawn({ label: `key-${key}`, tolerateBlank: key === 5 ? SYNAPTIX_IDLE : '' });
            seen.push(`${key}→${STYLE_NAMES[key - 1]}`);
        }
        return seen.join(', ');
    });
}

// Where each region button injects (src/ui-utils.js).
const REGION_BUTTONS = {
    'stim-frontal': [0, 0, 1.2], 'stim-parietal': [0, 1.0, 0], 'stim-temporal': [1.0, 0, 0],
    'stim-occipital': [0, 0, -1.2], 'stim-deep': [0, 0, 0],
};
// Field levels. One step of an idle field after a reset peaks near 0.002; one step
// after a pulse peaks above 0.8 (electrical: everywhere; mercury: about 0.2).
const PULSE_LEVEL = 0.5;
const QUIET_LEVEL = 0.05;
const MERCURY_LEVEL = 0.1;

/** @param {Leg} leg */
async function flowStimulus(leg) {
    const { page } = leg;
    await page.click('.tab-btn[data-tab="tab-stimulus"]');
    await openSections(page, 'tab-stimulus');
    const buttons = [
        ['stim-electrical', 'Electrical exposure'], ['stim-mercury', 'Mercury exposure'],
        ['stim-frontal', 'Frontal'], ['stim-parietal', 'Parietal'], ['stim-temporal', 'Temporal'],
        ['stim-occipital', 'Occipital'], ['stim-deep', 'Deep brain'], ['stim-random', 'Random pulse'],
        ['stim-calm', 'Calm'], ['stim-reset', 'Reset'],
    ];
    await leg.step('stimulus-buttons', () => leg.held(async () => {
        const levels = [];
        for (const [id, label] of buttons) {
            if (!(await page.locator(`#${id}`).count())) throw new Error(`button #${id} (${label}) is missing from the Stimulus tab`);
            // A clean field for each, except for Reset itself, which must clear the pulse left here.
            if (id !== 'stim-reset') await page.click('#stim-reset');
            else {
                await page.click('#stim-frontal');
                await leg.advanceFrames(1);
            }
            await page.click(`#${id}`);
            await leg.advanceFrames(1);
            const region = REGION_BUTTONS[id];
            const f = await leg.field(region ? [region] : []);
            const fail = (what) => { throw new Error(`${label}: ${what} (field peak ${f.max.toFixed(3)}, mean ${f.mean.toFixed(5)})`); };
            if (region && !(f.at[0] > PULSE_LEVEL)) fail(`no pulse at [${region}], value ${f.at[0].toFixed(3)}`);
            if ((id === 'stim-random' || id === 'stim-electrical') && !(f.max > PULSE_LEVEL)) fail('no pulse in the field');
            if (id === 'stim-mercury' && !(f.max > MERCURY_LEVEL)) fail('no exposure in the field');
            if ((id === 'stim-reset' || id === 'stim-calm') && !(f.max < QUIET_LEVEL)) fail('the field is not quiet');
            levels.push(`${id.replace('stim-', '')} ${f.max.toFixed(2)}`);
            await leg.assertDrawn({ label: id });
        }
        await leg.shot('stimulus-after-reset');
        return `${buttons.length} buttons, field peaks: ${levels.join(', ')}`;
    }));
    await leg.step('stimulus-changes-the-field', () => leg.held(async () => {
        // A region pulse must light the field there and visibly change the frame.
        // Frontal: it faces the camera. One click only: the renderers hold one
        // stimulus at a time, so a second before the next frame replaces it.
        const at = REGION_BUTTONS['stim-frontal'];
        await page.click('#stim-reset');
        await leg.advanceFrames(3);
        const before = (await leg.field([at])).at[0];
        if (!(before < QUIET_LEVEL)) throw new Error(`the field is not quiet before the pulse (${before.toFixed(3)})`);
        await leg.assertDrawn({ label: 'before-pulse' });
        await page.click('#stim-frontal');
        await leg.advanceFrames(2);
        const after = (await leg.field([at])).at[0];
        if (!(after > PULSE_LEVEL)) throw new Error(`no pulse at [${at}] after clicking Frontal (${before.toFixed(3)} -> ${after.toFixed(3)})`);
        const drawn = await leg.assertDrawn({ mustChange: true, label: 'after-pulse' });
        return `frontal ${before.toFixed(3)} -> ${after.toFixed(3)}, ${drawn}`;
    }));
}

/** @param {Leg} leg */
async function flowTabs(leg) {
    const { page } = leg;
    await leg.step('tabs', async () => {
        const tabs = await page.$$eval('.tab-btn', (els) => els.map((e) => /** @type {HTMLElement} */ (e).dataset.tab));
        if (tabs.length < 15) throw new Error(`expected 15 control-panel tabs, found ${tabs.length}`);
        for (const id of tabs) {
            await page.click(`.tab-btn[data-tab="${id}"]`);
            const pane = await page.evaluate((tab) => {
                const el = document.getElementById(tab);
                if (!el) return null;
                const r = el.getBoundingClientRect();
                return { active: el.classList.contains('active'), w: r.width, h: r.height, children: el.children.length };
            }, id);
            if (!pane) throw new Error(`tab pane #${id} does not exist`);
            if (!pane.active || pane.w < 50 || pane.h < 20 || pane.children === 0) throw new Error(`tab #${id} did not open (${JSON.stringify(pane)})`);
            await leg.framesAdvance(1);
        }
        await leg.assertDrawn({ label: 'after-tabs' });
        return tabs.map((t) => t.replace('tab-', '')).join(', ');
    });
}

/** @param {Leg} leg */
async function flowFieldResolution(leg) {
    const { page } = leg;
    await leg.step('field-resolution', async () => {
        await page.click('.tab-btn[data-tab="tab-activity"]');
        const supported = await page.evaluate(() => window.__routineDebug.renderer.capabilities?.supportedVoxelDims ?? [32]);
        const readDim = () => page.evaluate(() => window.__routineDebug.renderer.voxelDim);
        if (!supported.includes(48)) return `48³ not supported on this adapter (supports ${supported.join('/')}) — left at ${await readDim()}³`;
        for (const dim of [48, 32]) {
            await page.selectOption('#select-voxel-dim', String(dim));
            await page.waitForFunction((d) => window.__routineDebug.renderer.voxelDim === d, dim, { timeout: 30_000 });
            await leg.framesAdvance(4);
            await leg.assertDrawn({ label: `voxel-${dim}` });
        }
        await leg.shot('field-resolution-back-to-32');
        return '32³ → 48³ → 32³';
    });
}

/** @param {Leg} leg @param {string} baseUrl */
async function flowRoutines(leg, baseUrl) {
    const { page } = leg;
    // Every bundled routine must be served (a root-absolute '/routines/…' URL 404s under /brain-viz/).
    await leg.step('routines-served', async () => {
        const files = await page.$$eval('#exchange-library-select option', (o) => o.map((x) => /** @type {HTMLOptionElement} */ (x).value));
        const extra = ['mirror_neuron_reach.json'];
        const names = [...new Set([...files, ...extra])];
        for (const name of names) {
            const res = await page.request.get(new URL(`routines/${name}`, baseUrl).toString());
            if (!res.ok()) throw new Error(`routines/${name} -> HTTP ${res.status()}`);
            JSON.parse(await res.text());
        }
        return `${names.length} routines fetch + parse`;
    });

    await leg.step('routine-play-pause-resume', async () => {
        await page.click('.tab-btn[data-tab="tab-exchange"]');
        await page.selectOption('#exchange-library-select', 'deep_thought.json');
        const t = () => page.evaluate(() => window.__routineDebug.player.elapsedTime);
        const playing = (yes) => page.waitForFunction((v) => window.__routineDebug.player.isPlaying === v, yes, { timeout: 30_000 });
        const DT = 0.05;
        const near = (a, b) => Math.abs(a - b) < 1e-6;

        // Held from before the load: routine time then moves only by the frames drawn here.
        const summary = await leg.held(async () => {
            await page.click('#btn-exchange-load-bundled');
            await page.waitForFunction(() => window.__routineDebug.player.routine.length > 0 && window.__routineDebug.player.isPlaying, null, { timeout: 30_000 });
            const start = await t();
            if (start !== 0) throw new Error(`a held routine clock moved without a step (${start} s)`);
            await leg.advanceFrames(44, DT);
            const t1 = await t();
            if (!near(t1, 44 * DT)) throw new Error(`44 frames of ${DT} s should be ${44 * DT} s of routine time, got ${t1}`);
            // deep_thought.json stimulates the occipital lobe at 1.0, 1.5 and 2.0 s.
            const lit = (await leg.field([REGION_BUTTONS['stim-occipital']])).at[0];
            if (!(lit > QUIET_LEVEL * 4)) throw new Error(`the routine's occipital stimulus did not reach the field (${lit.toFixed(3)})`);
            await leg.assertDrawn({ label: 'routine-playing' });
            await leg.shot('routine-playing');

            // Pause via the transport's play/pause button, then resume.
            await page.click('button[title="Play / Pause"]');
            await playing(false);
            const p0 = await t();
            await leg.advanceFrames(20, DT);
            const p1 = await t();
            if (p1 !== p0) throw new Error(`routine kept running while paused (${p0} -> ${p1})`);
            await page.click('button[title="Play / Pause"]');
            await playing(true);
            const r0 = await t();
            if (!near(r0, p1)) throw new Error(`"resume" did not continue from the pause (paused at ${p1} s, resumed at ${r0} s)`);
            await leg.advanceFrames(20, DT);
            const r1 = await t();
            if (!near(r1, r0 + 20 * DT)) throw new Error(`routine did not resume (${r0} -> ${r1} over 20 frames of ${DT} s)`);
            await leg.assertDrawn({ label: 'routine-resumed' });
            return { r1, text: `clock 0.0 → ${t1.toFixed(1)} s, occipital ${lit.toFixed(2)}, paused, resumed → ${r1.toFixed(1)} s` };
        });

        // Released: the wall clock moves it again, at whatever rate this machine draws.
        await page.waitForFunction((from) => window.__routineDebug.player.elapsedTime > from + 0.3, summary.r1, { timeout: 60_000 })
            .catch(async () => { throw new Error(`routine clock stopped after release (${summary.r1} -> ${await t()})`); });
        await page.evaluate(() => window.__routineDebug.player.stop());
        return summary.text;
    });

    await leg.step('nwroutine-gallery-load', async () => {
        const rows = page.locator('.nwroutine-gallery button[title="Play"]');
        const n = await rows.count();
        if (n < 1) throw new Error('the .nwroutine gallery has no entries');
        await page.evaluate(() => window.__routineDebug.player.stop());
        await rows.first().scrollIntoViewIfNeeded();
        await rows.first().click();
        await page.waitForFunction(() => /^(Playing|Loaded) /.test(document.querySelector('.nwroutine-gallery [role=status]')?.textContent ?? ''), null, { timeout: 30_000 })
            .catch(async () => {
                const status = await page.evaluate(() => document.querySelector('.nwroutine-gallery [role=status]')?.textContent ?? '(no status line)');
                throw new Error(`gallery entry did not load: ${status.replace(/\s+/g, ' ').trim()}`);
            });
        await page.waitForFunction(() => window.__routineDebug.player.routine.length > 0 && window.__routineDebug.player.isPlaying, null, { timeout: 15_000 });
        await leg.framesAdvance(3);
        const detail = await leg.assertDrawn({ label: 'gallery-entry' });
        await page.evaluate(() => window.__routineDebug.player.stop());
        return `${n} gallery entries; first played — ${detail}`;
    });
}

/** @param {Leg} leg */
async function flowSynaptix(leg) {
    const { page } = leg;
    await leg.step('synaptix-phantoms', async () => {
        await page.click('.mode-pill[data-style="4"]');
        await page.click('.tab-btn[data-tab="tab-synaptix"]');
        await openSections(page, 'tab-synaptix');
        await page.selectOption('#ai-pattern', { index: 1 }).catch(() => {});
        await page.click('#btn-generate-ai');
        await page.click('#btn-synaptix-showcase');
        // Code-native phantoms, no uploaded tensor: frames must be generated and the
        // human/partner energy meters must move off zero.
        await page.waitForFunction(() => (window.__synaptixDebug?.getState().frameCount ?? 0) > 0, null, { timeout: 30_000 });
        const meter = (id) => page.evaluate((i) => parseFloat(document.getElementById(i)?.style.width || '0'), id);
        await page.waitForFunction(() => parseFloat(document.getElementById('bar-ai-energy')?.style.width || '0') > 0, null, { timeout: 30_000 })
            .catch(() => { throw new Error('partner (AI) energy meter stayed at 0% — no phantom activations reached the field'); });
        const state = await page.evaluate(() => window.__synaptixDebug.getState());
        await leg.framesAdvance(5);
        const detail = await leg.assertDrawn({ label: 'synaptix' });
        await leg.shot('synaptix');
        await page.evaluate(() => window.__routineDebug.player.stop());
        return `${state.frameCount} phantom frames (${state.sourceInfo ?? state.currentPattern}), AI energy ${await meter('bar-ai-energy')}%, ${detail}`;
    });
}

/** @param {Leg} leg */
async function flowAnatomy(leg) {
    const { page } = leg;
    // The importer's worker and its parsers under the production CSP, on the cortex the app ships.
    await leg.step('anatomy-sample', async () => {
        await page.click('.tab-btn[data-tab="tab-anatomy"]');
        await page.selectOption('#anatomy-source', 'sample');
        await page.waitForFunction(() => document.getElementById('anatomy-progress')?.hidden && document.getElementById('anatomy-status')?.textContent, null, { timeout: 60_000 });
        const loaded = await page.evaluate(() => {
            const { renderer } = window.__routineDebug;
            return { triangles: (renderer.getCortexMesh()?.indices.length ?? 0) / 3, atlas: renderer.getRegionAtlas(), status: document.getElementById('anatomy-status')?.textContent };
        }).then(({ atlas, ...rest }) => ({ ...rest, id: atlas.id, regions: atlas.regions.length }));
        if (!loaded.triangles || loaded.id !== 'mni152-cortex') throw new Error(`the shipped cortex did not load: ${loaded.status}`);
        await leg.framesAdvance(4);
        const detail = await leg.assertDrawn({ label: 'anatomy' });
        await leg.shot('anatomy');
        await page.selectOption('#anatomy-source', 'procedural');
        await leg.framesAdvance(2);
        if (await page.evaluate(() => Boolean(window.__routineDebug.renderer.getCortexMesh()))) throw new Error('the procedural brain did not come back');
        return `${loaded.triangles} triangles, ${loaded.regions - 1} regions, ${detail}`;
    });
}

/** @param {Leg} leg @param {string} baseUrl @param {string} url the leg's own page URL (backend query included) */
async function runCoreFlows(leg, baseUrl, url) {
    await flowStyles(leg, url);
    await freshStart(leg, url);
    await flowStimulus(leg);
    await freshStart(leg, url);
    await flowTabs(leg);
    await flowFieldResolution(leg);
    await freshStart(leg, url);
    await flowRoutines(leg, baseUrl);
    await freshStart(leg, url);
    await flowAnatomy(leg);
    await freshStart(leg, url);
    await flowSynaptix(leg);
}

// ---------------------------------------------------------------------------
// Static checks (no app code runs): what the host serves
// ---------------------------------------------------------------------------
/** @param {Leg} leg @param {string} base @param {{ entry: string }} out */
async function runStatic(leg, base, out) {
    const req = leg.page.request;
    let html = '';
    await leg.step('index-html', async () => {
        const res = await req.get(base);
        if (!res.ok()) throw new Error(`GET ${base} -> HTTP ${res.status()}`);
        const headers = res.headers();
        for (const h of ['cross-origin-opener-policy', 'cross-origin-embedder-policy']) {
            if (!headers[h]) throw new Error(`missing response header ${h} (crossOriginIsolated needs COOP + COEP)`);
        }
        const csp = headers['content-security-policy'];
        if (!csp) throw new Error('missing response header content-security-policy (deploy/apache.htaccess or deploy/nginx-isolation.conf)');
        const scriptSrc = csp.split(';').find((d) => d.trim().startsWith('script-src ')) ?? '';
        if (!scriptSrc || /'unsafe-(inline|eval)'/.test(scriptSrc)) throw new Error(`Content-Security-Policy allows inline or eval script: ${csp}`);
        const body = await res.body();
        // A UTF-8 BOM is fine, and on the live hosts needed: deploy.py writes the directory
        // index with one because the server labels that file charset=utf-16.
        const bom = body.subarray(0, 3).equals(Buffer.from([0xef, 0xbb, 0xbf]));
        const utf16Bom = (body[0] === 0xff && body[1] === 0xfe) || (body[0] === 0xfe && body[1] === 0xff);
        if (utf16Bom || body.subarray(0, 64).includes(0)) throw new Error('index.html is UTF-16, not UTF-8');
        if (!bom && /charset=utf-16/i.test(headers['content-type'] ?? '')) throw new Error('index.html is served as charset=utf-16 with no UTF-8 BOM to override it');
        html = body.toString('utf8');
        return `COOP=${headers['cross-origin-opener-policy']} COEP=${headers['cross-origin-embedder-policy']}`;
    });
    await leg.step('entry-script', async () => {
        const m = html.match(/<script[^>]+type="module"[^>]+src="([^"]+\.js)"/) || html.match(/<script[^>]+src="([^"]+assets\/index-[^"]+\.js)"/);
        if (!m) throw new Error('no entry <script type="module" src="…js"> in index.html');
        const url = new URL(m[1], base).toString();
        const res = await req.get(url);
        const type = res.headers()['content-type'] ?? '';
        const text = await res.text();
        if (!res.ok()) throw new Error(`${url} -> HTTP ${res.status()}`);
        if (!/javascript/.test(type) || /^\s*<!doctype/i.test(text)) throw new Error(`${url} served as ${type || 'no content-type'} (an SPA fallback instead of the file?)`);
        out.entry = new URL(url).pathname;
        return `${out.entry} (${text.length} bytes)`;
    });
    await leg.step('version-json', async () => {
        const res = await req.get(new URL('version.json', base).toString());
        if (!res.ok()) throw new Error(`version.json -> HTTP ${res.status()}`);
        const v = await res.json();
        if (!v.sha || !v.version) throw new Error(`version.json lacks version/sha: ${JSON.stringify(v)}`);
        leg.version = v;
        return `v${v.version} sha=${v.sha}`;
    });
}

// ---------------------------------------------------------------------------
// Unsupported browser: no navigator.gpu, no WebGL2 -> the designed error card
// ---------------------------------------------------------------------------
/** @param {Leg} leg @param {string} url */
async function runUnsupported(leg, url) {
    await leg.page.addInitScript(() => {
        Object.defineProperty(navigator, 'gpu', { value: undefined, configurable: true });
        const real = HTMLCanvasElement.prototype.getContext;
        HTMLCanvasElement.prototype.getContext = function (type, ...rest) {
            if (/webgl/i.test(String(type))) return null;
            return real.call(this, type, ...rest);
        };
    });
    await leg.step('error-card-shown', async () => {
        await leg.page.goto(url, { waitUntil: 'load', timeout: 120_000 });
        await leg.page.waitForSelector('#error.visible', { timeout: 60_000 });
        const card = await leg.page.evaluate(() => {
            const el = document.getElementById('error');
            const r = el.getBoundingClientRect();
            const title = el.querySelector('.error-title')?.textContent?.trim() ?? '';
            const message = document.getElementById('error-message')?.textContent?.trim() ?? '';
            const cs = getComputedStyle(el);
            return { display: cs.display, w: r.width, h: r.height, title, message, reason: el.dataset.reason ?? '' };
        });
        if (card.display === 'none' || card.w < 200 || card.h < 200) throw new Error(`#error is not displayed full-screen (${JSON.stringify(card)})`);
        if (!card.title || card.message.length < 20) throw new Error(`#error card is empty: "${card.title}" / "${card.message}"`);
        if (!/WebGPU|WebGL2/.test(card.message)) throw new Error(`#error message does not say what is missing: "${card.message}"`);
        await leg.shot('error-card');
        return `"${card.title}" — ${card.message.slice(0, 90)}…`;
    });
    await leg.step('error-card-is-visible-text', async () => {
        const png = decodePng(await leg.page.screenshot());
        const stats = analyzeFrame(png);
        if (stats.blank) throw new Error('the page is blank under the error card');
        return `${(stats.drawnFraction * 100).toFixed(1)}% of pixels drawn`;
    });
}

// ---------------------------------------------------------------------------
// Stalled renderer: initialised, then no more frames -> the watchdog's error card
// ---------------------------------------------------------------------------
/** @param {Leg} leg @param {string} url */
async function runStalled(leg, url) {
    // Let start-up and the first frames through, then starve requestAnimationFrame: the renderer
    // stays "running" and never reports an error, exactly the blank-canvas failure mode.
    await leg.page.addInitScript(() => {
        const real = window.requestAnimationFrame.bind(window);
        let calls = 0;
        window.requestAnimationFrame = (cb) => (++calls <= 60 ? real(cb) : 0);
    });
    await leg.step('watchdog-shows-card', async () => {
        await leg.page.goto(url, { waitUntil: 'load', timeout: 120_000 });
        await leg.page.waitForSelector('#error.visible[data-reason="render-stalled"]', { timeout: 90_000 });
        const card = await leg.page.evaluate(() => ({
            title: document.querySelector('#error .error-title')?.textContent ?? '',
            message: document.getElementById('error-message')?.textContent ?? '',
            frames: window.__routineDebug?.renderer?.framesRendered ?? -1,
            actions: [...document.querySelectorAll('#error .error-action')].map((b) => b.textContent),
        }));
        if (!card.actions.length) throw new Error('the stalled-renderer card offers no way forward (no buttons)');
        await leg.shot('stalled-card');
        return `"${card.title}" after ${card.frames} frames; actions: ${card.actions.join(' | ')}`;
    });
}

// ---------------------------------------------------------------------------
async function main() {
    const opts = parseArgs(process.argv.slice(2));
    if (opts.help) {
        console.log('usage: npm run smoke:prod -- [url] [--legs static,webgl,webgpu,unsupported,stalled] [--out dir] [--expect-sha sha] [--require-webgpu] [--cpu-throttle factor]');
        return 0;
    }
    let server = null;
    let base = opts.url;
    if (!base) {
        server = await serveDist();
        base = server.url;
        console.log(`[smoke] serving dist/ at ${base}`);
    }
    if (!base.endsWith('/')) base += '/';
    const origin = new URL(base).origin;
    const allow = loadAllowlist();
    mkdirSync(opts.out, { recursive: true });

    // A locally served dist/ must have been built from the checkout we are standing in.
    if (!opts.expectSha && server) {
        try { opts.expectSha = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: ROOT, encoding: 'utf8' }).trim(); } catch { /* not a git checkout */ }
    }
    const report = { url: base, startedAt: new Date().toISOString(), version: null, entryChunk: '', legs: /** @type {any[]} */ ([]), ok: false };
    const staticOut = { entry: '' };
    let exitCode = 0;
    let browser = null;
    try {
        // Behind an egress proxy (HTTPS_PROXY) Chromium does not pick the env var up by itself;
        // loopback targets (a local `vite preview`) never go through it.
        const proxy = process.env.HTTPS_PROXY || process.env.https_proxy || '';
        const remote = !/^(localhost|127\.0\.0\.1|\[::1\])$/.test(new URL(base).hostname);
        const extraArgs = proxy && remote ? [`--proxy-server=${proxy}`] : [];
        browser = await launchBrowser((reason) => {
            console.error(`[smoke] FAIL: cannot launch a browser — ${reason}`);
            process.exit(1);
        }, extraArgs);
        console.log(`[smoke] ${base}  (chromium ${browser.version()}${opts.cpuThrottle > 1 ? `, CPU throttled ${opts.cpuThrottle}×` : ''})`);

        for (const name of opts.legs) {
            console.log(`\n[smoke] leg: ${name}`);
            const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1 });
            const page = await context.newPage();
            // A policy violation becomes a console error, which fails the step it happens in.
            await page.addInitScript(() => {
                document.addEventListener('securitypolicyviolation', (e) => {
                    console.error(`[csp] ${e.violatedDirective} blocked ${e.blockedURI || 'inline'} (${e.sourceFile || location.pathname}:${e.lineNumber})`);
                });
            });
            if (opts.cpuThrottle > 1) {
                const cdp = await context.newCDPSession(page);
                await cdp.send('Emulation.setCPUThrottlingRate', { rate: opts.cpuThrottle });
            }
            const leg = new Leg(name, page, join(opts.out, 'screenshots', name), allow, origin);
            /** @type {any} */ (leg).version = null;
            try {
                if (name === 'static') {
                    await runStatic(leg, base, staticOut);
                    report.entryChunk = staticOut.entry;
                    const v = /** @type {any} */ (leg).version;
                    if (v && opts.expectSha && v.sha !== opts.expectSha) {
                        leg.steps.push({ name: 'expected-sha', ok: false, ms: 0, detail: `version.json sha ${v.sha} != expected ${opts.expectSha}` });
                    }
                } else if (name === 'unsupported') {
                    await runUnsupported(leg, legUrl(base, name));
                } else if (name === 'stalled') {
                    await runStalled(leg, legUrl(base, 'webgl'));
                } else {
                    const expectBackend = /** @type {'webgl'|'webgpu'} */ (name);
                    const loaded = await loadApp(leg, legUrl(base, name), { expectBackend, expectSha: opts.expectSha });
                    const mismatch = leg.steps.find((s) => !s.ok && s.name === 'load' && /expected webgpu/.test(s.detail ?? ''));
                    if (name === 'webgpu' && mismatch && !opts.requireWebgpu) {
                        // No adapter: the app fell back to WebGL2, which is designed behaviour. Not a pass of the WebGPU
                        // path, so it is reported as SKIP — but only when it truly never came up (see below).
                        const fell = await page.evaluate(() => window.__routineDebug?.renderer?.rendererFallbackReason ?? '').catch(() => '');
                        const reason = `no WebGPU adapter (${fell || 'fell back to WebGL2'})`;
                        leg.steps.pop();
                        leg.skip('webgpu-leg', reason);
                        leg.warnings.push(`SKIP: ${reason}`);
                    } else if (loaded) {
                        await runCoreFlows(leg, base, legUrl(base, name));
                    }
                }
            } finally {
                const summary = leg.summary();
                if (/** @type {any} */ (leg).version && !report.version) report.version = /** @type {any} */ (leg).version;
                report.legs.push(summary);
                if (!summary.ok) exitCode = 1;
                await context.close();
            }
        }
    } finally {
        if (browser) await browser.close();
        if (server) await server.stop();
    }

    report.ok = exitCode === 0;
    writeFileSync(join(opts.out, 'smoke-report.json'), JSON.stringify(report, null, 2) + '\n');

    // Summary
    console.log('\n[smoke] ───────────────────────────────────────────────');
    if (report.entryChunk) console.log(`[smoke] entry chunk: ${report.entryChunk}`);
    if (report.version) console.log(`[smoke] build under test: v${report.version.version} sha=${report.version.sha}${report.version.dirty ? ' (dirty)' : ''} built ${report.version.builtAt}`);
    for (const leg of report.legs) {
        const bad = leg.steps.filter((/** @type {Step} */ s) => !s.ok);
        const skipped = leg.steps.filter((/** @type {Step} */ s) => s.skipped);
        const warns = leg.events.filter((/** @type {Event} */ e) => e.kind === 'console-warning').length;
        const allowed = leg.events.filter((/** @type {Event} */ e) => e.allowed).length;
        console.log(`[smoke] ${bad.length ? 'FAIL' : skipped.length === leg.steps.length ? 'SKIP' : 'PASS'}  ${leg.name}: ${leg.steps.length - skipped.length - bad.length}/${leg.steps.length - skipped.length} steps ok, ${skipped.length} skipped, ${warns} console warnings, ${allowed} allowlisted`);
        for (const s of bad) console.log(`          ✗ ${s.name}: ${s.detail}`);
        for (const e of leg.events.filter((/** @type {Event} */ x) => !x.kind.endsWith('-warning') && !x.allowed)) console.log(`          ! [${e.kind}] ${e.text.split('\n')[0]}`);
    }
    console.log(`[smoke] report: ${join(opts.out, 'smoke-report.json')}`);
    console.log(exitCode === 0 ? '[smoke] OK' : '[smoke] FAILED');
    return exitCode;
}

main().then((code) => process.exit(code), (err) => {
    console.error('[smoke] crashed:', err);
    process.exit(1);
});
