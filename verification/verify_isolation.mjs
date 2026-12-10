// verification/verify_isolation.mjs
// [Phase D] Is a deployed page cross-origin isolated? `crossOriginIsolated`
// is what makes SharedArrayBuffer exist — and with it the WASM engine's
// pthreads build and its zero-copy shared handoff, and multi-threaded ONNX
// Runtime. deploy.py only uploads files; the host must send COOP/COEP itself
// (deploy/nginx-isolation.conf). The WASM pthreads build may become the
// default (scripts/wasm_flags.sh) only once this passes against production.
//
//   npm run verify:isolation                                   # https://test.1ink.us/brain-viz/
//   npm run verify:isolation -- https://go.1ink.us/brain-viz/  # any URL
//
// Checks, in a real Chromium:
//   1. the page's own response sends COOP same-origin + COEP require-corp;
//   2. `crossOriginIsolated === true` in the page;
//   3. every same-origin script response (module chunks, workers, the
//      Emscripten .mjs glue) carries COEP too — a worker script without it is
//      a separate COEP check, and is how a location-level config misses one;
//   4. no subresource was blocked by COEP/CORP (a cross-origin asset without
//      CORS or Cross-Origin-Resource-Policy);
//   5. if the page comes up on WebGPU and a WASM build is deployed: hybrid
//      mode starts and uses the shared handoff (reported, with thread count).
//
// Exits 1 on any failure of 1–4, or of 5 when the engine reports a reason
// that names isolation. SKIPs (exit 0) only without Playwright/Chromium.
import { launchBrowser } from '../scripts/lib/chromium.mjs';

const url = process.argv[2] || process.env.ISOLATION_URL || 'https://test.1ink.us/brain-viz/';

/** @param {string} reason @returns {never} */
function skip(reason) {
    console.warn(`\n!!! verify_isolation SKIPPED — ${reason}\n`);
    process.exit(0);
}

const problems = [];
const notes = [];
let browser;
try {
    browser = await launchBrowser(skip);
    const page = await browser.newPage({ viewport: { width: 640, height: 480 } });
    const origin = new URL(url).origin;

    /** @type {{url: string, type: string, coep: string|undefined, status: number}[]} */
    const scripts = [];
    page.on('response', (res) => {
        const req = res.request();
        const type = req.resourceType();
        const sameOrigin = res.url().startsWith(origin);
        const isScript = type === 'script' || /\.(m?js)(\?|$)/.test(new URL(res.url()).pathname);
        if (sameOrigin && isScript && res.status() < 400) {
            scripts.push({ url: res.url(), type, coep: res.headers()['cross-origin-embedder-policy'], status: res.status() });
        }
    });
    /** @type {{url: string, error: string}[]} */
    const blocked = [];
    page.on('requestfailed', (req) => {
        const error = req.failure()?.errorText ?? '';
        if (/BLOCKED_BY_RESPONSE|BLOCKED_BY_CORP|CORP|COEP|blocked:/i.test(error)) blocked.push({ url: req.url(), error });
    });

    let response;
    try {
        response = await page.goto(url, { waitUntil: 'load', timeout: 60_000 });
    } catch (err) {
        console.error(`[verify_isolation] FAIL: could not load ${url}: ${err.message}`);
        process.exit(1);
    }
    if (!response) {
        console.error(`[verify_isolation] FAIL: no response for ${url}`);
        process.exit(1);
    }

    // 1. The document's headers.
    const headers = response.headers();
    const coop = headers['cross-origin-opener-policy'];
    const coep = headers['cross-origin-embedder-policy'];
    if (coop !== 'same-origin') problems.push(`document sends Cross-Origin-Opener-Policy: ${coop ?? '(none)'} — needs same-origin`);
    if (coep !== 'require-corp' && coep !== 'credentialless') {
        problems.push(`document sends Cross-Origin-Embedder-Policy: ${coep ?? '(none)'} — needs require-corp`);
    }

    // 2. The page's verdict.
    const isolated = await page.evaluate(() => globalThis.crossOriginIsolated === true);
    const hasSab = await page.evaluate(() => typeof SharedArrayBuffer === 'function');
    if (!isolated) problems.push('crossOriginIsolated is false in the page');
    notes.push(`crossOriginIsolated=${isolated}, SharedArrayBuffer ${hasSab ? 'available' : 'unavailable'}`);

    // 5. The engine end to end, when the page can run it. Also loads the
    // engine worker chunk and the glue, so check 3 sees them.
    const app = await page.waitForFunction(() => window.__routineDebug?.renderer?.isRunning, null, { timeout: 120_000 })
        .then(() => true, () => false);
    if (app) {
        const engine = await page.evaluate(async () => {
            const r = window.__routineDebug.renderer;
            if (r.backendType !== 'webgpu') return { backend: r.backendType };
            const ok = await r.enableWasmMode();
            const e = r.wasmEngine;
            return { backend: 'webgpu', ok, reason: e.unavailableReason, handoff: e.handoff, threads: e.threadCount,
                pthreads: e.buildFeatures?.pthreads ?? null };
        });
        if (engine.backend !== 'webgpu') {
            notes.push(`WASM engine not exercised: the app is on ${engine.backend} here (needs WebGPU)`);
        } else if (engine.ok) {
            notes.push(`WASM engine: running in a worker, ${engine.handoff} handoff, ${engine.threads} thread(s)` +
                `${engine.pthreads ? ' (pthreads build)' : ''}`);
            if (isolated && engine.handoff !== 'shared') problems.push(`isolated page but the engine used the ${engine.handoff} handoff`);
        } else {
            notes.push(`WASM engine unavailable: ${engine.reason}`);
            if (/cross-origin isolated|SharedArrayBuffer/i.test(engine.reason ?? '')) problems.push(`WASM engine refused: ${engine.reason}`);
        }
        await page.waitForTimeout(1000);
    } else {
        notes.push('the app did not start within 120 s — engine check skipped');
    }

    // 3. Same-origin scripts (incl. workers) carry COEP.
    const unseen = new Set();
    for (const s of scripts) {
        if (s.coep !== 'require-corp' && s.coep !== 'credentialless') unseen.add(new URL(s.url).pathname);
    }
    if (coep === 'require-corp' || coep === 'credentialless') {
        for (const path of unseen) {
            problems.push(`${path} is served without Cross-Origin-Embedder-Policy (a worker checks its own script's response)`);
        }
    } else if (unseen.size) {
        notes.push(`${unseen.size} same-origin script(s) also lack COEP — fix the document first, then re-run`);
    }
    notes.push(`${scripts.length} same-origin script responses checked`);

    // 4. Nothing blocked by COEP/CORP.
    for (const b of blocked) problems.push(`blocked by COEP/CORP: ${b.url} (${b.error})`);
} finally {
    await browser?.close();
}

console.log(`[verify_isolation] ${url}`);
for (const n of notes) console.log(`  · ${n}`);
if (problems.length) {
    for (const p of problems) console.error(`  ✗ ${p}`);
    console.error('[verify_isolation] FAIL — see deploy/nginx-isolation.conf and docs/wasm-engine.md → "Threads".');
    process.exit(1);
}
console.log('[verify_isolation] PASS: the page is cross-origin isolated.');
