#!/usr/bin/env node
// scripts/bench_frames.mjs
// [Neuro-Weaver] Frame time (p50 / p95) of the built app per style × field
// resolution, with the clipmap's fine brick off and on. The table goes into
// docs/performance.md and the release report.
//
//   npm run build && npm run bench:frames                        # software rendering (SwiftShader): relative numbers only
//   WGSL_ORACLE_GPU=hardware npm run bench:frames                # the real GPU — the numbers that count
//   npm run bench:frames -- https://test.1ink.us/brain-viz/      # a deployed build
//   npm run bench:frames -- --size 480x300                        # what a software renderer can do in a few minutes
//   npm run bench:frames -- --backends webgpu --dims 32 --seconds 5 --json frames.json
//
// `interval` is what a viewer sees: the time between two drawn frames, which
// cannot be below the display's refresh period (16.7 ms at 60 Hz). `GPU` is the
// timestamp-query time of compute + render, `CPU step` the field step of the
// WebGL2 fallback. Automatic resolution and quality changes are off, so every
// row is what it says it is.
import { writeFileSync } from 'node:fs';
import { cpus } from 'node:os';
import { launchBrowser } from './lib/chromium.mjs';
import { serveDist } from './lib/serve-dist.mjs';

const args = process.argv.slice(2);
const option = (name, fallback) => (args.includes(name) ? args[args.indexOf(name) + 1] : fallback);
const list = (name, fallback) => option(name, fallback).split(',');
const url = args.find((a) => /^https?:/.test(a));
const backends = list('--backends', 'webgpu,webgl');
const dims = list('--dims', '32,48,64').map(Number);
const styles = list('--styles', '0,1,2,3,4').map(Number);
const seconds = Number(option('--seconds', '2'));
const json = option('--json', '');
const [width, height] = option('--size', '1280x800').split('x').map(Number);
const STYLE_NAMES = ['Organic', 'Cyber', 'Connectome', 'Heatmap', 'SynaptiX'];
/** At the default distance the brick is not needed and never runs; its cost shows close up. */
const VIEWS = [
    { name: 'default', zoom: 3.5, clipmap: false },
    { name: 'close', zoom: 2.4, clipmap: false },
    { name: 'close + clipmap', zoom: 2.4, clipmap: true },
];
const WARMUP_FRAMES = 3;
const MIN_FRAMES = 10;
/** …unless a frame takes so long that this runs out first; the Frames column shows it. */
const MAX_MS = 10_000;

