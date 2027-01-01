// verification/verify_anatomy.mjs
// [Anatomy] Browser checks for loaded anatomy (docs/anatomy.md) through the
// Anatomy tab, with the real worker, on WebGPU (SwiftShader) and WebGL2:
//
//   sample        the shipped cortex loads; every style draws it, and a lost
//                 device or context brings it back with its regions
//   parcellation  a file stored right to left loads at 32³, 48³ and 64³, and a
//                 stimulus on the subject's left lights the region named left
//   region table  an edited row reaches the field's atlas and is reset
//   recording     a 4D file plays, scrubs and stops
//   bad files     truncated, oversized and foreign files each end in a message
//                 and change nothing, while the page keeps drawing
//   privacy       nothing but GETs to the app's own origin while files load
//
//   node verification/verify_anatomy.mjs [webgpu] [webgl]
//
// SKIP (exit 0) without a WebGPU adapter unless REQUIRE_WEBGPU=1; the WebGL2
// checks still run.
import { gzipSync } from 'node:zlib';

import { launchBrowser } from '../scripts/lib/chromium.mjs';
import { startDevServer } from '../scripts/lib/dev-server.mjs';
import { hideAllButCanvas } from '../scripts/lib/hide-chrome.mjs';
import { analyzeFrame, changedFraction, decodePng } from '../scripts/lib/pixels.mjs';
import { buildNifti, mniGrid } from '../tests/nifti-builder.js';

const PORT = Number(process.env.PORT || 5194);
const REQUIRE = process.env.REQUIRE_WEBGPU === '1';
const STYLES = ['Organic', 'Cyber', 'Connectome', 'Heatmap', 'SynaptiX'];
/** A page that does not answer for this long is frozen. Software rendering alone takes up to a few hundred ms. */
const MAX_BLOCKED_MS = 1500;
let failures = 0;
const check = (ok, label, detail = '') => {
    console.log(`[verify_anatomy] ${ok ? 'ok  ' : 'FAIL'} ${label}${detail ? ` — ${detail}` : ''}`);
    if (!ok) failures++;
};

/** @param {string} reason @returns {never} */
function skip(reason) {
    console.warn(`\n!!! verify_anatomy SKIPPED — ${reason}\n`);
    process.exit(REQUIRE ? 1 : 0);
}

const upload = (name, bytes) => ({ name, mimeType: 'application/octet-stream', buffer: Buffer.from(bytes) });
const grid = mniGrid(4, 'LPS');
const inBrain = ([r, a, s]) => Math.hypot(r / 70, (a + 18) / 88, (s - 8) / 62) < 1;
const halves = gzipSync(buildNifti({ ...grid, type: 'int16', value: (_, mm) => (inBrain(mm) ? (mm[0] < 0 ? 11 : 22) : 0) }));
const FILES = {
    halves: upload('halves.nii.gz', halves),
    names: upload('halves.tsv', Buffer.from('index\tname\n11\tLeft half\n22\tRight half\n')),
    // The left half gets brighter from one time point to the next.
    recording: upload('bold.nii.gz', gzipSync(buildNifti({
        dims: [...mniGrid(6).dims, 12], affine: mniGrid(6).affine, type: 'int16', seconds: 1,
        value: ([, , , t], mm) => (inBrain(mm) ? 800 + (mm[0] < 0 ? t * 40 : 0) : 0),
    }))),
    truncated: upload('truncated.nii.gz', halves.subarray(0, Math.floor(halves.length / 2))),
    // A header that declares 4 GB, before a few bytes of data.
    oversized: upload('oversized.nii', buildNifti({ dims: [2, 2, 2], type: 'float32', header: (view, le) => { for (const at of [42, 44, 46]) view.setInt16(at, 1024, le); } })),
    // A megabyte of gzip that inflates to a gigabyte behind a small header.
    bomb: upload('bomb.nii.gz', Buffer.concat([gzipSync(buildNifti({ dims: [8, 8, 8] })), ...Array.from({ length: 64 }, () => gzipSync(Buffer.alloc(16 * 1024 ** 2)))])),
    foreign: upload('photo.jpg', Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4])),
    brokenGlb: upload('broken.glb', Buffer.concat([Buffer.from('glTF'), Buffer.alloc(40, 7)])),
};

