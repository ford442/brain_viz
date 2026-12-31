// verification/verify_wasm_worker.mjs
// [Phase D] Hybrid (C++/WASM) mode must not stall the main thread. Before
// Phase D, bte_update() ran on it: every frame at 48³/64³ was a 25–98 ms long
// task. The engine now runs in a Worker (src/wasm-engine-proxy.js); this check
// loads `?renderer=webgpu` on SwiftShader and, at each field resolution,
// measures two windows — WebGPU compute (the baseline), then hybrid WASM:
//
//   engine ms   synchronous main-thread time inside wasmEngine.requestSteps() and
//               getTensorData(), wrapped in the page. This is the direct
//               attribution: it is the time the step costs the render loop.
//   long tasks  PerformanceObserver 'longtask' entries > 50 ms (any cause;
//               SwiftShader rendering contributes some on its own, which is
//               why the baseline window is printed beside it).
//   frames/s, field steps/s, and whether the field actually evolved.
//
// Fails if any engine call blocks the main thread for >= 50 ms (a long task
// attributable to the step), if the field does not step, or if the handoff
// does not match the page's isolation (SharedArrayBuffer iff
// crossOriginIsolated).
//
//   npm run build:wasm                          # needs emsdk; WASM_PTHREADS=1 for threads
//   node verification/verify_wasm_worker.mjs    # starts the (isolated) dev server
//   VERIFY_URL=http://127.0.0.1:4173/brain-viz/ node verification/verify_wasm_worker.mjs
//                                               # any already-running server, e.g. a
//                                               # non-isolated one for the transfer path
//
// SKIPs (exit 0) without a WASM build or a WebGPU adapter; REQUIRE_WASM=1 makes
// either a failure. WASM_VERIFY_DIMS (default "48 64") and WASM_VERIFY_SECONDS
// (default 6) tune the run.
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { launchBrowser } from '../scripts/lib/chromium.mjs';
import { ROOT, startDevServer } from '../scripts/lib/dev-server.mjs';

const PORT = Number(process.env.PORT || 5186);
const DIMS = (process.env.WASM_VERIFY_DIMS || '48 64').trim().split(/\s+/).map(Number);
const WINDOW_MS = Number(process.env.WASM_VERIFY_SECONDS || 6) * 1000;
const LONG_TASK_MS = 50;
const REQUIRE = process.env.REQUIRE_WASM === '1';

/** @param {string} reason @returns {never} */
function skip(reason) {
    console.warn(`\n!!! verify_wasm_worker SKIPPED — ${reason}`);
    console.warn('!!! Set REQUIRE_WASM=1 to make this a failure.\n');
    process.exit(REQUIRE ? 1 : 0);
}

/** @param {string} msg @returns {never} */
function fail(msg) {
    console.error(`[verify_wasm_worker] FAIL: ${msg}`);
    process.exit(1);
}

if (!process.env.VERIFY_URL && !existsSync(join(ROOT, 'public', 'wasm', 'brain_tensor_engine.mjs'))) {
    skip('no WASM build in public/wasm/ — run npm run build:wasm (needs emsdk).');
}

const server = process.env.VERIFY_URL
    ? { url: process.env.VERIFY_URL, stop() {} }
    : await startDevServer(PORT);
