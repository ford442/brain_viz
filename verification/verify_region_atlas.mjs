// verification/verify_region_atlas.mjs
// [Anatomy] Browser checks for the region atlas (docs/tensor-physics.md §3.1)
// in the real app, on WebGPU (SwiftShader) and the WebGL2 fallback:
//
//   default        both backends start with the procedural atlas at 32³
//   setVoxelDim    48³ then 64³: the atlas is regenerated at the new dim and,
//                  on WebGPU, the r8uint label texture is recreated at that
//                  size, holds exactly the atlas's labels (read back through a
//                  compute pass), and every bind group that binds it — scene,
//                  avatar/partner, coarse step, brick step — is a new object
//   setRegionAtlas a fixed label volume at 32³ set while the field is 64³ is
//                  mode-filtered to 64³ and uploaded; null restores the
//                  procedural atlas; an invalid atlas throws and changes nothing
//   health         frames keep coming and no GPU validation error is raised
//   fine brick     (WebGPU) with the clipmap brick simulating, a resolution
//                  change and then a fast-decay atlas leave it simulating
//                  without a validation error, and the fine field collapses
//                  under that atlas — the brick step reads the labels
//
//   node verification/verify_region_atlas.mjs
//
// SKIP (exit 0) without a WebGPU adapter unless REQUIRE_WEBGPU=1; the WebGL2
// checks still run.
import { launchBrowser } from '../scripts/lib/chromium.mjs';
import { startDevServer } from '../scripts/lib/dev-server.mjs';

const PORT = Number(process.env.PORT || 5187);
const REQUIRE = process.env.REQUIRE_WEBGPU === '1';
let failures = 0;
const check = (ok, label, detail = '') => {
    console.log(`[verify_region_atlas] ${ok ? 'ok  ' : 'FAIL'} ${label}${detail ? ` — ${detail}` : ''}`);
    if (!ok) failures++;
};

/** @param {string} reason @returns {never} */
function skip(reason) {
    console.warn(`\n!!! verify_region_atlas SKIPPED — ${reason}\n`);
    process.exit(REQUIRE ? 1 : 0);
}

const appReady = (page) => page.waitForFunction(() => window.__routineDebug?.renderer?.isRunning, null, { timeout: 180_000 });

/**
 * In-page: the renderer's atlas state, and on WebGPU what the GPU holds — the
 * label texture read back through a compute pass and compared voxel by voxel
 * with the atlas, plus the identity of every bind group that binds it.
 */
