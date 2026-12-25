#!/usr/bin/env node
// scripts/ui-audit.mjs
// [Neuro-Weaver] UI/UX audit: the release-sequence screenshot matrix and the
// layout invariants behind it. Drives the built app (dist/, or any URL) in
// headless Chromium and, for every style × viewport, checks the *default* chrome:
//
//   - no two visible panels overlap (control panel / sheet, shortcuts panel,
//     Director HUD, toasts, the help button);
//   - at least 50 % of the viewport shows the canvas (sampled with
//     elementFromPoint, so a translucent panel still counts as covering it),
//     and the canvas actually has a brain on it (scripts/lib/pixels.mjs);
//   - no horizontal scroll.
//
// Plus the designed loading / error states (blocked .onnx, no navigator.gpu,
// malformed .nwroutine import, denied microphone).
//
//   npm run build && npm run ui:audit
//   npm run ui:audit -- https://test.1ink.us/brain-viz/ --out ui-audit-out
//   npm run ui:audit -- --renderers webgl --sizes 1280x800
//
// Exit 0 = every invariant held, 1 = a failure (the report says which).
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { launchBrowser } from './lib/chromium.mjs';
import { ROOT } from './lib/dev-server.mjs';
import { serveDist } from './lib/serve-dist.mjs';
import { analyzeFrame, decodePng, MIN_DRAWN_FRACTION } from './lib/pixels.mjs';

const STYLES = [
    { style: 0, name: 'organic' },
    { style: 1, name: 'cyber' },
    { style: 2, name: 'connectome' },
    { style: 3, name: 'heatmap' },
    { style: 4, name: 'synaptix' },
];
const ALL_SIZES = ['1920x1080', '1280x800', '768x1024', '390x844'];
const MIN_CANVAS_FRACTION = 0.5;

/**
 * Known rendering issues this audit reports as WARN instead of FAIL. Kept short,
 * each with a reason; fix the issue and delete the entry, never add one to make
 * a layout failure go away (layout failures are never listed here).
 */
const KNOWN_DIM = [
    {
        renderer: 'webgpu', style: 'synaptix',
        reason: 'WebGPU SynaptiX is near-black until an AI pattern is generated (see verification/goldens/style-synaptix.png); the idle look is a WGSL follow-up.',
    },
];

/** Visible app chrome checked for overlap. Popovers opened by the user are not "default". */
const CHROME_SELECTORS = ['#controls', '.legend-panel.open', '#director-tools:not([hidden])', '.fab-help', '#loading-overlay.visible', '.nw-toast.show', '.pipeline-compile-status.visible'];

function parseArgs(argv) {
    const opts = { url: '', out: join(ROOT, 'ui-audit-out'), renderers: ['webgpu', 'webgl'], sizes: ALL_SIZES, states: true, help: false };
    for (let i = 0; i < argv.length; i++) {
        const a = argv[i];
        if (a === '--out') opts.out = argv[++i];
        else if (a === '--renderers') opts.renderers = argv[++i].split(',');
        else if (a === '--sizes') opts.sizes = argv[++i].split(',');
        else if (a === '--no-states') opts.states = false;
        else if (a === '-h' || a === '--help') opts.help = true;
        else if (!a.startsWith('--')) opts.url = a;
    }
    return opts;
}

/** @param {import('playwright').Page} page */
async function waitForApp(page) {
    await page.waitForFunction(() => {
        const r = /** @type {any} */ (window).__routineDebug?.renderer;
        return (r && r.framesRendered > 5) || document.getElementById('error')?.classList.contains('visible');
    }, null, { timeout: 120_000 });
}

