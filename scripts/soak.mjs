#!/usr/bin/env node
// scripts/soak.mjs
// [Neuro-Weaver] Leak check: a looping routine while styles, field resolutions
// and stimuli keep changing. The JS heap (after a forced GC), the DOM and the
// number of live GPU objects must level off, and renderer.destroy() must leave
// no GPU object behind.
//
//   npm run build && npm run soak                          # 30 minutes, both backends side by side
//   npm run soak -- --minutes 3 --backends webgl           # a quick look
//   npm run soak -- --out soak-out                         # soak.json + soak.svg (the graph)
//
// GPU objects are counted by wrapping GPUDevice.create*/destroy() and the WebGL
// create*/delete* pairs before the app loads. Every sample is taken in the same
// state (32³, Organic), once per cycle. Exit 1 on growth: see `judge()`.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { launchBrowser } from './lib/chromium.mjs';
import { serveDist } from './lib/serve-dist.mjs';
import { soakSvg } from './lib/soak-chart.mjs';

const args = process.argv.slice(2);
const option = (name, fallback) => (args.includes(name) ? args[args.indexOf(name) + 1] : fallback);
const minutes = Number(option('--minutes', '30'));
const backends = option('--backends', 'webgpu,webgl').split(',');
const out = resolve(option('--out', 'soak-out'));
/** Caches (shader variants, routine data, JIT) fill during the first part of the run. */
const WARMUP_FRACTION = 0.2;
const MAX_HEAP_GROWTH_MB_PER_HOUR = 8;
mkdirSync(out, { recursive: true });

/** Runs in the page before any app code. */
function countGpuObjects() {
    /** @type {Record<string, number>} */
    const live = {};
    const add = (kind, n) => { live[kind] = (live[kind] ?? 0) + n; };
    /** @type {any} */ (window).__gpuLive = live;
    const wrapGPU = () => {
        const D = globalThis.GPUDevice?.prototype;
        if (!D) return;
        /** @type {WeakMap<object, { kind: string, device: object }>} */
        const known = new WeakMap();
        /** @type {WeakMap<object, Record<string, number>>} */
        const perDevice = new WeakMap();
        for (const [create, kind, Type] of [['createBuffer', 'buffers', GPUBuffer], ['createTexture', 'textures', GPUTexture], ['createQuerySet', 'querySets', GPUQuerySet]]) {
            const real = D[create];
            D[create] = function (...a) {
                const object = real.apply(this, a);
                known.set(object, { kind, device: this });
                add(kind, 1);
                const mine = perDevice.get(this) ?? {};
                mine[kind] = (mine[kind] ?? 0) + 1;
                perDevice.set(this, mine);
                return object;
            };
            const destroy = Type.prototype.destroy;
            Type.prototype.destroy = function () {
                const entry = known.get(this);
                if (entry) { known.delete(this); add(kind, -1); const mine = perDevice.get(entry.device); if (mine) mine[kind]--; }
                return destroy.call(this);
            };
        }
        // Destroying the device frees whatever is left on it: reported separately, as `stranded`.
        const destroyDevice = D.destroy;
        D.destroy = function () {
            const mine = perDevice.get(this) ?? {};
            for (const [kind, n] of Object.entries(mine)) { add(kind, -n); add('stranded', n); }
            perDevice.set(this, {});
            return destroyDevice.call(this);
        };
    };
    const wrapGL = () => {
        const G = globalThis.WebGL2RenderingContext?.prototype;
        if (!G) return;
        const known = new WeakSet();
        for (const kind of ['Buffer', 'Texture', 'VertexArray', 'Program', 'Shader', 'Framebuffer', 'Renderbuffer']) {
            const create = G[`create${kind}`];
            G[`create${kind}`] = function (...a) { const o = create.apply(this, a); if (o) { known.add(o); add(`gl${kind}s`, 1); } return o; };
            const remove = G[`delete${kind}`];
            G[`delete${kind}`] = function (o) { if (o && known.has(o)) { known.delete(o); add(`gl${kind}s`, -1); } return remove.call(this, o); };
        }
    };
    wrapGPU();
    wrapGL();
}

