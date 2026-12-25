// verification/verify_sim_clock.mjs
// [Sim Clock] Browser checks for docs/tensor-physics.md §12 in the real app, on
// WebGPU (SwiftShader) and the WebGL2 fallback:
//
//   frame rate   the same routine and stimuli drawn with frames worth 1 to 8
//                steps give the same field at the same simulated time: within
//                §9.2's relative L2 on WebGPU (and the same fine brick), bit for
//                bit on WebGL2
//   stimuli      two injections before one frame both reach the field
//   suspension   a frame ten minutes late takes one step at most
//   resolution   at devicePixelRatio 2 the canvas has two pixels per CSS pixel,
//                `low` a quarter of them, and cognitiveLoad none of the say
//   health       no GPU validation error, and the loop goes on afterwards
//
//   node verification/verify_sim_clock.mjs
//
// SKIP (exit 0) without a WebGPU adapter unless REQUIRE_WEBGPU=1; the WebGL2
// checks still run.
import { launchBrowser } from '../scripts/lib/chromium.mjs';
import { startDevServer } from '../scripts/lib/dev-server.mjs';

const PORT = Number(process.env.PORT || 5191);
const REQUIRE = process.env.REQUIRE_WEBGPU === '1';
/** docs/tensor-physics.md §9.2. */
const FIELD_TOLERANCE = 3e-4;
let failures = 0;
const check = (ok, label, detail = '') => {
    console.log(`[verify_sim_clock] ${ok ? 'ok  ' : 'FAIL'} ${label}${detail ? ` — ${detail}` : ''}`);
    if (!ok) failures++;
};

