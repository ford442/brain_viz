// verification/verify_field_stats.mjs
// [Telemetry] Browser checks for the field statistics (docs/field-telemetry.md)
// in the real app, on WebGPU (SwiftShader) and the WebGL2 fallback:
//
//   accuracy   the GPU pass agrees with the CPU twin on the same field, at 32³,
//              48³ and 64³ over the procedural and the shells atlas
//   SynaptiX   human energy rises above 0 after a stimulus, with sonification
//              and recording off
//   ring       frames keep coming while no readback ever completes, and samples
//              resume afterwards; the same across reinitialize()
//   highlight  tinting a region changes the picture, clearing it changes it back
//   Scope tab  draws, lights up the region pointed at, exports a CSV
//   health     no GPU validation error, no page error
//
//   node verification/verify_field_stats.mjs          (SHOTS=<dir> keeps the Scope screenshots)
//
// SKIP (exit 0) without a WebGPU adapter unless REQUIRE_WEBGPU=1; the WebGL2
// checks still run.
import { launchBrowser } from '../scripts/lib/chromium.mjs';
import { startDevServer } from '../scripts/lib/dev-server.mjs';

const PORT = Number(process.env.PORT || 5193);
const REQUIRE = process.env.REQUIRE_WEBGPU === '1';
/** docs/field-telemetry.md: absolute, on statistics that are all of order 1 or less. */
const TOLERANCE = 2e-5;
let failures = 0;
const check = (ok, label, detail = '') => {
    console.log(`[verify_field_stats] ${ok ? 'ok  ' : 'FAIL'} ${label}${detail ? ` — ${detail}` : ''}`);
    if (!ok) failures++;
};

/** @param {string} reason @returns {never} */
function skip(reason) {
    console.warn(`\n!!! verify_field_stats SKIPPED — ${reason}\n`);
    process.exit(REQUIRE ? 1 : 0);
}

/** In-page: the largest difference between a published sample and the CPU twin on the same field. */
async function compare({ dim, atlasId, atlasModule }) {
    const { renderer, frames } = window.__routineDebug;
    const { computeFieldStats } = await import('/src/telemetry/field-stats.js');
    const { makeShellAtlas } = await import(atlasModule);
    frames.hold();
    if (renderer.voxelDim !== dim) renderer.setVoxelDim(dim);
    renderer.setRegionAtlas(atlasId === 'shells' ? makeShellAtlas(dim) : null);
    const ai = Float32Array.from({ length: dim ** 3 }, (_, i) => ((Math.imul(i, 1103515245) >>> 16) & 255) / 255);
    renderer.resetActivity(); // clears the partner field too on WebGL2
    renderer.setPartnerTensorData(ai);
    for (const at of [[0, 0, 1.2], [0, 0, -1.2], [1, 0, 0], [0, 1, 0], [-0.3, 0.2, 0.1]]) renderer.injectStimulus(...at, 1.5, 0.4, 0.5);
    let sample = null;
    const stop = renderer.subscribeFieldStats((stats) => { sample = stats; }, { hz: 60 });
    for (let i = 0; i < 40; i++) {
        await frames.step(1);
        await new Promise((resolve) => setTimeout(resolve, 5));
        if (i > 8 && sample?.time === renderer.simClock.time) break;
    }
    stop();
    if (sample?.time !== renderer.simClock.time) return { error: `no sample of the newest field (sample ${sample?.time}, clock ${renderer.simClock.time})` };
    const expected = computeFieldStats(await renderer.getVoxelDataSnapshot(), ai, renderer.getRegionAtlas(), sample.time);
    let worst = 0;
    let where = '';
    const diff = (a, b, path) => {
        if (typeof a === 'number') {
            if (!(Math.abs(a - b) <= worst)) { worst = Math.abs(a - b); where = `${path}: ${a} vs ${b}`; }
        } else if (a && b && typeof b === 'object') {
            for (const key of Object.keys(b)) diff(a[key], b[key], `${path}.${key}`);
        } else if (a !== b) { worst = Infinity; where = path; }
    };
    for (const key of ['labels', 'regions', 'field']) diff(sample[key], expected[key], key);
    return { worst, where, mean: expected.field.human.mean, labels: expected.labels.length, gpuError: String(renderer.lastGPUError ?? ''), statsMs: renderer.getFrameTimings().statsMs };
}

