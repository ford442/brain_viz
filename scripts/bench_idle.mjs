#!/usr/bin/env node
// scripts/bench_idle.mjs
// [Neuro-Weaver] Main-thread time per animation frame with the app idle, on the
// built dist/ (docs/performance.md).
//
//   npm run build && npm run bench:idle
//   npm run bench:idle -- --renderer webgpu --frames 300 --rounds 7 --json out.json
//
// "ui" holds the renderer (window.__routineDebug.frames), so what is left on the
// main thread each frame is the application's own loop: the number that changes
// when UI code does. "app" lets it draw, on a software GPU, so it is noisier.
// Times are CDP thread time (Performance.getMetrics), the median of the rounds.
import { writeFileSync } from 'node:fs';
import { launchBrowser } from './lib/chromium.mjs';
import { serveDist } from './lib/serve-dist.mjs';

const args = process.argv.slice(2);
const option = (name, fallback) => {
    const i = args.indexOf(`--${name}`);
    return i < 0 ? fallback : args[i + 1];
};
const renderer = option('renderer', 'webgl');
const frames = Number(option('frames', '240'));
const rounds = Number(option('rounds', '7'));
const jsonOut = option('json', '');

const server = await serveDist();
const browser = await launchBrowser((reason) => {
    console.log(`SKIP bench:idle — ${reason}`);
    process.exit(0);
});

const median = (values) => {
    const sorted = [...values].sort((a, b) => a - b);
    return sorted[Math.floor(sorted.length / 2)];
};

try {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    const url = new URL(server.url);
    url.searchParams.set('renderer', renderer);
    url.searchParams.set('autoResolution', '0');
    await page.goto(url.toString(), { waitUntil: 'load', timeout: 120_000 });
    await page.waitForFunction(() => document.documentElement.dataset.nwFeatures === 'ready', null, { timeout: 180_000 });
    const backend = await page.evaluate(() => window.__routineDebug.renderer.backendType);
    await page.waitForTimeout(3000);

    const cdp = await page.context().newCDPSession(page);
    await cdp.send('Performance.enable', { timeDomain: 'threadTicks' });
    const metrics = async () => Object.fromEntries((await cdp.send('Performance.getMetrics')).metrics.map((m) => [m.name, m.value]));

    /** Count `n` animation frames in the page, and what the main thread spent on them. */
    const measure = async (n) => {
        const before = await metrics();
        await page.evaluate((count) => new Promise((resolve) => {
            let seen = 0;
            const tick = () => (++seen >= count ? resolve(null) : requestAnimationFrame(tick));
            requestAnimationFrame(tick);
        }), n);
        const after = await metrics();
        const ms = (name) => ((after[name] - before[name]) * 1000) / n;
        return { script: ms('ScriptDuration'), style: ms('RecalcStyleDuration'), layout: ms('LayoutDuration'), task: ms('TaskDuration') };
    };

    const results = {};
    for (const scenario of ['ui', 'app']) {
        if (scenario === 'ui') await page.evaluate(() => window.__routineDebug.frames.hold());
        else await page.evaluate(() => window.__routineDebug.frames.release());
        await page.waitForTimeout(1000);
        await measure(60); // warm up
        const samples = [];
        for (let i = 0; i < rounds; i++) samples.push(await measure(frames));
        results[scenario] = Object.fromEntries(Object.keys(samples[0]).map((key) => [key, median(samples.map((s) => s[key]))]));
    }

    console.log(`backend ${backend}; ${rounds} rounds of ${frames} frames; ms of main-thread time per frame (median)`);
    console.log('scenario  script   style    layout   task');
    for (const [name, r] of Object.entries(results)) {
        console.log(`${name.padEnd(9)} ${['script', 'style', 'layout', 'task'].map((k) => r[k].toFixed(4).padEnd(8)).join(' ')}`);
    }
    if (jsonOut) writeFileSync(jsonOut, `${JSON.stringify({ backend, frames, rounds, results }, null, 2)}\n`);
} finally {
    await browser.close();
    await server.stop();
}