/** Least-squares slope of y over x. @param {number[]} x @param {number[]} y */
function slope(x, y) {
    const mx = x.reduce((a, b) => a + b, 0) / x.length;
    const my = y.reduce((a, b) => a + b, 0) / y.length;
    const den = x.reduce((s, v) => s + (v - mx) ** 2, 0);
    return den ? x.reduce((s, v, i) => s + (v - mx) * (y[i] - my), 0) / den : 0;
}

/** @param {any[]} samples */
function judge(samples) {
    const settled = samples.filter((s) => s.minute >= minutes * WARMUP_FRACTION);
    const x = settled.map((s) => s.minute);
    const heapPerHour = slope(x, settled.map((s) => s.heapMB)) * 60;
    const half = Math.floor(settled.length / 2);
    const peak = (part, key) => Math.max(...part.map((s) => s[key]));
    const problems = [];
    if (settled.length < 6) problems.push(`only ${settled.length} samples after warm-up; run longer`);
    // The slope of a short run is mostly noise: judge what it would add up to over this run too.
    if (heapPerHour > MAX_HEAP_GROWTH_MB_PER_HOUR && (heapPerHour * minutes) / 60 > 3) problems.push(`the heap grows by ${heapPerHour.toFixed(1)} MB per hour`);
    for (const key of ['gpuObjects', 'domNodes', 'listeners']) {
        const [before, after] = [peak(settled.slice(0, half), key), peak(settled.slice(half), key)];
        if (after > before * 1.02 + 2) problems.push(`${key} still growing: peak ${before} in the first half, ${after} in the second`);
    }
    return { heapPerHour, problems };
}