async function snapshot() {
    const r = window.__routineDebug.renderer;
    const atlas = r.getRegionAtlas();
    const { makeProceduralAtlas } = await import('/src/anatomy/procedural-atlas.js');
    const counts = new Array(atlas.regions.length).fill(0);
    for (const l of atlas.labels) counts[l]++;
    let proceduralMatch = null;
    if (atlas.id === 'procedural') {
        const expected = makeProceduralAtlas(atlas.dim).labels;
        proceduralMatch = expected.length === atlas.labels.length && expected.every((v, i) => v === atlas.labels[i]);
    }
    const out = { id: atlas.id, dim: atlas.dim, voxelDim: r.voxelDim, counts, proceduralMatch, time: r.time };
    if (r.backendType !== 'webgpu') return out;

    const device = r.device;
    const tex = r.regionLabelTexture;
    out.texture = [tex.width, tex.height, tex.depthOrArrayLayers];
    out.groups = {};
    window.__atlasGroupIds ??= new WeakMap();
    let nextId = window.__atlasNextId ?? 1;
    for (const key of ['bindGroup', 'avatarABindGroup', 'partnerBindGroup', 'computeBindGroup', 'brickBindGroup']) {
        // Two of each, swapped after every field step (field-pass.js).
        const pair = [r[key], r._fieldAlternates[key]].filter(Boolean);
        if (!pair.length) { out.groups[key] = null; continue; }
        out.groups[key] = pair.map((g) => {
            if (!window.__atlasGroupIds.has(g)) window.__atlasGroupIds.set(g, nextId++);
            return window.__atlasGroupIds.get(g);
        }).sort((a, b) => a - b);
    }
    window.__atlasNextId = nextId;

    const n = atlas.dim ** 3;
    const module = device.createShaderModule({ code: `
        @group(0) @binding(0) var labels: texture_3d<u32>;
        @group(0) @binding(1) var<storage, read_write> outLabels: array<u32>;
        @compute @workgroup_size(64) fn main(@builtin(global_invocation_id) id: vec3<u32>) {
            let d = textureDimensions(labels).x;
            if (id.x >= d * d * d) { return; }
            outLabels[id.x] = textureLoad(labels, vec3<u32>(id.x % d, (id.x / d) % d, id.x / (d * d)), 0).r;
        }` });
    const pipeline = device.createComputePipeline({ layout: 'auto', compute: { module, entryPoint: 'main' } });
    const storage = device.createBuffer({ size: n * 4, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC });
    const readback = device.createBuffer({ size: n * 4, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST });
    const group = device.createBindGroup({
        layout: pipeline.getBindGroupLayout(0),
        entries: [{ binding: 0, resource: tex.createView() }, { binding: 1, resource: { buffer: storage } }],
    });
    const encoder = device.createCommandEncoder();
    const pass = encoder.beginComputePass();
    pass.setPipeline(pipeline);
    pass.setBindGroup(0, group);
    pass.dispatchWorkgroups(Math.ceil(n / 64));
    pass.end();
    encoder.copyBufferToBuffer(storage, 0, readback, 0, n * 4);
    device.queue.submit([encoder.finish()]);
    await readback.mapAsync(GPUMapMode.READ);
    const gpu = new Uint32Array(readback.getMappedRange());
    let mismatches = 0;
    for (let i = 0; i < n; i++) if (gpu[i] !== atlas.labels[i]) mismatches++;
    readback.unmap();
    storage.destroy();
    readback.destroy();
    out.gpuMismatches = mismatches;
    out.gpuError = String(r.lastGPUError ?? '');
    return out;
}

/** In-page: a fixed (non-generator) 32³ label volume, two slabs along x. */
async function setSlabAtlas() {
    const { createRegionAtlas } = await import('/src/anatomy/region-atlas.js');
    const dim = 32;
    const labels = new Uint8Array(dim ** 3);
    for (let i = 0; i < labels.length; i++) labels[i] = (i % dim) < 16 ? 1 : 2;
    const regions = [
        { name: 'rest', zone: 0, decay: 0.96, diffusion: 0.1, flowBias: 0 },
        { name: 'left', zone: 1, decay: 0.99, diffusion: 0.12, flowBias: -1 },
        { name: 'right', zone: 2, decay: 0.93, diffusion: 0.05, flowBias: 0 },
    ];
    const r = window.__routineDebug.renderer;
    const set = r.setRegionAtlas(createRegionAtlas({ id: 'slabs', dim, labels, regions }));
    let boundaryOk = true;
    const d = set.dim;
    for (let i = 0; i < set.labels.length; i++) if (set.labels[i] !== ((i % d) < d / 2 ? 1 : 2)) { boundaryOk = false; break; }
    return { returnedDim: set.dim, boundaryOk };
}

/** In-page: an invalid atlas must throw and leave the atlas in effect alone. */
function setInvalidAtlas() {
    const r = window.__routineDebug.renderer;
    const before = r.getRegionAtlas();
    let threw = '';
    try {
        r.setRegionAtlas({ id: 'gain', dim: r.voxelDim, labels: new Uint8Array(r.voxelCount), regions: [{ zone: 0, decay: 1.2, diffusion: 0.1, flowBias: 0 }] });
    } catch (e) { threw = String(e.message); }
    return { threw, unchanged: r.getRegionAtlas() === before };
}

const PROCEDURAL_COUNTS_32 = [4301, 10240, 11264, 5280, 1683];