const server = url ? null : await serveDist();
const base = url ?? server.url;
const browser = await launchBrowser((reason) => { console.error(`[bench] cannot launch a browser — ${reason}`); process.exit(1); });
const rows = [];
let adapter = '';
for (const backend of backends) {
    const page = await browser.newPage({ viewport: { width, height }, deviceScaleFactor: 1 });
    await page.goto(`${base}?autoResolution=0&renderer=${backend}`, { waitUntil: 'load' });
    await page.waitForFunction(() => document.documentElement.dataset.nwFeatures && window.__routineDebug?.renderer?.framesRendered > 3, null, { timeout: 120_000 });
    if (await page.evaluate(() => window.__routineDebug.renderer.backendType) !== backend) {
        console.log(`[bench] SKIP ${backend}: not available here`);
        continue;
    }
    adapter ||= await page.evaluate(() => { const a = window.__routineDebug.renderer.capabilities?.adapter; return [a?.vendor, a?.architecture, a?.device, a?.description].filter(Boolean).join(' '); });
    // SynaptiX draws next to nothing without a partner.
    await page.evaluate(() => { document.getElementById('btn-generate-ai')?.click(); });
    for (const dim of dims) {
        const supported = await page.evaluate((d) => window.__routineDebug.renderer.capabilities.supportedVoxelDims.includes(d), dim);
        if (!supported) { console.log(`[bench] SKIP ${backend} ${dim}³: over this adapter's limits`); continue; }
        await page.evaluate((d) => { const r = window.__routineDebug.renderer; if (r.voxelDim !== d) r.setVoxelDim(d); }, dim);
        for (const style of styles) {
            for (const view of VIEWS.filter((v) => backend === 'webgpu' || v.name === 'default')) {
                const sample = await page.evaluate(async ({ style, view, warmup, minFrames, ms, maxMs }) => {
                    const { renderer: r, player } = window.__routineDebug;
                    player.stop();
                    r.setClipmapOptions({ enabled: view.clipmap, autoQuality: false, patch: true });
                    r.setParams({ style });
                    r.zoom = r.targetZoom = view.zoom;
                    const frame = () => new Promise((resolve) => { requestAnimationFrame(resolve); });
                    // A style's pipelines compile when a frame first asks for them, and it draws
                    // nothing until they are ready: let two frames ask before looking.
                    for (const until = r.framesRendered + 2; r.framesRendered < until;) await frame();
                    while (r.getPipelineStatus?.().compiling?.length) await frame();
                    if (view.clipmap) for (const since = performance.now(); !r.getClipmapState().active && performance.now() - since < 60_000;) await frame();
                    for (const until = r.framesRendered + warmup; r.framesRendered < until;) await frame();
                    const intervals = []; const gpu = []; const cpuStep = [];
                    // Drawn frames, not animation-frame callbacks: those keep coming at the
                    // display's rate while the GPU is behind.
                    const drawn = async () => { const n = r.framesRendered; let t; do { t = await frame(); } while (r.framesRendered === n); return t; };
                    const start = performance.now();
                    let last = await drawn();
                    const [from, simulated] = [last, r.time];
                    while (performance.now() - start < (intervals.length < minFrames ? maxMs : ms)) {
                        const now = await drawn();
                        intervals.push(now - last);
                        last = now;
                        const t = r.getFrameTimings();
                        if (typeof t.totalMs === 'number') gpu.push(t.totalMs);
                        if (typeof t.cpuFieldStepMs === 'number') cpuStep.push(t.cpuFieldStepMs);
                    }
                    // Simulated seconds per real second: 1 unless the steps do not fit (docs/tensor-physics.md §12).
                    const simSpeed = (r.time - simulated) * 1000 / (last - from);
                    return { intervals, gpu, cpuStep, simSpeed, brick: r.getClipmapState().active };
                }, { style, view, warmup: WARMUP_FRAMES, minFrames: MIN_FRAMES, ms: seconds * 1000, maxMs: MAX_MS });
                // Its fiber chunks arrive over many frames; a software adapter may need minutes in a slow style.
                if (view.clipmap && !sample.brick) { console.error(`[bench] ${backend} ${dim}³ ${STYLE_NAMES[style]} ${view.name}: not measured, the brick was not up after 60 s`); continue; }
                const q = (values, p) => { const s = [...values].sort((a, b) => a - b); return s.length ? s[Math.min(s.length - 1, Math.floor(s.length * p))] : null; };
                rows.push({
                    backend, dim, style: STYLE_NAMES[style], view: view.name, frames: sample.intervals.length, simSpeed: sample.simSpeed,
                    intervalP50: q(sample.intervals, 0.5), intervalP95: q(sample.intervals, 0.95),
                    gpuP50: q(sample.gpu, 0.5), gpuP95: q(sample.gpu, 0.95), cpuStepP50: q(sample.cpuStep, 0.5), cpuStepP95: q(sample.cpuStep, 0.95),
                });
                const r = rows[rows.length - 1];
                console.error(`[bench] ${backend} ${dim}³ ${r.style} ${r.view}: ${r.intervalP50.toFixed(1)} / ${r.intervalP95.toFixed(1)} ms`);
            }
        }
    }
    await page.close();
}
const machine = `${cpus()[0].model} × ${cpus().length}, Chromium ${browser.version()}, adapter: ${adapter || 'unknown'}, ${width}×${height} @1x`;
await browser.close();
if (server) await server.stop();

const cell = (a, b) => (a === null ? '—' : `${a.toFixed(1)} / ${b.toFixed(1)}`);
console.log(`Machine: ${machine}\n`);
console.log('| Backend | Field | Style | View | Interval p50 / p95 (ms) | GPU p50 / p95 (ms) | CPU step p50 / p95 (ms) | Simulated s per s | Frames |');
console.log('|---|---|---|---|---|---|---|---|---|');
for (const r of rows) console.log(`| ${r.backend} | ${r.dim}³ | ${r.style} | ${r.view} | ${cell(r.intervalP50, r.intervalP95)} | ${cell(r.gpuP50, r.gpuP95)} | ${cell(r.cpuStepP50, r.cpuStepP95)} | ${r.simSpeed.toFixed(2)} | ${r.frames} |`);
if (json) writeFileSync(json, JSON.stringify({ machine, rows }, null, 2));
process.exit(0);