/** @param {string} backend @param {string} base */
async function soak(backend, base) {
    const browser = await launchBrowser((reason) => { console.error(`[soak] cannot launch a browser — ${reason}`); process.exit(1); }, ['--js-flags=--expose-gc']);
    const page = await browser.newPage({ viewport: { width: 640, height: 480 } });
    /** @type {string[]} */
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
    await page.addInitScript(countGpuObjects);
    await page.goto(`${base}?autoResolution=0&renderer=${backend}`, { waitUntil: 'load' });
    await page.waitForFunction(() => document.documentElement.dataset.nwFeatures && window.__routineDebug?.renderer?.framesRendered > 2, null, { timeout: 180_000 });
    if (await page.evaluate(() => window.__routineDebug.renderer.backendType) !== backend) {
        await browser.close();
        console.log(`[soak] SKIP ${backend}: not available here`);
        return null;
    }
    const cdp = await page.context().newCDPSession(page);
    await cdp.send('Performance.enable');
    const drawn = (n) => page.evaluate(async (k) => { const r = window.__routineDebug.renderer; const s = r.framesRendered; const t = performance.now(); while (r.framesRendered < s + k && performance.now() - t < 20_000) await new Promise(requestAnimationFrame); }, n);

    // A looping routine that touches the field, camera, params and the lerp engine.
    await page.evaluate(async () => {
        const { player } = window.__routineDebug;
        player.loadRoutine([
            { time: 0, type: 'stimulus', target: 'frontal', intensity: 1 },
            { time: 1, type: 'camera', target: 'occipital', duration: 1 },
            { time: 2, type: 'param', key: 'amplitude', value: 0.6 },
            { time: 2.5, type: 'stimulus', target: 'temporal', intensity: 1 },
            { time: 3.5, type: 'calm' },
            { time: 4, type: 'camera', target: 'frontal', duration: 1 },
            { time: 5, type: 'marker', name: 'loop' },
        ], true);
        player.play();
    });

    const samples = [];
    const started = Date.now();
    const minute = () => (Date.now() - started) / 60_000;
    let cycles = 0;
    while (minute() < minutes) {
        for (const dim of [48, 64, 32]) {
            await page.evaluate((d) => { const r = window.__routineDebug.renderer; if (r.capabilities.supportedVoxelDims.includes(d) && r.voxelDim !== d) r.setVoxelDim(d); }, dim);
            for (const style of dim === 32 ? [1, 2, 3, 4, 0] : [4, 0]) {
                await page.evaluate((s) => /** @type {HTMLElement} */ (document.querySelector(`.mode-pill[data-style="${s}"]`)).click(), style);
                await drawn(2);
            }
            await page.evaluate(() => { document.getElementById('stim-random')?.click(); document.getElementById('btn-generate-ai')?.click(); });
        }
        cycles++;
        // Same state every time, garbage collected twice (finalizers run after the first).
        await drawn(1);
        await cdp.send('HeapProfiler.collectGarbage');
        await cdp.send('HeapProfiler.collectGarbage');
        const metrics = Object.fromEntries((await cdp.send('Performance.getMetrics')).metrics.map((m) => [m.name, m.value]));
        const live = await page.evaluate(() => ({ .../** @type {any} */ (window).__gpuLive }));
        const card = await page.evaluate(() => /** @type {HTMLElement|null} */ (document.querySelector('#error.visible'))?.dataset.reason ?? '');
        if (card) { errors.push(`error card "${card}"`); break; }
        samples.push({
            minute: Number(minute().toFixed(2)), heapMB: Number((metrics.JSHeapUsedSize / 1e6).toFixed(2)),
            domNodes: metrics.Nodes, listeners: metrics.JSEventListeners,
            gpuObjects: Object.values(live).reduce((a, b) => a + b, 0), live,
        });
        if (cycles % 10 === 1) { const s = samples[samples.length - 1]; console.log(`[soak] ${backend} ${s.minute.toFixed(1)} min: heap ${s.heapMB} MB, GPU objects ${s.gpuObjects}, DOM ${s.domNodes}, listeners ${s.listeners}`); }
    }

    const loops = await page.evaluate(() => window.__routineDebug.player.isPlaying);
    const left = await page.evaluate(async () => {
        window.__routineDebug.player.stop();
        window.__routineDebug.renderer.destroy();
        await new Promise((r) => setTimeout(r, 500));
        return /** @type {any} */ (window).__gpuLive;
    });
    await browser.close();
    const verdict = judge(samples);
    if (!loops) verdict.problems.push('the looping routine stopped');
    const leftovers = Object.entries(left).filter(([, n]) => n !== 0);
    if (leftovers.length) verdict.problems.push(`destroy() left GPU objects: ${JSON.stringify(Object.fromEntries(leftovers))}`);
    if (errors.length) verdict.problems.push(`${errors.length} error(s): ${errors[0].split('\n')[0]}`);
    const last = samples[samples.length - 1];
    console.log(`[soak] ${backend}: ${cycles} cycles (${cycles * 9} style and ${cycles * 3} resolution switches) in ${minutes} min; heap ${last?.heapMB} MB at the end, trend ${verdict.heapPerHour >= 0 ? '+' : ''}${verdict.heapPerHour.toFixed(1)} MB/h; ${last?.gpuObjects} GPU objects, 0 expected after destroy()`);
    for (const p of verdict.problems) console.log(`[soak]   FAIL ${backend}: ${p}`);
    return { backend, minutes, cycles, samples, left, ...verdict };
}

const server = await serveDist();
const results = (await Promise.all(backends.map((b) => soak(b, server.url)))).filter((r) => r !== null);
await server.stop();
writeFileSync(join(out, 'soak.json'), JSON.stringify(results, null, 1));
if (results.length) writeFileSync(join(out, 'soak.svg'), soakSvg(results));
const bad = results.some((r) => r.problems.length);
console.log(bad ? '[soak] FAIL' : `[soak] OK — ${out}`);
process.exit(bad ? 1 : 0);