/** @param {import('playwright').Page} page */
async function measureLayout(page, selectors) {
    return page.evaluate(({ selectors }) => {
        const vw = window.innerWidth;
        const vh = window.innerHeight;
        const visible = (el) => {
            const cs = getComputedStyle(el);
            if (cs.display === 'none' || cs.visibility === 'hidden' || Number(cs.opacity) < 0.05) return false;
            const r = el.getBoundingClientRect();
            return r.width > 1 && r.height > 1 && r.right > 0 && r.bottom > 0 && r.left < vw && r.top < vh;
        };
        const boxes = [];
        for (const sel of selectors) {
            for (const el of document.querySelectorAll(sel)) {
                if (!visible(el)) continue;
                const r = el.getBoundingClientRect();
                boxes.push({ sel, x: r.left, y: r.top, w: r.width, h: r.height });
            }
        }
        const overlaps = [];
        for (let i = 0; i < boxes.length; i++) {
            for (let j = i + 1; j < boxes.length; j++) {
                const a = boxes[i], b = boxes[j];
                const ix = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
                const iy = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
                if (ix > 1 && iy > 1) overlaps.push(`${a.sel} ∩ ${b.sel} (${Math.round(ix)}×${Math.round(iy)}px)`);
            }
        }
        const canvas = document.getElementById('canvas');
        const N = 48;
        let hits = 0;
        for (let gy = 0; gy < N; gy++) {
            for (let gx = 0; gx < N; gx++) {
                const el = document.elementFromPoint((gx + 0.5) * vw / N, (gy + 0.5) * vh / N);
                if (el === canvas) hits++;
            }
        }
        const doc = document.documentElement;
        return {
            boxes,
            overlaps,
            canvasFraction: hits / (N * N),
            horizontalScroll: doc.scrollWidth > vw + 1 || document.body.scrollWidth > vw + 1,
            version: document.querySelector('#controls h2')?.textContent?.trim() ?? '',
        };
    }, { selectors });
}

async function main() {
    const opts = parseArgs(process.argv.slice(2));
    if (opts.help) {
        console.log('usage: npm run ui:audit -- [url] [--renderers webgpu,webgl] [--sizes 1280x800,...] [--no-states] [--out dir]');
        return 0;
    }
    let server = null;
    let base = opts.url;
    if (!base) {
        server = await serveDist();
        base = server.url;
    }
    if (!base.endsWith('/')) base += '/';
    mkdirSync(join(opts.out, 'matrix'), { recursive: true });
    mkdirSync(join(opts.out, 'states'), { recursive: true });

    const proxy = process.env.HTTPS_PROXY || process.env.https_proxy || '';
    const remote = !/^(localhost|127\.0\.0\.1|\[::1\])$/.test(new URL(base).hostname);
    const browser = await launchBrowser((reason) => { console.error(`[ui-audit] cannot launch a browser — ${reason}`); process.exit(1); },
        proxy && remote ? [`--proxy-server=${proxy}`] : []);
    const report = { url: base, matrix: /** @type {any[]} */ ([]), states: /** @type {any[]} */ ([]), ok: true };
    const fail = (msg) => { report.ok = false; console.log(`  FAIL ${msg}`); };

    try {
        for (const renderer of opts.renderers) {
            for (const size of opts.sizes) {
                const [width, height] = size.split('x').map(Number);
                const context = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: 1, hasTouch: width < 768, isMobile: width < 768 });
                const page = await context.newPage();
                const url = new URL(base);
                url.searchParams.set('renderer', renderer);
                await page.goto(url.toString(), { waitUntil: 'load', timeout: 120_000 });
                await waitForApp(page);
                const backend = await page.evaluate(() => /** @type {any} */ (window).__routineDebug?.renderer?.backendType ?? 'none');
                for (const style of STYLES) {
                    // The mode pills (not the 1-5 hotkeys, which also start a mini-routine
                    // that moves the camera): the default state, in each style. Clicked from
                    // script because on a phone the panel that holds them starts collapsed.
                    await page.evaluate((i) => /** @type {HTMLElement} */ (document.querySelector(`.mode-pill[data-style="${i}"]`))?.click(), style.style);
                    await page.waitForFunction(() => !document.querySelector('.pipeline-compile-status.visible'), null, { timeout: 60_000 }).catch(() => {});
                    await page.waitForTimeout(1200);
                    const m = await measureLayout(page, CHROME_SELECTORS);
                    // Canvas only (chrome hidden). A headless WebGPU capture can catch a frame
                    // between presents, so take the best of three.
                    const hide = await page.addStyleTag({ content: 'body > *:not(canvas), body > *:not(canvas) * { visibility: hidden !important; }' });
                    let drawn = 0;
                    for (let attempt = 0; attempt < 3 && drawn < MIN_DRAWN_FRACTION * 2; attempt++) {
                        if (attempt) await page.waitForTimeout(400);
                        drawn = Math.max(drawn, analyzeFrame(decodePng(await page.screenshot())).drawnFraction);
                    }
                    await hide.evaluate((el) => el.remove());
                    m.drawnFraction = drawn;
                    const file = join(opts.out, 'matrix', `${renderer}-${size}-${style.name}.png`);
                    await page.screenshot({ path: file });
                    const row = { renderer, backend, size, style: style.name, ...m, file };
                    report.matrix.push(row);
                    const tag = `${renderer}(${backend}) ${size} ${style.name}`;
                    console.log(`[ui-audit] ${tag}: canvas ${(m.canvasFraction * 100).toFixed(0)}% visible, ${(drawn * 100).toFixed(0)}% drawn, ${m.overlaps.length} overlaps, hscroll=${m.horizontalScroll}`);
                    if (m.overlaps.length) fail(`${tag}: overlapping panels: ${m.overlaps.join('; ')}`);
                    if (m.canvasFraction < MIN_CANVAS_FRACTION) fail(`${tag}: only ${(m.canvasFraction * 100).toFixed(0)}% of the viewport shows the brain`);
                    if (m.horizontalScroll) fail(`${tag}: horizontal scroll`);
                    if (drawn < MIN_DRAWN_FRACTION) {
                        const known = KNOWN_DIM.find((k) => k.renderer === backend && k.style === style.name);
                        if (known) {
                            row.warning = known.reason;
                            console.log(`  WARN ${tag}: ${(drawn * 100).toFixed(1)}% drawn — known issue: ${known.reason}`);
                        } else {
                            fail(`${tag}: the canvas is blank (${(drawn * 100).toFixed(1)}% drawn)`);
                        }
                    }
                }
                await context.close();
            }
        }
        if (opts.states) await runStates(browser, base, opts.out, report, fail);
    } finally {
        await browser.close();
        await server?.stop();
    }
    writeFileSync(join(opts.out, 'ui-audit-report.json'), JSON.stringify(report, null, 2));
    console.log(`\n[ui-audit] ${report.ok ? 'PASS' : 'FAIL'} — report: ${join(opts.out, 'ui-audit-report.json')}`);
    return report.ok ? 0 : 1;
}

