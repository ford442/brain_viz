// verification/verify_gpu_context.mjs
// [Capabilities] Browser checks for GPU context hardening, on WebGPU
// (SwiftShader) and the WebGL2 fallback:
//
//   capabilities   renderer.capabilities is frozen and initialized on both
//                  backends; the diagnostics panel shows it
//   reduced        an adapter whose limits are min()'d below what 64³ needs
//                  (init script wraps requestAdapter) reports
//                  supportedVoxelDims [32, 48], the Field Resolution selector
//                  disables 64³, setVoxelDim(64) is refused, and no GPU
//                  validation error is raised
//   style switch   switching to Connectome compiles its pipelines off the main
//                  thread ("Compiling shaders…" pill), then draws; reports
//                  long tasks and the worst frame gap around the switch
//   shader error   a deliberately broken WGSL source (served through a route
//                  that edits src/shaders/fiber.js in the dev server) surfaces
//                  `[shader fiber.js:fiberFragmentShader] line:col …` in the
//                  console and in the GPU Diagnostics panel
//   HDR output     with the display forced to report HDR: rgba16float +
//                  extended tone mapping, pipelines recompile for the format,
//                  swap-chain readback still works, and back to SDR
//   context loss   WEBGL_lose_context.loseContext() then restoreContext() on
//                  the fallback returns to a rendering, animating brain
//
//   node verification/verify_gpu_context.mjs
//
// SKIP (exit 0) without a WebGPU adapter unless REQUIRE_WEBGPU=1; the WebGL2
// checks still run.
import { launchBrowser } from '../scripts/lib/chromium.mjs';
import { startDevServer } from '../scripts/lib/dev-server.mjs';

const PORT = Number(process.env.PORT || 5186);
const REQUIRE = process.env.REQUIRE_WEBGPU === '1';
let failures = 0;
const check = (ok, label, detail = '') => {
    console.log(`[verify_gpu_context] ${ok ? 'ok  ' : 'FAIL'} ${label}${detail ? ` — ${detail}` : ''}`);
    if (!ok) failures++;
};

/** @param {string} reason @returns {never} */
function skip(reason) {
    console.warn(`\n!!! verify_gpu_context SKIPPED — ${reason}\n`);
    process.exit(REQUIRE ? 1 : 0);
}

/** Init script: cap the adapter's reported limits (the acceptance simulation). */
function reduceAdapterLimits(caps) {
    const gpu = navigator.gpu;
    if (!gpu) return;
    const requestAdapter = gpu.requestAdapter.bind(gpu);
    gpu.requestAdapter = async (opts) => {
        const adapter = await requestAdapter(opts);
        if (!adapter) return adapter;
        const limits = new Proxy(adapter.limits, {
            get(target, key) {
                const value = Reflect.get(target, key, target);
                return typeof key === 'string' && key in caps ? Math.min(value, caps[key]) : value;
            },
        });
        return new Proxy(adapter, {
            get(target, key) {
                if (key === 'limits') return limits;
                const value = Reflect.get(target, key, target);
                return typeof value === 'function' ? value.bind(target) : value;
            },
        });
    };
}