async function runBackend(browser, backend) {
    const page = await browser.newPage({ viewport: { width: 480, height: 360 } });
    const pageErrors = [];
    page.on('pageerror', (e) => pageErrors.push(String(e)));
    await page.goto(`${server.url}?renderer=${backend}`);
    await appReady(page);
    const actual = await page.evaluate(() => window.__routineDebug.renderer.backendType);
    if (actual !== backend) {
        if (backend === 'webgpu' && REQUIRE) skip(`the app fell back to ${actual}.`);
        console.warn(`[verify_region_atlas] ${backend} unavailable (got ${actual}); its checks skipped.`);
        await page.close();
        return;
    }
    const tag = backend === 'webgpu' ? 'WebGPU' : 'WebGL2';
    const gpu = backend === 'webgpu';
    const settle = () => page.waitForTimeout(600);

    let s = await page.evaluate(snapshot);
    check(s.id === 'procedural' && s.dim === 32 && s.proceduralMatch, `${tag}: starts with the procedural atlas at 32³`, `counts ${s.counts.join('/')}`);
    check(JSON.stringify(s.counts) === JSON.stringify(PROCEDURAL_COUNTS_32), `${tag}: procedural lobes at 32³ are the committed ones`);
    if (gpu) check(s.gpuMismatches === 0 && s.texture.join() === '32,32,32', `${tag}: label texture holds the atlas`, `${s.texture.join('×')}, ${s.gpuMismatches} mismatches`);
    let previousGroups = s.groups;

    for (const dim of [48, 64]) {
        await page.evaluate((d) => window.__routineDebug.renderer.setVoxelDim(d), dim);
        await settle();
        s = await page.evaluate(snapshot);
        check(s.voxelDim === dim && s.dim === dim && s.proceduralMatch, `${tag}: setVoxelDim(${dim}) regenerates the procedural atlas at ${dim}³`, `counts ${s.counts.join('/')}`);
        if (gpu) {
            check(s.texture.join() === `${dim},${dim},${dim}` && s.gpuMismatches === 0, `${tag}: ${dim}³ label texture recreated and uploaded`, `${s.texture.join('×')}, ${s.gpuMismatches} mismatches`);
            const shares = (k) => previousGroups[k].some((id) => s.groups[k]?.includes(id));
            const rebuilt = Object.keys(previousGroups).filter((k) => previousGroups[k] !== null && !shares(k));
            const kept = Object.keys(previousGroups).filter((k) => previousGroups[k] !== null && shares(k));
            check(kept.length === 0, `${tag}: ${dim}³ every bind group holding the atlas was rebuilt`, `rebuilt ${rebuilt.join(', ')}${kept.length ? `; KEPT ${kept.join(', ')}` : ''}`);
            previousGroups = s.groups;
            check(!s.gpuError, `${tag}: ${dim}³ no GPU validation error`, s.gpuError);
        }
    }

    const slabs = await page.evaluate(setSlabAtlas);
    await settle();
    s = await page.evaluate(snapshot);
    check(slabs.returnedDim === 64 && s.id === 'slabs' && s.dim === 64 && slabs.boundaryOk,
        `${tag}: a 32³ label volume set at 64³ is mode-filtered to 64³`, `counts ${s.counts.join('/')}`);
    if (gpu) {
        check(s.gpuMismatches === 0, `${tag}: the new atlas is what the GPU reads`, `${s.gpuMismatches} mismatches`);
        check(Object.keys(previousGroups).every((k) => String(s.groups[k]) === String(previousGroups[k])),
            `${tag}: same-dim setRegionAtlas rewrites contents, keeps the bind groups`);
    }
    const t0 = s.time;
    await page.evaluate(() => window.__routineDebug.renderer.setVoxelDim(32));
    await settle();
    s = await page.evaluate(snapshot);
    check(s.dim === 32 && s.id === 'slabs' && s.counts[1] === 16384 && s.counts[2] === 16384,
        `${tag}: setVoxelDim(32) mode-filters the label volume back`, `counts ${s.counts.join('/')}`);
    if (gpu) check(s.gpuMismatches === 0, `${tag}: 32³ round trip uploaded`, `${s.gpuMismatches} mismatches`);

    const invalid = await page.evaluate(setInvalidAtlas);
    check(/decay/.test(invalid.threw) && invalid.unchanged, `${tag}: an invalid atlas throws and changes nothing`, invalid.threw);

    await page.evaluate(() => window.__routineDebug.renderer.setRegionAtlas(null));
    await settle();
    s = await page.evaluate(snapshot);
    check(s.id === 'procedural' && s.proceduralMatch, `${tag}: setRegionAtlas(null) restores the procedural atlas`);
    if (gpu) {
        check(s.gpuMismatches === 0, `${tag}: …and uploads it`, `${s.gpuMismatches} mismatches`);
        check(!s.gpuError, `${tag}: no GPU validation error over the whole run`, s.gpuError);
    }
    check(s.time > t0, `${tag}: still animating`, `time ${t0.toFixed(2)} → ${s.time.toFixed(2)}`);
    check(pageErrors.length === 0, `${tag}: no page errors`, pageErrors.join(' | '));
    await page.close();
}

