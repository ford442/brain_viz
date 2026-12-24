#!/usr/bin/env node
// scripts/verify_hardening.mjs
// [Neuro-Weaver] Breaks the BUILT app in a real browser, one way per case, and
// asserts that each ends in a recovery or a designed message — never a blank or
// frozen page (docs/performance.md, "When something goes wrong").
//
//   npm run build && npm run verify:hardening             # every case, serves ./dist itself
//   npm run verify:hardening -- --only device-lost        # cases whose name contains the text
//   npm run verify:hardening -- --out hardening-out       # where the screenshots go
//
// Exit 0 = every case passed. WebGPU cases report SKIP without an adapter.
import { mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { launchBrowser } from './lib/chromium.mjs';
import { serveDist } from './lib/serve-dist.mjs';

const args = process.argv.slice(2);
const option = (name, fallback) => (args.includes(name) ? args[args.indexOf(name) + 1] : fallback);
const only = option('--only', '');
const out = resolve(option('--out', 'hardening-out'));
const JOBS = 3; // Software rendering: more pages at once starve each other.
mkdirSync(out, { recursive: true });

class Skip extends Error {}

/** @param {unknown} ok @param {string} message */
function check(ok, message) { if (!ok) throw new Error(message); }

const server = await serveDist();
const browser = await launchBrowser((reason) => { console.error(`[hardening] FAIL: cannot launch a browser — ${reason}`); process.exit(1); });

/** @typedef {import('playwright').Page} Page */

/** @param {Page} page @param {string} query */
async function open(page, query) {
    await page.goto(`${server.url}?autoResolution=0&${query}`, { waitUntil: 'load' });
    await page.waitForFunction(() => document.documentElement.dataset.nwFeatures || document.querySelector('#error.visible'), null, { timeout: 90_000 });
    const card = await cardReason(page);
    check(!card, `the app did not start: card "${card}"`);
    if (query.includes('renderer=webgpu') && await page.evaluate(() => window.__routineDebug.renderer.backendType) !== 'webgpu') throw new Skip('no WebGPU adapter');
}
/** @param {Page} page */
const cardReason = (page) => page.evaluate(() => /** @type {HTMLElement|null} */ (document.querySelector('#error.visible'))?.dataset.reason ?? '');
/** @param {Page} page @param {string} reason */
const card = (page, reason, timeout = 45_000) => page.waitForSelector(`#error.visible[data-reason="${reason}"]`, { timeout });
/** @param {Page} page @param {string} reason */
const toast = (page, reason, timeout = 45_000) => page.waitForSelector(`.nw-toast[data-reason="${reason}"]`, { timeout }).then((t) => t.textContent());
/** @param {Page} page */
async function drawing(page, frames = 3) {
    const start = await page.evaluate(() => window.__routineDebug.renderer.framesRendered);
    await page.waitForFunction((n) => window.__routineDebug.renderer.framesRendered >= n, start + frames, { timeout: 45_000 })
        .catch(() => { throw new Error('the view stopped drawing'); });
    const reason = await cardReason(page);
    check(!reason, `unexpected card "${reason}"`);
}
/** @param {Page} page @param {string} selector @param {string} name @param {string|Buffer} content */
const upload = (page, selector, name, content) => page.setInputFiles(selector, { name, mimeType: 'application/octet-stream', buffer: Buffer.from(content) });
/** @param {Page} page */
const throwUncaught = (page) => page.evaluate(() => { setTimeout(() => { throw new Error('injected'); }, 0); });

const WEBGL = 'renderer=webgl';
const WEBGPU = 'renderer=webgpu';

/** @type {{ name: string, run: (page: Page) => Promise<string|void> }[]} */
const CASES = [
    { name: 'webgpu-device-lost', async run(page) {
        await open(page, WEBGPU);
        await page.evaluate(() => { window.__routineDebug.player.loadRoutine([{ time: 0, type: 'marker' }, { time: 600, type: 'marker' }]); window.__routineDebug.player.play(); });
        const lose = () => page.evaluate(() => window.__routineDebug.renderer.device.destroy());
        for (let i = 1; i <= 2; i++) {
            await lose();
            await toast(page, 'gpu-recovered');
            await page.waitForFunction(() => window.__routineDebug.renderer.isRunning, null, { timeout: 30_000 });
            await drawing(page);
            check(await page.evaluate(() => window.__routineDebug.player.isPlaying), 'the routine did not resume');
            await page.evaluate(() => document.querySelector('.nw-toast[data-reason="gpu-recovered"]')?.remove());
        }
        await lose(); // Third time within a minute: ask instead of looping.
        await card(page, 'device-lost');
        await page.screenshot({ path: join(out, 'device-lost-card.png') });
        await page.click('#error-action-reconnect');
        await drawing(page);
        return 'recovered twice, then the card; Reconnect works';
    } },
    { name: 'webgl-context-restored', async run(page) {
        await open(page, WEBGL);
        await page.evaluate(() => { const e = window.__routineDebug.renderer.gl.getExtension('WEBGL_lose_context'); e.loseContext(); setTimeout(() => e.restoreContext(), 500); });
        await toast(page, 'gpu-recovered');
        await drawing(page);
    } },
    { name: 'webgl-context-lost', async run(page) {
        await open(page, WEBGL);
        await page.evaluate(() => { window.__lose = window.__routineDebug.renderer.gl.getExtension('WEBGL_lose_context'); window.__lose.loseContext(); });
        await card(page, 'webgl-context-lost');
        await page.screenshot({ path: join(out, 'webgl-context-lost-card.png') });
        await page.evaluate(() => window.__lose.restoreContext()); // Late is better than never.
        await toast(page, 'gpu-recovered');
        await drawing(page);
        return 'card after 5 s, and a late restore still recovers';
    } },
    { name: 'uncaught-error', async run(page) {
        await open(page, WEBGL);
        await throwUncaught(page);
        await toast(page, 'runtime-error');
        await drawing(page);
        await page.evaluate(() => { void Promise.reject(new Error('injected rejection')); });
        await drawing(page);
        // The same error while the view is frozen must not leave a dead canvas.
        await page.evaluate(() => { window.__routineDebug.renderer.render = () => {}; });
        await throwUncaught(page);
        await card(page, 'uncaught-error');
        await page.screenshot({ path: join(out, 'uncaught-error-card.png') });
        return 'toast while drawing, card when frozen';
    } },
    ...['webgl', 'webgpu'].map((backend) => ({ name: `${backend}-frame-throws`, async run(/** @type {Page} */ page) {
        await open(page, `renderer=${backend}`);
        await page.evaluate(() => {
            const r = window.__routineDebug.renderer;
            const real = r.renderFrame;
            let n = 0;
            r.renderFrame = function () { if (n++ < 3) throw new Error('injected glitch'); return real.call(this); };
        });
        await drawing(page);
        await page.evaluate(() => { const r = window.__routineDebug.renderer; delete r.renderFrame; r.renderFrame = () => { throw new Error('injected'); }; });
        await card(page, 'render-failed');
        await page.evaluate(() => { delete window.__routineDebug.renderer.renderFrame; });
        await page.click('#error-action-retry');
        await drawing(page);
        return 'a glitch costs frames, a permanent failure shows the card, Try Again works';
    } })),
    { name: 'routine-handler-throws', async run(page) {
        await open(page, WEBGL);
        await page.evaluate(() => {
            const { player, renderer } = window.__routineDebug;
            const real = renderer.setParams;
            player.loadRoutine([{ time: 0.2, type: 'calm' }, { time: 60, type: 'marker' }]);
            player.executeEvent = () => { renderer.setParams = real; throw new Error('injected handler failure'); };
            player.play();
        });
        await toast(page, 'routine-error');
        check(await page.evaluate(() => !window.__routineDebug.player.isPlaying), 'the routine is still marked as playing');
        await drawing(page);
        return 'routine stopped, view kept running';
    } },
    { name: 'resize-storm', async run(page) {
        const errors = watchErrors(page);
        await open(page, WEBGPU).catch((e) => { if (e instanceof Skip) return; throw e; });
        for (let i = 0; i < 60; i++) await page.setViewportSize({ width: 320 + (i * 137) % 1300, height: 240 + (i * 91) % 800 });
        await page.setViewportSize({ width: 3840, height: 2160 });
        await drawing(page, 2);
        await page.setViewportSize({ width: 900, height: 700 });
        await drawing(page);
        const size = await page.evaluate(() => { const c = window.__routineDebug.renderer.canvas; return { css: c.clientWidth / c.clientHeight, buffer: c.width / c.height }; });
        check(Math.abs(size.css - size.buffer) < 0.02, `aspect ratio is off after resizing: ${JSON.stringify(size)}`);
        check(!errors.length, errors[0]);
        return '60 resizes, 4K, back to 900×700';
    } },
    { name: 'long-hidden-tab', async run(page) {
        // Ten minutes pass between two frames, which is what a hidden tab looks like to the app.
        await page.addInitScript(() => {
            let skew = 0;
            const now = performance.now.bind(performance);
            performance.now = () => now() + skew;
            const raf = window.requestAnimationFrame.bind(window);
            window.requestAnimationFrame = (cb) => raf((t) => cb(t + skew));
            /** @type {any} */ (window).__skip = (/** @type {number} */ ms) => { skew += ms; };
        });
        await open(page, WEBGL);
        const state = await page.evaluate(async () => {
            const { player, renderer } = window.__routineDebug;
            player.loadRoutine([{ time: 0, type: 'marker' }, { time: 900, type: 'marker' }]);
            player.play();
            await new Promise((r) => setTimeout(r, 500));
            const before = player.currentTime;
            window.__skip(600_000);
            await new Promise((r) => setTimeout(r, 1500));
            const field = await renderer.getVoxelDataSnapshot();
            return { jumped: player.currentTime - before, finite: field.every(Number.isFinite), max: Math.max(...field.subarray(0, 100_000)) };
        });
        check(state.jumped < 10, `the routine jumped ${state.jumped.toFixed(1)} s`);
        check(state.finite && state.max <= 10, `the field blew up (max ${state.max})`);
        await drawing(page);
        return `routine moved ${state.jumped.toFixed(1)} s across a 600 s gap`;
    } },
    { name: 'offline-after-load', async run(page) {
        await open(page, WEBGL);
        await page.context().setOffline(true);
        for (const tab of await page.$$eval('.tab-btn', (els) => els.map((e) => /** @type {HTMLElement} */ (e).dataset.tab))) await page.click(`.tab-btn[data-tab="${tab}"]`);
        for (const style of [1, 2, 3, 4, 0]) await page.click(`.mode-pill[data-style="${style}"]`);
        await page.click('button[title="Play / Pause"]');
        await toast(page, 'routine-bundled');
        await page.evaluate(() => { const t = /** @type {HTMLInputElement} */ (document.getElementById('live-source-enable')); t.checked = true; t.dispatchEvent(new Event('change', { bubbles: true })); });
        await toast(page, 'onnx-fallback');
        await drawing(page);
        // Back online, the same buttons work without a reload.
        await page.context().setOffline(false);
        await page.click('button[title="Play / Pause"]');
        await page.waitForFunction(() => window.__routineDebug.player.isPlaying, null, { timeout: 30_000 });
        return 'tabs and styles work, downloads fail with a toast, and work again online';
    } },
    { name: 'malformed-files', async run(page) {
        const errors = watchErrors(page, true);
        await open(page, WEBGL);
        const garbage = Buffer.from([0x93, 0x4e, 0x55, 0x4d, 0x50, 0x59, 1, 0, 255, 255, 1, 2]);
        const nan = Buffer.from(new Float32Array(32 ** 3).fill(NaN).buffer);
        /** @type {[string, string, string|Buffer, string][]} */
        const files = [
            ['#bci-tensor-file', 'broken.npy', garbage, 'tensor-import'],
            ['#bci-tensor-file', 'broken.csv', 'not,a\nseries', 'tensor-import'],
            ['#bci-tensor-file', 'nan.bin', nan, 'tensor-import'],
            ['#ai-tensor-file', 'broken.npy', garbage, ''],
            ['#ai-tensor-file', 'words.csv', 'a,b\nc,d', ''],
            ['.nwroutine-gallery input[type=file]', 'broken.nwroutine', '{"format": "nwrout', ''],
            ['.nwroutine-gallery input[type=file]', 'wrong.nwroutine', '{"events": 7}', ''],
            ['#exchange-import-file', 'broken.json', '[{"time": 0,', ''],
        ];
        const messages = [];
        for (const [selector, name, content, reason] of files) {
            await page.evaluate(() => document.querySelectorAll('.nw-toast').forEach((t) => t.remove()));
            await upload(page, selector, name, content);
            const el = await page.waitForSelector(reason ? `.nw-toast[data-reason="${reason}"]` : '.nw-toast', { timeout: 15_000 })
                .catch(() => { throw new Error(`${name} in ${selector}: no message`); });
            const text = (await el.textContent()) ?? '';
            check(!/SyntaxError|TypeError|RangeError|Unexpected|undefined|\[object/.test(text), `${name}: raw error shown: ${text}`);
            messages.push(`${name}: ${text.trim()}`);
        }
        check(!errors.length, errors[0]);
        await drawing(page);
        check(await page.evaluate(async () => (await window.__routineDebug.renderer.getVoxelDataSnapshot()).every(Number.isFinite)), 'NaN reached the field');
        return messages.join('\n         ');
    } },
    { name: 'microphone-denied', async run(page) {
        await page.addInitScript(() => { if (navigator.mediaDevices) navigator.mediaDevices.getUserMedia = async () => { throw new DOMException('Permission denied', 'NotAllowedError'); }; });
        await open(page, WEBGL);
        await page.evaluate(() => document.getElementById('btn-audio-reactivity')?.click());
        const text = await page.waitForSelector('.nw-toast', { timeout: 15_000 }).then((t) => t.textContent());
        check(!/NotAllowedError|DOMException/.test(text ?? ''), `raw error shown: ${text}`);
        await drawing(page);
        return text?.trim();
    } },
    { name: 'garbage-renderer-param', async run(page) {
        await page.addInitScript(() => localStorage.setItem('neuro-weaver-renderer', '"><script>'));
        await open(page, 'renderer=%3Cimg%20src%3Dx%3E');
        await drawing(page);
        return `started on ${await page.evaluate(() => window.__routineDebug.renderer.backendType)}`;
    } },
    { name: 'entry-chunk-missing', async run(page) {
        await page.route(/\/assets\/index-[^/]+\.js$/, (route) => route.abort());
        await page.goto(server.url, { waitUntil: 'load' });
        await card(page, 'entry-failed', 15_000);
        await page.screenshot({ path: join(out, 'entry-failed-card.png') });
    } },
    { name: 'feature-chunk-missing', async run(page) {
        let blocked = true;
        await page.route(/ui-xr-panel-[^/]+\.js$/, (route) => (blocked ? route.abort() : route.continue()));
        await open(page, WEBGL);
        const state = await page.evaluate(() => document.documentElement.dataset.nwFeatures);
        check(state === 'failed:xr', `features: ${state}`);
        await toast(page, 'feature-xr');
        await drawing(page);
        blocked = false;
        check(await page.evaluate(() => !window.__xrDebug), 'the XR panel is wired although its code never arrived');
        await page.click('.tab-btn[data-tab="tab-xr"]');
        await page.waitForFunction(() => Boolean(window.__xrDebug), null, { timeout: 30_000 }).catch(() => { throw new Error('opening the tab did not load the feature'); });
        return 'only that feature is missing, a toast says so, and opening its tab loads it';
    } },
];

/** Page errors (and, unless `warnOnly`, console errors) from now on. @param {Page} page */
function watchErrors(page, warnOnly = false) {
    /** @type {string[]} */
    const errors = [];
    page.on('pageerror', (e) => errors.push(`page error: ${e.message}`));
    if (!warnOnly) page.on('console', (m) => { if (m.type() === 'error') errors.push(`console error: ${m.text()}`); });
    return errors;
}

const queue = CASES.filter((c) => c.name.includes(only));
let failed = 0;
async function worker() {
    for (let c = queue.shift(); c; c = queue.shift()) {
        const context = await browser.newContext({ viewport: { width: 1100, height: 750 } });
        const page = await context.newPage();
        const t0 = Date.now();
        try {
            const detail = await c.run(page);
            console.log(`  ok   ${c.name} (${((Date.now() - t0) / 1000).toFixed(1)} s)${detail ? ` — ${detail}` : ''}`);
        } catch (error) {
            if (error instanceof Skip) { console.log(`  SKIP ${c.name} — ${error.message}`); continue; }
            failed++;
            console.log(`  FAIL ${c.name} (${((Date.now() - t0) / 1000).toFixed(1)} s) — ${String(/** @type {Error} */ (error).message).split('\n')[0]}`);
            await page.screenshot({ path: join(out, `FAIL-${c.name}.png`) }).catch(() => {});
        } finally {
            await context.close();
        }
    }
}
const total = queue.length;
await Promise.all(Array.from({ length: JOBS }, worker));
await browser.close();
await server.stop();
console.log(failed ? `[hardening] ${failed} of ${total} cases failed` : `[hardening] OK — ${total} cases`);
process.exit(failed ? 1 : 0);