/** In-page helpers, on window.__sim. */
function install() {
    const { renderer, player, frames } = window.__routineDebug;
    // The cap follows the measured step time; a software adapter would hit it.
    renderer.maxFieldSteps = () => 8;
    if (renderer.backendType === 'webgl') {
        Object.defineProperty(renderer, '_lastFieldStepMs', { get: () => 0, set() {} });
    }
    const settle = () => renderer.device?.queue.onSubmittedWorkDone();
    const params = { ...renderer.params };
    window.__sim = {
        /** `steps` steps of the test routine, drawn with frames of `frameMs`. */
        async run(frameMs, clipmap, steps) {
            renderer.setRenderQuality('low'); // the field is what is checked
            frames.hold();
            player.releaseClock(); // the routine follows the simulation clock; only the loop is held
            player.stop();
            renderer.setClipmapOptions({ enabled: clipmap, autoQuality: false, focus: 'camera', patch: false });
            // Every run starts from the same parameters and breath.
            renderer.setParams({ ...params, style: 0, amplitude: 0.4, frequency: 2 });
            player.respirationPhaseTime = 0;
            player.currentRespirationRate = 1;
            player.state.respirationRate = 1;
            renderer.setCameraParams({ rotation: { x: 0, y: 0 }, zoom: clipmap ? 2.2 : 4 });
            Object.assign(renderer.rotation, renderer.targetRotation);
            renderer.zoom = renderer.targetZoom;
            // Wait for the brick's affinity bake, then have it reseeded.
            const baked = () => {
                const { mode, affinity } = renderer.getClipmapState();
                return mode === 'simulate' && affinity.pending === 0;
            };
            renderer.setClipmapOptions({ jobBudgetMs: 100 });
            for (let i = 0; i < 200 && (i < 3 || (clipmap && !baked())); i++) { renderer.renderFrame(); await settle(); }
            renderer.resetActivity();
            if (renderer.clipmap) renderer.clipmap.valid = false;
            renderer.simClock.stepCount = 0;
            renderer._tensorFrame = 0; // the CPU path's noise seed
            player.loadRoutine([
                { time: 0, type: 'stimulus', target: 'frontal', intensity: 1 },
                { time: 0.1, type: 'lerp', key: 'frequency', to: 6, duration: 0.2 },
                { time: 0.15, type: 'stimulus', target: 'occipital', intensity: 0.8, duration: 0.2 },
                { time: 0.15, type: 'tms', target: 'parietal', intensity: 1.2, duration: 0.3 },
                { time: 60, type: 'marker' },
            ]);
            player.play();
            let t = 5000;
            let most = 0;
            renderer.renderFrame(t);
            renderer.simClock.stepCount = 0;
            while (renderer.simClock.stepCount < steps) {
                const before = renderer.simClock.stepCount;
                renderer.renderFrame(t += frameMs);
                most = Math.max(most, renderer.simClock.stepCount - before);
                await settle();
            }
            player.stop();
            const field = await renderer.getVoxelDataSnapshot();
            const brick = clipmap ? await renderer.readBrickSnapshot?.() : null;
            return { field: Array.from(field), brick: brick && { origin: brick.origin, fine: Array.from(brick.fine) }, most, steps: renderer.simClock.stepCount };
        },
        async twoInjections() {
            const run = async (sites) => {
                renderer.resetActivity();
                for (const [x, y, z] of sites) renderer.injectStimulus(x, y, z, 1, 0, 0.3);
                renderer.renderFrame();
                await settle();
                const field = await renderer.getVoxelDataSnapshot();
                const d = renderer.voxelDim;
                const at = (v) => Math.floor((v / 1.6 * 0.5 + 0.5) * d);
                return [[0.9, 0, 0], [-0.9, 0, 0]].map(([x, y, z]) => field[(at(z) * d + at(y)) * d + at(x)]);
            };
            return { none: await run([]), both: await run([[0.9, 0, 0], [-0.9, 0, 0]]) };
        },
        suspension() {
            let t = 1e6;
            renderer.renderFrame(t);
            renderer.renderFrame(t += 16);
            const before = renderer.simClock.stepCount;
            renderer.renderFrame(t += 600_000);
            const first = renderer.simClock.stepCount - before;
            for (let i = 0; i < 10; i++) renderer.renderFrame(t += 16);
            return { first, total: renderer.simClock.stepCount - before };
        },
        resolution() {
            const size = () => { renderer.renderFrame(); return [renderer.canvas.width, renderer.canvas.height]; };
            renderer.setRenderQuality('high');
            const css = [renderer.canvas.clientWidth, renderer.canvas.clientHeight];
            const high = size();
            renderer.setParams({ cognitiveLoad: 0.9 });
            const loaded = size();
            renderer.setParams({ cognitiveLoad: 0 });
            renderer.setRenderQuality('low');
            const low = size();
            renderer.setRenderQuality('high');
            size();
            return { css, high, loaded, low, dpr: devicePixelRatio };
        },
        release() { frames.release(); return renderer.framesRendered; },
    };
}

const relL2 = (a, b) => {
    let d = 0, n = 0;
    for (let i = 0; i < a.length; i++) { d += (a[i] - b[i]) ** 2; n += b[i] ** 2; }
    return Math.sqrt(d / Math.max(n, 1e-12));
};