let browser;
let failed = null;
try {
    browser = await launchBrowser(skip);
    const page = await browser.newPage({ viewport: { width: 640, height: 480 } });
    const pageErrors = [];
    page.on('pageerror', (e) => pageErrors.push(String(e.message || e)));

    await page.goto(`${server.url}?renderer=webgpu`);
    await page.waitForFunction(() => window.__routineDebug?.renderer?.isRunning, null, { timeout: 180_000 });
    const backend = await page.evaluate(() => window.__routineDebug.renderer.backendType);
    if (backend !== 'webgpu') {
        const reason = await page.evaluate(() => window.__routineDebug.renderer.rendererFallbackReason);
        skip(`the app fell back to ${backend} (${reason || 'no WebGPU adapter'}).`);
    }
    const isolated = await page.evaluate(() => globalThis.crossOriginIsolated === true);

    // Long tasks and frames, recorded for the whole session; windows slice them.
    await page.evaluate(() => {
        const rec = { longTasks: [], frames: [] };
        window.__wasmVerify = rec;
        new PerformanceObserver((list) => {
            for (const e of list.getEntries()) rec.longTasks.push({ start: e.startTime, duration: e.duration });
        }).observe({ type: 'longtask', buffered: false });
        const loop = (t) => { rec.frames.push(t); requestAnimationFrame(loop); };
        requestAnimationFrame(loop);
    });

    /** Measure one window. Wraps the engine's main-thread calls when `wasm`. */
    const measure = (wasm) => page.evaluate(async ({ wasm, windowMs, longTaskMs }) => {
        const renderer = window.__routineDebug.renderer;
        const rec = window.__wasmVerify;
        const engine = renderer.wasmEngine;
        const calls = { count: 0, maxMs: 0, totalMs: 0, overLongTask: 0 };
        const restore = [];
        if (wasm) {
            for (const name of ['requestSteps', 'getTensorData']) {
                const original = engine[name];
                restore.push(() => { engine[name] = original; });
                engine[name] = function (...args) {
                    const t0 = performance.now();
                    try { return original.apply(this, args); } finally {
                        const dt = performance.now() - t0;
                        calls.count++;
                        calls.totalMs += dt;
                        calls.maxMs = Math.max(calls.maxMs, dt);
                        if (dt >= longTaskMs) calls.overLongTask++;
                    }
                };
            }
        }
        const sum = async () => (await renderer.getVoxelDataSnapshot()).reduce((a, b) => a + b, 0);
        // Activity to step: a stimulus at the start of the window.
        renderer.injectStimulus(0.3, 0.1, 0.2, 1.0, 0.0);
        const sumBefore = await sum();
        const stepsBefore = engine.stepsCompleted ?? 0;
        const start = performance.now();
        await new Promise((r) => setTimeout(r, windowMs));
        const end = performance.now();
        const sumAfter = await sum();
        restore.forEach((fn) => fn());
        const tasks = rec.longTasks.filter((t) => t.start >= start && t.start < end);
        const frames = rec.frames.filter((t) => t >= start && t < end).length;
        return {
            seconds: (end - start) / 1000,
            frames,
            longTasks: tasks.length,
            longTaskMaxMs: tasks.reduce((m, t) => Math.max(m, t.duration), 0),
            engineCalls: calls.count,
            engineMaxMs: calls.maxMs,
            engineMsPerFrame: frames ? calls.totalMs / frames : 0,
            engineOverLongTask: calls.overLongTask,
            steps: (engine.stepsCompleted ?? 0) - stepsBefore,
            lastStepMs: engine.lastStepMs ?? null,
            threads: engine.threadCount ?? null,
            handoff: engine.handoff ?? null,
            fieldChanged: wasm ? Math.abs(sumAfter - sumBefore) > 1e-3 : null,
        };
    }, { wasm, windowMs: WINDOW_MS, longTaskMs: LONG_TASK_MS });

    const rows = [];
    for (const dim of DIMS) {
        await page.evaluate((dim) => {
            const r = window.__routineDebug.renderer;
            r.disableWasmMode();
            r.setVoxelDim(dim);
        }, dim);
        await page.waitForTimeout(1000);
        const gpu = await measure(false);
        const enabled = await page.evaluate(() => window.__routineDebug.renderer.enableWasmMode());
        if (!enabled) {
            const reason = await page.evaluate(() => window.__routineDebug.renderer.wasmEngine.unavailableReason);
            if (/no loadable WASM glue|did you run npm run build:wasm/.test(reason || '')) skip(`no WASM build served: ${reason}`);
            fail(`enableWasmMode() at ${dim}³ resolved false: ${reason}`);
        }
        await page.waitForTimeout(1000);
        const wasm = await measure(true);
        rows.push({ dim, gpu, wasm });

        const label = `${dim}³`;
        if (wasm.engineOverLongTask > 0) {
            failed = `${label}: ${wasm.engineOverLongTask} engine call(s) blocked the main thread >= ${LONG_TASK_MS} ms (max ${wasm.engineMaxMs.toFixed(1)} ms)`;
        } else if (wasm.steps <= 0 && wasm.engineCalls > 0 && wasm.handoff) {
            failed = `${label}: the worker completed no field steps in ${wasm.seconds.toFixed(1)} s`;
        } else if (wasm.fieldChanged === false) {
            failed = `${label}: the uploaded field did not change during the WASM window`;
        } else if (wasm.handoff && wasm.handoff !== (isolated ? 'shared' : 'transfer')) {
            failed = `${label}: handoff '${wasm.handoff}' on a page with crossOriginIsolated=${isolated}`;
        }
    }

    const f = (n, d = 1) => (n === null || n === undefined ? '–' : Number(n).toFixed(d));
    console.log(`[verify_wasm_worker] crossOriginIsolated=${isolated}, ${WINDOW_MS / 1000} s windows`);
    console.log('  dim  mode   frames/s  longtasks>50ms (max)   engine ms/frame  engine max ms  field steps/s  step ms  threads  handoff');
    for (const { dim, gpu, wasm } of rows) {
        for (const [mode, m] of [['gpu ', gpu], ['wasm', wasm]]) {
            console.log(`  ${String(dim).padStart(2)}³  ${mode}   ${f(m.frames / m.seconds).padStart(8)}  ` +
                `${String(m.longTasks).padStart(5)} (${f(m.longTaskMaxMs, 0).padStart(4)} ms)        ` +
                `${f(m.engineMsPerFrame, 3).padStart(8)}  ${f(m.engineMaxMs, 2).padStart(13)}  ` +
                `${(mode === 'wasm' && m.handoff ? f(m.steps / m.seconds) : '–').padStart(13)}  ` +
                `${(mode === 'wasm' ? f(m.lastStepMs) : '–').padStart(7)}  ${String(mode === 'wasm' ? m.threads ?? '–' : '–').padStart(7)}  ` +
                `${mode === 'wasm' ? (m.handoff ?? 'in-thread (pre-Phase D)') : '–'}`);
        }
    }
    if (pageErrors.length) failed = failed ?? `page errors: ${pageErrors.slice(0, 3).join(' | ')}`;
} finally {
    await browser?.close();
    server.stop();
}
if (failed) fail(failed);
console.log('[verify_wasm_worker] PASS: the step never blocked the main thread.');