/** In-page: watch long tasks and rAF gaps from now on. */
function startJankProbe() {
    const probe = { longTasks: [], gaps: [], last: performance.now(), stop: false };
    try {
        new PerformanceObserver((list) => {
            for (const e of list.getEntries()) probe.longTasks.push(Math.round(e.duration));
        }).observe({ type: 'longtask' });
    } catch { /* longtask unsupported */ }
    const tick = (t) => {
        probe.gaps.push(t - probe.last);
        probe.last = t;
        if (!probe.stop) requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
    window.__jank = probe;
}

const appReady = (page) => page.waitForFunction(() => window.__routineDebug?.renderer?.isRunning, null, { timeout: 180_000 });

const server = await startDevServer(PORT);
let browser;
try {
    browser = await launchBrowser(skip);

    // --- WebGPU: capabilities, style switch ------------------------------------
    {
        const page = await browser.newPage({ viewport: { width: 640, height: 480 } });
        const consoleLines = [];
        page.on('console', (m) => consoleLines.push(m.text()));
        await page.goto(`${server.url}?renderer=webgpu`);
        await appReady(page);
        const backend = await page.evaluate(() => window.__routineDebug.renderer.backendType);
        if (backend !== 'webgpu') {
            if (REQUIRE) skip(`the app fell back to ${backend}.`);
            console.warn(`[verify_gpu_context] WebGPU unavailable (fell back to ${backend}); WebGPU checks skipped.`);
        } else {
            const caps = await page.evaluate(() => {
                const c = window.__routineDebug.renderer.capabilities;
                // page.evaluate code is sloppy-mode: a frozen write is silently ignored, not thrown.
                const before = c.clipmapSupported;
                try { c.clipmapSupported = !before; } catch { /* strict mode */ }
                const mutable = c.clipmapSupported !== before;
                return { ...c, frozen: Object.isFrozen(c) && !mutable && Object.isFrozen(c.supportedVoxelDims) };
            });
            check(caps.initialized && caps.backend === 'webgpu', 'WebGPU capabilities initialised', `tier ${caps.tier}, dims ${caps.supportedVoxelDims.join('/')}`);
            check(caps.frozen, 'capabilities are frozen');
            check(consoleLines.some((l) => l.startsWith('[WebGPU] Adapter:')), 'adapter info logged', consoleLines.find((l) => l.startsWith('[WebGPU] Adapter:')) ?? '');
            const panel = await page.evaluate(() => document.getElementById('gpu-diagnostics')?.textContent ?? '');
            check(/backend\s+webgpu/.test(panel) && /limits/.test(panel), 'GPU Diagnostics panel lists the device');
            const report = await page.evaluate(() => window.__gpuDiagnostics.report());
            check(report.includes('adapter:') && report.includes('maxStorageBufferBindingSize'), 'copy-diagnostics report has adapter + limits');

            const startup = await page.evaluate(() => window.__routineDebug.renderer.getPipelineStatus());
            check(startup.ready.some((g) => g.name === 'core'), 'core pipelines compiled async at startup', JSON.stringify(startup.ready));
            check(!startup.ready.some((g) => g.name === 'connectome'), 'connectome pipelines are not compiled until used');

            await page.evaluate(startJankProbe);
            await page.waitForTimeout(1000);
            const pillSeen = await page.evaluate(async () => {
                const r = window.__routineDebug.renderer;
                window.__routineDebug.player.stop();
                const pill = document.querySelector('.pipeline-compile-status');
                window.__jank.switchAt = performance.now();
                r.setParams({ style: 2 });
                // The render loop starts the compile on its next frame.
                for (let i = 0; i < 100 && !r.getPipelineStatus().compiling.includes('connectome'); i++) {
                    await new Promise((res) => setTimeout(res, 10));
                }
                const seen = pill?.classList.contains('visible') && /Compiling/.test(pill.textContent);
                await r.loadPipelineGroup('connectome');
                return seen;
            });
            await page.waitForTimeout(2500);
            const jank = await page.evaluate(() => {
                const p = window.__jank; p.stop = true;
                return { longTasks: p.longTasks, worstGapMs: Math.round(Math.max(...p.gaps)), frames: p.gaps.length };
            });
            const after = await page.evaluate(() => window.__routineDebug.renderer.getPipelineStatus());
            check(pillSeen, '"Compiling shaders…" shown while the Connectome pipelines compile');
            const cg = after.ready.find((g) => g.name === 'connectome');
            check(Boolean(cg), 'Connectome pipelines ready after the switch', cg ? `${cg.ms} ms in the background` : '');
            console.log(`[verify_gpu_context] info style switch: long tasks ${JSON.stringify(jank.longTasks)}, worst frame gap ${jank.worstGapMs} ms over ${jank.frames} frames`);
            const gpuError = await page.evaluate(() => String(window.__routineDebug.renderer.lastGPUError ?? ''));
            check(!gpuError, 'no GPU validation error', gpuError);
        }
        await page.close();
    }

    // --- WebGPU: reduced adapter limits ------------------------------------------
    {
        const page = await browser.newPage({ viewport: { width: 640, height: 480 } });
        await page.addInitScript(reduceAdapterLimits, { maxStorageBufferBindingSize: 8 * 1024 * 1024 });
        await page.goto(`${server.url}?renderer=webgpu`);
        await appReady(page);
        const backend = await page.evaluate(() => window.__routineDebug.renderer.backendType);
        if (backend === 'webgpu') {
            const result = await page.evaluate(() => {
                const r = window.__routineDebug.renderer;
                const select = document.getElementById('select-voxel-dim');
                const option64 = [...select.options].find((o) => o.value === '64');
                let refused = '';
                try { r.setVoxelDim(64); } catch (err) { refused = err.message; }
                return {
                    dims: [...r.capabilities.supportedVoxelDims],
                    tier: r.capabilities.tier,
                    shortfalls: r.capabilities.shortfalls,
                    disabled: option64.disabled,
                    refused,
                    voxelDim: r.voxelDim,
                    gpuError: String(r.lastGPUError ?? ''),
                };
            });
            check(JSON.stringify(result.dims) === '[32,48]', 'reduced adapter: supportedVoxelDims excludes 64', `${JSON.stringify(result.dims)}, tier ${result.tier}`);
            check(result.disabled, 'reduced adapter: the UI disables 64³');
            check(/64³ field unavailable: maxStorageBufferBindingSize/.test(result.refused) && result.voxelDim !== 64, 'reduced adapter: setVoxelDim(64) refused with the limit named', result.refused);
            check(!result.gpuError, 'reduced adapter: no validation errors', result.gpuError);
            await page.waitForTimeout(500);
            const still = await page.evaluate(() => window.__routineDebug.renderer.isRunning);
            check(still, 'reduced adapter: still rendering');
        }
        await page.close();
    }

    // --- WebGPU: HDR output (display forced to report HDR) -----------------------------
    {
        const page = await browser.newPage({ viewport: { width: 640, height: 480 } });
        await page.addInitScript(() => {
            const real = window.matchMedia.bind(window);
            window.matchMedia = (q) => (q.includes('dynamic-range: high') ? { matches: true, media: q, addEventListener() {}, removeEventListener() {} } : real(q));
        });
        await page.goto(`${server.url}?renderer=webgpu`);
        await appReady(page);
        if (await page.evaluate(() => window.__routineDebug.renderer.backendType) === 'webgpu') {
            const hdr = await page.evaluate(async () => {
                const r = window.__routineDebug.renderer;
                window.__routineDebug.player.stop();
                const available = r.capabilities.hdrOutput;
                if (!available) return { available };
                r.setParams({ style: 2 });
                await r.loadPipelineGroup('connectome');
                const on = await r.setHdrOutput(true);
                const config = r.context.getConfiguration();
                // Connectome was compiled for the SDR format: it must recompile.
                const recompiling = !r.getPipelineStatus().ready.some((g) => g.name === 'connectome');
                await r.loadPipelineGroup('connectome');
                // Readback through COPY_SRC (session capture's path), in the frame's own task.
                r.stop();
                r.isRunning = true;
                r.render();
                r.isRunning = false;
                const texture = r.context.getCurrentTexture();
                const buffer = r.device.createBuffer({ size: 256 * 1, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
                const encoder = r.device.createCommandEncoder();
                encoder.copyTextureToBuffer({ texture, origin: { x: Math.floor(texture.width / 2), y: Math.floor(texture.height / 2) } }, { buffer, bytesPerRow: 256 }, { width: 1, height: 1 });
                r.device.queue.submit([encoder.finish()]);
                await buffer.mapAsync(GPUMapMode.READ);
                const copied = buffer.getMappedRange().byteLength > 0;
                buffer.unmap();
                const dataUrl = r.canvas.toDataURL('image/png');
                const off = await r.setHdrOutput(false);
                r.start();
                return {
                    available, on, off, recompiling, copied,
                    format: config.format, toneMapping: config.toneMapping?.mode,
                    status: r.getPipelineStatus(), png: dataUrl.length,
                    gpuError: String(r.lastGPUError ?? ''),
                };
            });
            if (!hdr.available) {
                console.log('[verify_gpu_context] info HDR: this Chromium does not expose canvas toneMapping; HDR checks skipped.');
            } else {
                check(hdr.on && hdr.format === 'rgba16float' && hdr.toneMapping === 'extended', 'HDR on: rgba16float + extended tone mapping', `${hdr.format} / ${hdr.toneMapping}`);
                check(hdr.recompiling, 'HDR on: scene-format pipeline groups recompile for the new format');
                check(hdr.copied && hdr.png > 1000, 'HDR on: swap chain readback (COPY_SRC) and canvas capture still work');
                check(hdr.off && hdr.status.canvasFormat !== 'rgba16float' && !hdr.status.hdrOutput, 'HDR off: back to the SDR format', hdr.status.canvasFormat);
                check(!hdr.gpuError, 'HDR toggle: no GPU validation error', hdr.gpuError);
            }
        }
        await page.close();
    }

    // --- WebGPU dev build: a broken shader names itself -----------------------------
    {
        const page = await browser.newPage({ viewport: { width: 640, height: 480 } });
        const consoleLines = [];
        page.on('console', (m) => consoleLines.push(m.text()));
        await page.route('**/src/shaders/fiber.js*', async (route) => {
            const response = await route.fetch();
            const body = (await response.text()).replace(
                'export const fiberFragmentShader = `',
                'export const fiberFragmentShader = `\nconst BROKEN_ON_PURPOSE: f32 = not_a_symbol;',
            );
            await route.fulfill({ response, body });
        });
        await page.goto(`${server.url}?renderer=webgpu`);
        await appReady(page);
        if (await page.evaluate(() => window.__routineDebug.renderer.backendType) === 'webgpu') {
            await page.evaluate(async () => {
                window.__routineDebug.player.stop();
                window.__routineDebug.renderer.setParams({ style: 2 });
                await window.__routineDebug.renderer.loadPipelineGroup('connectome');
            });
            await page.waitForTimeout(1200);
            const line = consoleLines.find((l) => l.startsWith('[shader fiber.js:fiberFragmentShader]'));
            check(Boolean(line) && /^\[shader fiber\.js:fiberFragmentShader\] \d+:\d+ /.test(line), 'broken WGSL: console names shader and line:col', line?.split('\n')[0] ?? 'no [shader …] line');
            const ui = await page.evaluate(() => ({
                messages: document.getElementById('gpu-shader-messages')?.textContent ?? '',
                pill: document.querySelector('.pipeline-compile-status')?.textContent ?? '',
                running: window.__routineDebug.renderer.isRunning,
            }));
            check(ui.messages.includes('[shader fiber.js:fiberFragmentShader]'), 'broken WGSL: shown in the GPU Diagnostics panel');
            check(/failed: connectome/.test(ui.pill), 'broken WGSL: the status pill reports the failed group', ui.pill);
            check(ui.running, 'broken WGSL: the renderer keeps running (other styles unaffected)');
        }
        await page.close();
    }

    // --- WebGL2: capabilities and context loss → restore ---------------------------
    {
        const page = await browser.newPage({ viewport: { width: 640, height: 480 } });
        await page.goto(`${server.url}?renderer=webgl`);
        await appReady(page);
        const caps = await page.evaluate(() => {
            const c = window.__routineDebug.renderer.capabilities;
            return { backend: c.backend, initialized: c.initialized, frozen: Object.isFrozen(c), clipmap: c.clipmapSupported, adapter: c.adapter };
        });
        check(caps.initialized && caps.backend === 'webgl' && caps.frozen && !caps.clipmap, 'WebGL2 capabilities initialised and frozen', JSON.stringify(caps.adapter));
        const attrs = await page.evaluate(() => window.__routineDebug.renderer.gl.getContextAttributes());
        check(attrs.alpha === false && attrs.powerPreference === 'high-performance', 'WebGL2 context: alpha false, high-performance', JSON.stringify({ alpha: attrs.alpha, powerPreference: attrs.powerPreference, desynchronized: attrs.desynchronized }));

        const frame = () => page.evaluate(() => {
            const r = window.__routineDebug.renderer;
            const gl = r.gl;
            const px = new Uint8Array(4 * 64 * 64);
            // Draw in this task so readPixels sees it (preserveDrawingBuffer is
            // off). drawScene(), not render(): render() would start a second loop.
            r.drawScene(r.updateMatrices());
            gl.readPixels(Math.floor(gl.drawingBufferWidth / 2) - 32, Math.floor(gl.drawingBufferHeight / 2) - 32, 64, 64, gl.RGBA, gl.UNSIGNED_BYTE, px);
            let lit = 0; let sum = 0;
            for (let i = 0; i < px.length; i += 4) { const s = px[i] + px[i + 1] + px[i + 2]; sum += s; if (s > 40) lit++; }
            return { lit, sum, time: r.time };
        });
        const before = await frame();
        check(before.lit > 50, 'WebGL2 renders the brain before the loss', `${before.lit} lit px`);
        const lost = await page.evaluate(async () => {
            const r = window.__routineDebug.renderer;
            window.__loseExt = r.gl.getExtension('WEBGL_lose_context');
            window.__loseExt.loseContext();
            await new Promise((res) => setTimeout(res, 300));
            return { isContextLost: r.isContextLost, isRunning: r.isRunning };
        });
        check(lost.isContextLost && !lost.isRunning, 'context lost: loop stopped, renderer marked lost', JSON.stringify(lost));
        await page.evaluate(() => window.__loseExt.restoreContext());
        await page.waitForFunction(() => !window.__routineDebug.renderer.isContextLost && window.__routineDebug.renderer.isRunning, null, { timeout: 30_000 });
        await page.waitForTimeout(500);
        const a = await frame();
        await page.waitForTimeout(700);
        const b = await frame();
        check(a.lit > 50, 'context restored: the brain renders again', `${a.lit} lit px`);
        check(b.time > a.time && a.sum !== b.sum, 'context restored: the brain animates', `time ${a.time.toFixed(2)} → ${b.time.toFixed(2)}`);
        await page.close();
    }
} finally {
    await browser?.close();
    server.stop();
}

if (failures) {
    console.error(`[verify_gpu_context] ${failures} check(s) failed.`);
    process.exit(1);
}
console.log('[verify_gpu_context] PASS');