/** @param {import('playwright').Browser} browser @param {'webgpu'|'webgl'} backend @param {string} base */
async function verify(browser, backend, base) {
    const page = await browser.newPage({ viewport: { width: 480, height: 360 }, deviceScaleFactor: 2 });
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    page.on('console', (m) => { if (/validation|GPU error/i.test(m.text()) && m.type() === 'error') errors.push(m.text()); });
    await page.goto(`${base}?renderer=${backend}&autoResolution=0`);
    await page.waitForFunction(() => window.__routineDebug?.renderer?.isRunning, null, { timeout: 120_000 });
    const actual = await page.evaluate(() => window.__routineDebug.renderer.backendType);
    if (actual !== backend) {
        console.warn(`\n!!! verify_sim_clock: ${backend} checks SKIPPED — the app came up on ${actual}\n`);
        if (REQUIRE) failures++;
        await page.close();
        return;
    }
    await page.evaluate(install);

    for (const clipmap of backend === 'webgpu' ? [false, true] : [false]) {
        const runs = [];
        // The brick makes a software frame expensive: fewer of them.
        const intervals = clipmap ? [16, 48, 128] : [8, 32, 128];
        const steps = clipmap ? 24 : 32;
        for (const ms of intervals) runs.push(await page.evaluate((args) => window.__sim.run(...args), [ms, clipmap, steps]));
        const [ref] = runs;
        const label = `${backend}${clipmap ? ' + brick' : ''}`;
        check(runs.map((r) => r.most).join() === (clipmap ? '1,3,8' : '1,2,8') && runs.every((r) => r.steps === steps), `${label}: up to 1, ${clipmap ? 3 : 2} and 8 steps per frame`, runs.map((r) => `${r.most}/${r.steps}`).join(' '));
        check(Math.max(...ref.field) > 0.1, `${label}: the routine reached the field`, `max ${Math.max(...ref.field).toFixed(3)}`);
        for (const i of [1, 2]) {
            const name = `${intervals[i]} ms frames give the`;
            const e = relL2(runs[i].field, ref.field);
            check(backend === 'webgl' ? e === 0 : e < FIELD_TOLERANCE, `${label}: ${name} field of ${intervals[0]} ms frames`, `rel. L2 ${e.toExponential(2)}`);
            if (!clipmap) continue;
            check(Boolean(ref.brick && runs[i].brick) && ref.brick.origin.join() === runs[i].brick.origin.join(), `${label}: the brick is up, in the same place`, String(ref.brick?.origin));
            if (ref.brick && runs[i].brick) {
                const b = relL2(runs[i].brick.fine, ref.brick.fine);
                check(b < FIELD_TOLERANCE, `${label}: ${name} brick of ${intervals[0]} ms frames`, `rel. L2 ${b.toExponential(2)}`);
            }
        }
    }

    const two = await page.evaluate(() => window.__sim.twoInjections());
    check(two.both.every((v, i) => v > two.none[i] + 0.1), `${backend}: two injections before one frame both reach the field`, JSON.stringify(two));
    const gap = await page.evaluate(() => window.__sim.suspension());
    check(gap.first <= 1 && gap.total <= 12, `${backend}: ten minutes hidden, no burst`, `${gap.first} step, then ${gap.total - gap.first} in 10 frames`);
    const size = await page.evaluate(() => window.__sim.resolution());
    const times = (k) => size.css.map((v) => Math.round(v * k)).join('x');
    check(size.dpr === 2 && size.high.join('x') === times(2), `${backend}: two canvas pixels per CSS pixel at DPR 2`, `${size.css.join('x')} CSS → ${size.high.join('x')}`);
    check(size.loaded.join() === size.high.join(), `${backend}: cognitiveLoad does not change the canvas size`);
    check(size.low.join('x') === times(1), `${backend}: low quality halves it`, size.low.join('x'));

    const drawn = await page.evaluate(() => window.__sim.release());
    await page.waitForFunction((n) => window.__routineDebug.renderer.framesRendered > n + 3, drawn, { timeout: 30_000 }).catch(() => {});
    check(await page.evaluate((n) => window.__routineDebug.renderer.framesRendered > n + 3, drawn), `${backend}: the loop goes on`);
    check(errors.length === 0, `${backend}: no page or GPU validation error`, errors.slice(0, 3).join(' | '));
    await page.close();
}

/** @param {string} reason @returns {never} */
function skip(reason) {
    console.warn(`\n!!! verify_sim_clock SKIPPED — ${reason}\n`);
    process.exit(REQUIRE ? 1 : 0);
}

const server = await startDevServer(PORT);
let browser;
try {
    browser = await launchBrowser(skip);
    await verify(browser, 'webgpu', server.url);
    await verify(browser, 'webgl', server.url);
} finally {
    await browser?.close();
    server.stop();
}
console.log(failures ? `[verify_sim_clock] ${failures} FAILED` : '[verify_sim_clock] PASS');
process.exit(failures ? 1 : 0);