/**
 * The designed loading / empty / error states, each forced the way the #441
 * smoke harness forces them.
 */
async function runStates(browser, base, out, report, fail) {
    const shot = async (page, name) => page.screenshot({ path: join(out, 'states', `${name}.png`) });
    const newPage = async (extra = {}) => {
        const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1, ...extra });
        return { context, page: await context.newPage() };
    };
    const record = (name, ok, detail) => {
        report.states.push({ name, ok, detail });
        console.log(`[ui-audit] state ${name}: ${ok ? 'ok' : 'FAIL'} — ${detail}`);
        if (!ok) fail(`state ${name}: ${detail}`);
    };

    // The model is fetched when AI dreaming is first turned on (SynaptiX tab, Live Source).
    const startDreaming = (page) => page.evaluate(() => {
        const toggle = /** @type {HTMLInputElement} */ (document.getElementById('live-source-enable'));
        toggle.checked = true;
        toggle.dispatchEvent(new Event('change', { bubbles: true }));
    });

    // 1. Loading overlay: hold the ONNX model so the overlay is caught mid-load.
    {
        const { context, page } = await newPage();
        let release;
        const held = new Promise((r) => { release = r; });
        await page.route(/\.onnx(\?|$)/, async (route) => { await held; await route.continue(); });
        await page.goto(base, { waitUntil: 'domcontentloaded' });
        try {
            await waitForApp(page);
            await startDreaming(page);
            // The model row: the renderer is up and the (held) .onnx download is pending.
            await page.waitForSelector('#loading-overlay.visible [data-task="model"]', { timeout: 60_000 });
            await page.waitForTimeout(800);
            const text = await page.textContent('#loading-overlay');
            await shot(page, 'loading-overlay');
            record('loading', true, text.replace(/\s+/g, ' ').trim().slice(0, 140));
        } catch (err) {
            record('loading', false, `no #loading-overlay.visible: ${err.message.split('\n')[0]}`);
        }
        release();
        await context.close();
    }

    // 1b. Touch on a phone: one-finger drag rotates, pinch zooms, the sheet opens and closes.
    {
        const { context, page } = await newPage({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
        const url = new URL(base); url.searchParams.set('renderer', 'webgl');
        await page.goto(url.toString(), { waitUntil: 'load' });
        await waitForApp(page);
        const cdp = await context.newCDPSession(page);
        const touch = (type, points) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: points.map(([x, y], id) => ({ x, y, id })) });
        const cam = () => page.evaluate(() => { const r = /** @type {any} */ (window).__routineDebug.renderer; return { ry: r.targetRotation.y, zoom: r.targetZoom }; });
        const before = await cam();
        await touch('touchStart', [[195, 300]]);
        for (let i = 1; i <= 8; i++) await touch('touchMove', [[195 + i * 12, 300]]);
        await touch('touchEnd', []);
        const afterDrag = await cam();
        await touch('touchStart', [[150, 400], [240, 400]]);
        for (let i = 1; i <= 8; i++) await touch('touchMove', [[150 - i * 8, 400], [240 + i * 8, 400]]);
        await touch('touchEnd', []);
        const afterPinch = await cam();
        const rotated = Math.abs(afterDrag.ry - before.ry) > 0.2;
        const zoomed = afterPinch.zoom < afterDrag.zoom - 0.2;
        record('touch-rotate', rotated, `targetRotation.y ${before.ry.toFixed(2)} -> ${afterDrag.ry.toFixed(2)}`);
        record('touch-pinch-zoom', zoomed, `targetZoom ${afterDrag.zoom.toFixed(2)} -> ${afterPinch.zoom.toFixed(2)}`);
        await page.tap('#controls-toggle');
        await page.waitForTimeout(400);
        const open = await page.evaluate(() => !document.getElementById('controls').classList.contains('collapsed'));
        await shot(page, 'phone-sheet-open');
        const hscroll = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1);
        await page.tap('#controls-toggle');
        await page.waitForTimeout(300);
        const closed = await page.evaluate(() => document.getElementById('controls').classList.contains('collapsed'));
        record('phone-sheet', open && closed && !hscroll, `opens: ${open}, closes: ${closed}, horizontal scroll while open: ${hscroll}`);
        await context.close();
    }

    // 1c. Keyboard only: Tab to the panel toggle, collapse/expand it; Tab to a mode pill, Enter.
    {
        const { context, page } = await newPage();
        const url = new URL(base); url.searchParams.set('renderer', 'webgl');
        await page.goto(url.toString(), { waitUntil: 'load' });
        await waitForApp(page);
        const focusTo = async (selector, max = 40) => {
            for (let i = 0; i < max; i++) {
                await page.keyboard.press('Tab');
                if (await page.evaluate((sel) => document.activeElement?.matches(sel), selector)) return true;
            }
            return false;
        };
        const toggleFocused = await focusTo('#controls-toggle');
        await page.keyboard.press('Enter');
        const collapsed = await page.evaluate(() => document.getElementById('controls').classList.contains('collapsed'));
        await page.keyboard.press('Enter');
        const expanded = await page.evaluate(() => !document.getElementById('controls').classList.contains('collapsed'));
        const pillFocused = await focusTo('.mode-pill[data-style="1"]');
        await page.keyboard.press('Enter');
        await page.waitForTimeout(300);
        const style = await page.evaluate(() => Math.round(/** @type {any} */ (window).__routineDebug.renderer.params.style));
        const sectionFocused = await focusTo('.section-header:not(.expanded)', 80);
        await page.keyboard.press('Enter');
        const sectionOpened = await page.evaluate(() => document.activeElement?.classList.contains('expanded'));
        await shot(page, 'keyboard-focus');
        record('keyboard', toggleFocused && collapsed && expanded && pillFocused && style === 1 && sectionFocused && sectionOpened,
            `toggle focus ${toggleFocused}, collapse ${collapsed}/${expanded}, pill focus ${pillFocused} -> style ${style}, section ${sectionFocused}/${sectionOpened}`);
        await context.close();
    }

    // 2. ONNX blocked -> synthetic fallback toast.
    {
        const { context, page } = await newPage();
        await page.route(/\.onnx(\?|$)/, (route) => route.abort('blockedbyclient'));
        await page.goto(base, { waitUntil: 'load' });
        try {
            await waitForApp(page);
            await startDreaming(page);
            await page.waitForSelector('.nw-toast.show[data-reason="onnx-fallback"]', { timeout: 60_000 });
            const text = await page.textContent('.nw-toast.show[data-reason="onnx-fallback"]');
            await shot(page, 'onnx-blocked-toast');
            record('onnx-blocked', !/Error:|TypeError|at \w+ \(/.test(text), text.trim());
        } catch (err) {
            record('onnx-blocked', false, `no fallback toast: ${err.message.split('\n')[0]}`);
        }
        await context.close();
    }

    // 3. No navigator.gpu -> WebGL2 fallback, labelled as the debug renderer.
    {
        const { context, page } = await newPage();
        await page.addInitScript(() => { Object.defineProperty(navigator, 'gpu', { value: undefined, configurable: true }); });
        await page.goto(base, { waitUntil: 'load' });
        await waitForApp(page);
        await page.waitForTimeout(1500);
        const badge = await page.evaluate(() => document.querySelector('.renderer-badge')?.textContent?.trim() ?? '');
        await shot(page, 'no-webgpu-webgl-fallback');
        record('no-webgpu', /WebGL2/.test(badge), `renderer badge: "${badge}"`);
        await context.close();
    }

    // 4. No WebGPU and no WebGL2 -> the designed unsupported card.
    {
        const { context, page } = await newPage();
        await page.addInitScript(() => {
            Object.defineProperty(navigator, 'gpu', { value: undefined, configurable: true });
            const real = HTMLCanvasElement.prototype.getContext;
            HTMLCanvasElement.prototype.getContext = function (type, ...rest) {
                return /webgl/i.test(String(type)) ? null : real.call(this, type, ...rest);
            };
        });
        await page.goto(base, { waitUntil: 'load' });
        await page.waitForSelector('#error.visible', { timeout: 60_000 });
        const text = await page.textContent('#error');
        await shot(page, 'unsupported-browser');
        record('unsupported', /WebGPU|WebGL2/.test(text), text.replace(/\s+/g, ' ').trim().slice(0, 160));
        await context.close();
    }

    // 5. Malformed .nwroutine import -> a designed message, no raw exception.
    {
        const { context, page } = await newPage();
        const url = new URL(base); url.searchParams.set('renderer', 'webgl');
        await page.goto(url.toString(), { waitUntil: 'load' });
        await waitForApp(page);
        await page.click('.tab-btn[data-tab="tab-exchange"]');
        const input = await page.$('input[type=file][accept*="nwroutine"]');
        if (!input) {
            record('malformed-nwroutine', false, 'no .nwroutine file input found');
        } else {
            await input.setInputFiles({ name: 'broken.nwroutine', mimeType: 'application/json', buffer: Buffer.from('{ "format": "nwroutine", oops') });
            await page.waitForSelector('.nw-toast.show[data-kind="error"]', { timeout: 10_000 }).catch(() => {});
            await page.waitForTimeout(400);
            const text = await page.evaluate(() => document.querySelector('.nw-toast.show[data-kind="error"]')?.textContent?.trim() ?? '');
            await shot(page, 'malformed-nwroutine');
            record('malformed-nwroutine', !!text && !/SyntaxError|Unexpected token|at position/.test(text), text ? `toast: "${text}"` : 'no error toast');
        }
        await context.close();
    }

    // 6. Microphone denied -> a designed message.
    {
        const { context, page } = await newPage({ permissions: [] });
        await page.addInitScript(() => {
            const deny = () => Promise.reject(new DOMException('Permission denied', 'NotAllowedError'));
            if (navigator.mediaDevices) navigator.mediaDevices.getUserMedia = deny;
        });
        const url = new URL(base); url.searchParams.set('renderer', 'webgl');
        await page.goto(url.toString(), { waitUntil: 'load' });
        await waitForApp(page);
        const clicked = await page.evaluate(() => {
            const btn = document.getElementById('btn-audio-reactivity');
            if (!btn) return false;
            btn.click();
            return true;
        });
        await page.waitForSelector('.nw-toast.show[data-kind="error"]', { timeout: 10_000 }).catch(() => {});
        const text = await page.evaluate(() => document.querySelector('.nw-toast.show[data-kind="error"]')?.textContent?.trim() ?? '');
        await shot(page, 'microphone-denied');
        record('microphone-denied', clicked && !!text && !/NotAllowedError|DOMException/.test(text), clicked ? (text ? `toast: "${text}"` : 'no error toast') : 'no #btn-audio-reactivity');
        await context.close();
    }
}

main().then((code) => process.exit(code), (err) => { console.error(err); process.exit(1); });