async function synaptixEnergy() {
    const { renderer, frames } = window.__routineDebug;
    frames.hold();
    if (renderer.voxelDim !== 32) renderer.setVoxelDim(32);
    renderer.setRegionAtlas(null);
    renderer.resetActivity();
    renderer.setParams({ style: 4 });
    const engine = renderer.synaptixEngine;
    renderer.injectStimulus(0, 0, 1.2, 1.5);
    for (let i = 0; i < 30; i++) {
        await frames.step(1);
        await new Promise((resolve) => setTimeout(resolve, 5));
        engine.computeResonanceStats();
    }
    return { energy: engine.resonanceStats.humanEnergy, sonification: Boolean(window.sonificationEngine?.isActive) };
}

/** WebGPU: readbacks that never finish must not stop a frame. */
async function stuckReadbacks() {
    const { renderer, frames } = window.__routineDebug;
    frames.hold();
    renderer.setParams({ style: 0 });
    const stop = renderer.subscribeFieldStats(() => {}, { hz: 60 });
    const original = GPUBuffer.prototype.mapAsync;
    const held = [];
    GPUBuffer.prototype.mapAsync = function(...args) {
        return new Promise((resolve, reject) => held.push(() => original.apply(this, args).then(resolve, reject)));
    };
    const before = renderer.framesRendered;
    const sequence = renderer.getFieldStats()?.sequence ?? 0;
    await frames.step(12);
    const drawn = renderer.framesRendered - before;
    const inFlight = renderer._statsSlots.filter((slot) => slot.busy).length;
    GPUBuffer.prototype.mapAsync = original;
    held.forEach((release) => release());
    await frames.step(6);
    await new Promise((resolve) => setTimeout(resolve, 50));
    const resumed = (renderer.getFieldStats()?.sequence ?? 0) - sequence;

    // A new device while a sample is in flight.
    renderer.injectStimulus(0, 0, 1.2, 1.5);
    await frames.step(2);
    await renderer.reinitialize();
    renderer.start(); // as main-gpu-recovery.js does; the loop stays held
    const old = renderer.getFieldStats().sequence;
    for (let i = 0; i < 15; i++) { await frames.step(1); await new Promise((resolve) => setTimeout(resolve, 5)); }
    const after = renderer.getFieldStats();
    stop();
    return { drawn, inFlight, resumed, afterReinit: after.sequence - old, gpuError: String(renderer.lastGPUError ?? '') };
}

/** How yellow the picture is, with one more frame drawn. */
async function yellowness(page) {
    const png = await page.locator('#canvas').screenshot();
    return page.evaluate(async (base64) => {
        const image = await createImageBitmap(await (await fetch(`data:image/png;base64,${base64}`)).blob());
        const canvas = new OffscreenCanvas(image.width, image.height);
        const ctx = canvas.getContext('2d');
        ctx.drawImage(image, 0, 0);
        const { data } = ctx.getImageData(0, 0, image.width, image.height);
        let sum = 0;
        for (let i = 0; i < data.length; i += 4) sum += data[i] - data[i + 2];
        return sum / (data.length / 4);
    }, png.toString('base64'));
}