/** WebGPU: the fine brick (src/shaders/brick-compute.js) steps with the atlas too. */
async function runBrick(browser) {
    const page = await browser.newPage({ viewport: { width: 360, height: 270 } });
    const pageErrors = [];
    page.on('pageerror', (e) => pageErrors.push(String(e)));
    await page.goto(`${server.url}?renderer=webgpu`);
    await page.waitForFunction(() => window.__clipmapDebug?.renderer?.isRunning, null, { timeout: 180_000 });
    if (await page.evaluate(() => window.__clipmapDebug.renderer.backendType) !== 'webgpu') { await page.close(); return; }
    const waitSim = async (seconds) => {
        await page.evaluate(() => { window.__simMark = window.__clipmapDebug.renderer.time; });
        await page.waitForFunction((sec) => window.__clipmapDebug.renderer.time - window.__simMark >= sec - 1e-6, seconds,
            { timeout: 600_000, polling: 100 });
    };
    const brick = () => page.evaluate(async () => {
        const d = window.__clipmapDebug;
        const st = d.getState();
        const snap = await d.renderer.readBrickSnapshot();
        let mean = null;
        if (snap) { let sum = 0; for (const v of snap.fine) sum += v; mean = sum / snap.fine.length; }
        return { active: st.active, mode: st.mode, mean, gpuError: String(d.renderer.lastGPUError ?? '') };
    });
    // As verification/verify_clipmap_webgpu.py: heatmap, zoomed onto the occipital pole.
    await page.evaluate(() => {
        const d = window.__clipmapDebug, r = d.renderer;
        d.setOptions({ autoQuality: false, focus: 'camera', jobBudgetMs: 60 });
        r.setParams({ style: 3, spikeThreshold: 1.0, amplitude: 0.1 });
        r.zoom = r.targetZoom = 2.5;
        r.rotation.y = r.targetRotation.y = Math.PI;
        r.rotation.x = r.targetRotation.x = 0.0;
    });
    await waitSim(0.8);
    let b = await brick();
    check(b.active && b.mode === 'simulate', 'WebGPU brick: simulating with the procedural atlas', `mode ${b.mode}`);
    await page.evaluate(() => window.__clipmapDebug.renderer.setVoxelDim(48));
    await waitSim(0.4);
    b = await brick();
    check(b.mode === 'simulate' && !b.gpuError, 'WebGPU brick: still simulating after setVoxelDim(48)', b.gpuError);
    const before = b.mean;
    await page.evaluate(async () => {
        const { createRegionAtlas } = await import('/src/anatomy/region-atlas.js');
        const r = window.__clipmapDebug.renderer;
        r.setRegionAtlas(createRegionAtlas({
            id: 'fast-decay', dim: r.voxelDim, labels: new Uint8Array(r.voxelCount),
            regions: [{ name: 'fast', zone: 0, decay: 0.5, diffusion: 0.0, flowBias: 0 }],
        }));
    });
    await waitSim(0.4);
    b = await brick();
    check(b.mode === 'simulate' && !b.gpuError, 'WebGPU brick: still simulating under a loaded atlas', b.gpuError);
    check(b.mean !== null && before !== null && b.mean < before * 0.5, 'WebGPU brick: the fine field follows the atlas (decay 0.5 collapses it)',
        `fine mean ${before?.toFixed(4)} → ${b.mean?.toFixed(4)}`);
    check(pageErrors.length === 0, 'WebGPU brick: no page errors', pageErrors.join(' | '));
    await page.close();
}

const server = await startDevServer(PORT);
let browser;
try {
    browser = await launchBrowser(skip);
    await runBackend(browser, 'webgpu');
    await runBrick(browser);
    await runBackend(browser, 'webgl');
} finally {
    await browser?.close();
    server.stop();
}

if (failures) {
    console.error(`[verify_region_atlas] FAIL (${failures})`);
    process.exit(1);
}
console.log('[verify_region_atlas] PASS');