const server = await startDevServer(PORT);

async function runBackend(browser, backend) {
    const page = await browser.newPage({ viewport: { width: 860, height: 480 } });
    const pageErrors = [];
    const foreignRequests = [];
    page.on('pageerror', (error) => pageErrors.push(String(error)));
    page.on('request', (request) => { if (request.method() !== 'GET' || !/^(blob:|data:)/.test(request.url()) && !request.url().startsWith(server.url)) foreignRequests.push(`${request.method()} ${request.url()}`); });
    await page.goto(`${server.url}?renderer=${backend}&autoResolution=0&openTab=anatomy`);
    await page.waitForFunction(() => window.__routineDebug?.renderer?.isRunning && document.documentElement.dataset.nwFeatures === 'ready', null, { timeout: 180_000 });
    const actual = await page.evaluate(() => window.__routineDebug.renderer.backendType);
    if (actual !== backend) {
        if (backend === 'webgpu' && REQUIRE) skip(`the app fell back to ${actual}.`);
        console.warn(`[verify_anatomy] ${backend} unavailable (got ${actual}); its checks skipped.`);
        await page.close();
        return;
    }
    const tag = backend === 'webgpu' ? 'WebGPU' : 'WebGL2';
    foreignRequests.length = 0;

    const status = () => page.textContent('#anatomy-status');
    /** Until the import that was started has ended. */
    const settled = async () => {
        await page.waitForFunction(() => !/^Reading/.test(document.getElementById('anatomy-status').textContent) && document.getElementById('anatomy-progress').hidden, null, { timeout: 60_000 });
        return status();
    };
    const open = async (...files) => {
        await page.setInputFiles('#anatomy-file', files);
        return settled();
    };
    const expand = async (section) => {
        await page.locator(`[data-section="${section}"]:not(.expanded)`).click({ timeout: 2000 }).catch(() => { }); // open already
        await page.waitForTimeout(600); // its transition
    };
    const state = () => page.evaluate(() => {
        const r = window.__routineDebug.renderer;
        const atlas = r.getRegionAtlas();
        return { cortex: r.getCortexMesh()?.id ?? null, triangles: (r.getCortexMesh()?.indices.length ?? 0) / 3, atlas: atlas.id, dim: atlas.dim, voxelDim: r.voxelDim, regions: atlas.regions.length, labels: new Set(atlas.labels).size, gpuError: String(r.lastGPUError ?? '') };
    });
    const frames = async (count) => {
        const from = await page.evaluate(() => window.__routineDebug.renderer.framesRendered);
        await page.waitForFunction((to) => window.__routineDebug.renderer.framesRendered >= to, from + count, { timeout: 60_000 });
    };
    const shot = async () => {
        await frames(3);
        const show = await hideAllButCanvas(page);
        const image = decodePng(await page.screenshot());
        await show();
        return image;
    };

    // ── The shipped cortex, in every style ──
    await page.evaluate(() => {
        const r = window.__routineDebug.renderer;
        r.setCameraParams({ zoom: 4.2 });
        r.setParams({ amplitude: 1.2 });
    });
    const styleShots = async () => {
        const shots = [];
        for (let style = 0; style < STYLES.length; style++) {
            await page.evaluate((s) => window.__routineDebug.renderer.setParams({ style: s }), style);
            shots.push(await shot());
        }
        return shots;
    };
    const procedural = await styleShots();
    await page.selectOption('#anatomy-source', 'sample');
    const loaded = await settled();
    let s = await state();
    check(loaded === 'Loaded.' && s.cortex === 'mni152-cortex' && s.atlas === 'mni152-cortex' && s.labels === 101, `${tag}: the shipped cortex loads with its regions`, `${s.triangles} triangles, ${s.labels - 1} regions at ${s.dim}³`);
    const withCortex = await styleShots();
    withCortex.forEach((image, style) => {
        const { blank, drawnFraction } = analyzeFrame(image);
        const changed = changedFraction(procedural[style], image);
        check(!blank && changed > 0.05, `${tag}: ${STYLES[style]} draws it`, `${(analyzeFrame(procedural[style]).drawnFraction * 100).toFixed(0)}% → ${(drawnFraction * 100).toFixed(0)}% drawn, ${(changed * 100).toFixed(0)}% differs from the procedural brain`);
    });
    const patch = await page.evaluate(() => window.__routineDebug.renderer.capabilities);
    check(!patch.corticalPatchSupported && patch.corticalPatchReason.length > 0, `${tag}: capabilities say why the cortical patch is off`, patch.corticalPatchReason);

    // ── Losing the GPU ──
    await page.evaluate(() => window.__routineDebug.renderer.setParams({ style: 0 }));
    const before = await shot();
    await page.evaluate(async (gpu) => {
        const r = window.__routineDebug.renderer;
        if (gpu) {
            window.__lostDevice = r.device;
            r.device.destroy();
            return;
        }
        const extension = r.gl.getExtension('WEBGL_lose_context');
        extension.loseContext();
        await new Promise((resolve) => setTimeout(resolve, 200));
        extension.restoreContext();
    }, backend === 'webgpu');
    await page.waitForFunction(() => {
        const r = window.__routineDebug.renderer;
        return r.isRunning && !r.isContextLost && (!window.__lostDevice || (r.device && r.device !== window.__lostDevice));
    }, null, { timeout: 60_000 });
    const after = await shot();
    s = await state();
    const back = changedFraction(procedural[0], after), drift = changedFraction(before, after);
    check(s.cortex === 'mni152-cortex' && s.labels === 101 && back > 0.05 && drift < back && !s.gpuError, `${tag}: ${backend === 'webgpu' ? 'device loss' : 'context restore'} brings it back`,
        `${(drift * 100).toFixed(0)}% differs from before the loss, ${(back * 100).toFixed(0)}% from the procedural brain${s.gpuError}`);

    // ── A parcellation at every resolution ──
    await page.selectOption('#anatomy-source', 'procedural');
    s = await state();
    check(s.cortex === null && s.atlas === 'procedural', `${tag}: back to the procedural brain`);
    const outcome = await open(FILES.halves, FILES.names);
    s = await state();
    check(s.atlas === 'halves' && s.regions === 3, `${tag}: a parcellation loads with its names`, outcome);
    for (const dim of [32, 48, 64]) {
        const sides = await page.evaluate(async (to) => {
            const r = window.__routineDebug.renderer;
            r.setVoxelDim(to);
            r.setParams({ spikeThreshold: 1, amplitude: 0 });
            r.resetActivity();
            const { mniToEngine } = await import('/src/anatomy/space.js');
            const seen = [];
            const unsubscribe = r.subscribeFieldStats((sample) => seen.push(sample), { hz: 30 });
            const deadline = performance.now() + 20_000;
            while (performance.now() < deadline) {
                r.injectStimulus(...mniToEngine(-45, 0, 20), 1);
                await new Promise((resolve) => setTimeout(resolve, 100));
                const last = seen.at(-1);
                if (last?.atlasId === 'halves' && last.dim === to && last.labels[1].human.mean > 0.01) break;
            }
            unsubscribe();
            const last = seen.at(-1);
            return { dim: last.dim, atlas: last.atlasId, left: last.labels[1].human.mean, right: last.labels[2].human.mean };
        }, dim);
        s = await state();
        check(s.dim === dim && s.labels === 3 && sides.dim === dim && sides.left > 0.01 && sides.left > sides.right * 5 && !s.gpuError, `${tag}: ${dim}³ steps with it, and MNI left is the region named left`,
            `after a stimulus at R −45 mm: left ${sides.left.toFixed(3)}, right ${sides.right.toFixed(3)}${s.gpuError}`);
    }
    await page.evaluate(() => window.__routineDebug.renderer.setVoxelDim(32));

    // ── The region table ──
    await expand('anatomy-regions');
    const decay = () => page.evaluate(() => window.__routineDebug.renderer.getRegionAtlas().regions[1].decay);
    const imported = await decay();
    await page.locator('#anatomy-regions input[type=range]').first().fill('0.61');
    await page.waitForFunction(() => window.__routineDebug.renderer.getRegionAtlas().regions[1].decay === 0.61, null, { timeout: 10_000 }).catch(() => { });
    const edited = await decay();
    const [download] = await Promise.all([page.waitForEvent('download'), page.locator('#anatomy-regions').getByRole('button', { name: 'Export JSON' }).click()]);
    await page.locator('#anatomy-regions').getByRole('button', { name: 'Reset all' }).click();
    check(edited === 0.61 && await decay() === imported && download.suggestedFilename() === 'halves-regions.json', `${tag}: a region is edited, exported and reset`, `decay ${imported} → ${edited}`);

    // ── A recording ──
    await open(FILES.recording);
    await expand('anatomy-recording');
    const recording = () => page.evaluate(() => ({
        playing: Boolean(window.__routineDebug.renderer.tensorPlaybackMode),
        time: Number(document.querySelector('#anatomy-recording input').value),
    }));
    const first = await recording();
    await page.waitForFunction((from) => Math.abs(Number(document.querySelector('#anatomy-recording input').value) - from) > 0.3, first.time, { timeout: 20_000 }).catch(() => { });
    const second = await recording();
    check(first.playing && second.time !== first.time, `${tag}: a 4D file plays`, `${first.time.toFixed(2)} s → ${second.time.toFixed(2)} s`);
    await page.locator('#anatomy-recording button').first().click(); // pause
    const leftAt = (seconds) => page.evaluate(async (to) => {
        const scrubber = /** @type {HTMLInputElement} */ (document.querySelector('#anatomy-recording input'));
        scrubber.value = String(to);
        scrubber.dispatchEvent(new Event('input'));
        const r = window.__routineDebug.renderer;
        await new Promise((resolve) => setTimeout(resolve, 1200));
        const seen = [];
        const unsubscribe = r.subscribeFieldStats((sample) => seen.push(sample), { hz: 30 });
        const deadline = performance.now() + 10_000;
        while (seen.length < 3 && performance.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 50));
        unsubscribe();
        return seen.at(-1)?.labels[1].human.mean ?? NaN;
    }, seconds);
    const [early, late] = [await leftAt(0.5), await leftAt(10.5)];
    check(late > early + 0.05, `${tag}: the scrubber shows other moments of it`, `left half ${early.toFixed(3)} at 0.5 s, ${late.toFixed(3)} at 10.5 s`);
    await page.locator('#anatomy-recording button').nth(1).click(); // stop
    check(!(await recording()).playing, `${tag}: stopping gives the field back to the simulation`);

    // ── Files that are not what they say ──
    const kept = await state();
    for (const [name, file] of Object.entries(FILES).slice(3)) {
        // The longest the page could not answer, which does not depend on how fast the GPU is.
        await page.evaluate(() => {
            const watch = window.__blocked = { longest: 0, last: performance.now(), timer: 0 };
            watch.timer = window.setInterval(() => {
                const at = performance.now();
                watch.longest = Math.max(watch.longest, at - watch.last);
                watch.last = at;
            }, 10);
        });
        const started = Date.now();
        const message = await open(file);
        const ms = Date.now() - started;
        const blocked = await page.evaluate(() => {
            window.clearInterval(window.__blocked.timer);
            return Math.max(window.__blocked.longest, performance.now() - window.__blocked.last);
        });
        const now = await state();
        await frames(1); // and it goes on drawing
        check(message.length > 20 && message !== 'Loaded.' && now.atlas === kept.atlas && now.cortex === kept.cortex && ms < 20_000 && blocked < MAX_BLOCKED_MS, `${tag}: ${name} is refused`, `${ms} ms, page blocked for at most ${blocked.toFixed(0)} ms: ${message}`);
    }

    check(foreignRequests.length === 0, `${tag}: no file left the browser`, foreignRequests.slice(0, 3).join(', '));
    s = await state();
    check(!s.gpuError && pageErrors.length === 0, `${tag}: no GPU validation or page errors`, [s.gpuError, ...pageErrors].filter(Boolean).join(' | '));
    await page.close();
}

let browser;
try {
    browser = await launchBrowser(skip);
    await Promise.all((process.argv.length > 2 ? process.argv.slice(2) : ['webgpu', 'webgl']).map((backend) => runBackend(browser, backend)));
} finally {
    await browser?.close();
    server.stop();
}

if (failures) {
    console.error(`[verify_anatomy] FAIL (${failures})`);
    process.exit(1);
}
console.log('[verify_anatomy] PASS');