async function run(browser, backend) {
    const tag = backend === 'webgpu' ? 'WebGPU' : 'WebGL2';
    const page = await browser.newPage({ viewport: { width: 1280, height: 720 }, deviceScaleFactor: process.env.SHOTS ? 2 : 1 });
    const pageErrors = [];
    page.on('pageerror', (e) => pageErrors.push(String(e)));
    await page.goto(`${server.url}?renderer=${backend}&autoResolution=0&openTab=scope`);
    await page.waitForFunction(() => window.__routineDebug?.renderer?.isRunning && document.documentElement.dataset.nwFeatures === 'ready', null, { timeout: 180_000 });
    const actual = await page.evaluate(() => window.__routineDebug.renderer.backendType);
    if (actual !== backend) {
        if (backend === 'webgpu' && REQUIRE) skip(`the app fell back to ${actual}.`);
        console.warn(`[verify_field_stats] ${backend} unavailable (got ${actual}); its checks skipped.`);
        await page.close();
        return;
    }
    await page.evaluate(() => window.__routineDebug.renderer.setRenderQuality('low'));

    for (const dim of backend === 'webgpu' ? [32, 48, 64] : [32]) {
        for (const atlasId of ['procedural', 'shells']) {
            const r = await page.evaluate(compare, { dim, atlasId, atlasModule: '/tests/golden-atlases.js' });
            check(!r.error && r.worst <= TOLERANCE && r.mean > 1e-4 && !r.gpuError, `${tag}: ${dim}³ ${atlasId} statistics match the CPU twin`,
                r.error ?? `worst ${r.worst.toExponential(2)} (${r.where || 'exact'}), field mean ${r.mean.toFixed(4)}, pass ${r.statsMs?.toFixed(3) ?? '—'} ms ${r.gpuError}`);
        }
    }

    const synaptix = await page.evaluate(synaptixEnergy);
    check(synaptix.energy > 0 && !synaptix.sonification, `${tag}: SynaptiX human energy follows a stimulus`, `${synaptix.energy.toFixed(3)}%`);

    if (backend === 'webgpu') {
        const s = await page.evaluate(stuckReadbacks);
        check(s.drawn === 12 && s.inFlight === 3, 'WebGPU: frames go on while every readback is stuck', `${s.drawn} frames, ${s.inFlight} in flight`);
        check(s.resumed >= 3, 'WebGPU: samples resume once they complete', `${s.resumed} samples`);
        check(s.afterReinit > 0 && !s.gpuError, 'WebGPU: samples resume on a new device', `${s.afterReinit} samples ${s.gpuError}`);
    }

    const frame = async (target) => {
        await page.evaluate(async (t) => {
            const { renderer, frames } = window.__routineDebug;
            renderer.setParams({ style: 0 });
            renderer.setRegionHighlight(t);
            await frames.step(2);
        }, target);
        return yellowness(page);
    };
    const [plain, lit, cleared] = [await frame(null), await frame({ region: 'frontal' }), await frame(null)];
    check(lit > plain + 1 && Math.abs(cleared - plain) < (lit - plain) / 2, `${tag}: the highlighted region is tinted`, `${plain.toFixed(2)} → ${lit.toFixed(2)} → ${cleared.toFixed(2)}`);

    // The Scope tab, with the loop running again.
    await page.evaluate(() => {
        const { renderer, frames } = window.__routineDebug;
        renderer.injectStimulus(0, 0, 1.2, 2);
        renderer.injectStimulus(0, 1, 0, 2);
        frames.release();
    });
    await page.waitForFunction(() => /^last .*full scale 0\.\d*[1-9]/.test(document.getElementById('scope-axis')?.textContent ?? ''), null, { timeout: 60_000 });
    await page.waitForTimeout(3000);
    await page.locator('.scope-row').first().hover();
    const highlight = await page.evaluate(() => window.__routineDebug.renderer.regionHighlight);
    check(await page.locator('.scope-row').count() === 5 && highlight === -2, `${tag}: Scope lists the lobes, and pointing at one lights it up`, `code ${highlight}`);
    if (process.env.SHOTS) await page.waitForTimeout(2500); // slow frames
    if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/scope-${backend}.png` });
    const section = page.locator('[data-section="scope-correlation"]');
    if (!(await section.evaluate((el) => el.classList.contains('expanded')))) await section.click();
    await page.waitForTimeout(600); // the section's opening animation
    await page.locator('#scope-matrix').hover({ timeout: 5000 });
    await page.waitForFunction(() => /r = -?\d/.test(document.getElementById('scope-matrix-readout').textContent), null, { timeout: 10_000 });
    if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/matrix-${backend}.png` });
    const [download] = await Promise.all([page.waitForEvent('download'), page.locator('#btn-scope-csv').click()]);
    const chunks = [];
    for await (const chunk of await download.createReadStream()) chunks.push(chunk);
    const lines = Buffer.concat(chunks).toString().split('\r\n');
    check(lines[0].startsWith('simulated_time_s,region,human_mean') && lines.length > 6, `${tag}: Scope exports a CSV`, `${lines.length - 1} rows`);

    check(await page.evaluate(() => !window.__routineDebug.renderer.lastGPUError), `${tag}: no GPU validation error`);
    check(pageErrors.length === 0, `${tag}: no page errors`, pageErrors.join(' | '));
    await page.close();
}

const server = await startDevServer(PORT);
let browser;
try {
    browser = await launchBrowser(skip);
    await Promise.all([run(browser, 'webgpu'), run(browser, 'webgl')]);
} finally {
    await browser?.close();
    server.stop();
}

if (failures) {
    console.error(`[verify_field_stats] FAIL (${failures})`);
    process.exit(1);
}
console.log('[verify_field_stats] PASS');
