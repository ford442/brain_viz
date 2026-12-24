// scripts/check-bundle-size.mjs
// [Neuro-Weaver] Size budgets for the production build, against
// scripts/bundle-budget.json. Fails if
//   - the entry chunk is over `limits.entryBytes` (a hard cap, --update does not move it),
//   - a first visit downloads more than `limits.firstLoadGzipBytes` (likewise),
//   - any .js/.css/.wasm/.onnx in dist/assets/, or the JS total, grew more than
//     BUNDLE_TOLERANCE (default 10%), or a new file over 20 kB appeared.
//
//   npm run build && npm run check:bundle
//   node scripts/check-bundle-size.mjs --update   # accept the current sizes
//
// "First visit" is what the app fetches without being asked: index.html, the
// entry, the stylesheet, the larger of the two renderer backends and every
// feature chunk (src/main-features.js), gzipped as the host sends them. Files
// matching ON_DEMAND wait for a click; `npm run smoke:prod` holds the running
// app to that with its network log. See docs/performance.md.
import { readdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { dirname, extname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';
import { ON_DEMAND } from './lib/on-demand.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const DIST = join(ROOT, 'dist');
const ASSETS = join(DIST, 'assets');
const BUDGET = join(ROOT, 'scripts', 'bundle-budget.json');
const TOLERANCE = Number(process.env.BUNDLE_TOLERANCE || 0.10);
const NEW_CHUNK_LIMIT = 20 * 1024;
const BUDGETED = ['.js', '.mjs', '.css', '.wasm', '.onnx'];
const BACKENDS = ['brain-renderer.js', 'brain-renderer-webgl.js'];

if (!existsSync(ASSETS)) {
    console.error('[check-bundle-size] dist/assets/ not found — run `npm run build` first.');
    process.exit(1);
}

/** `index-CH-j6ifi.js` → `index.js`: Vite appends `-<8-char hash>`. */
const stableName = (file) => file.replace(/-[A-Za-z0-9_-]{8}(?=\.[a-z]+$)/, '');
const kb = (n) => `${(n / 1000).toFixed(1)} kB`;
const sum = (values) => Object.values(values).reduce((a, b) => a + b, 0);

/** @type {Record<string, number>} raw bytes by stable name */
const chunks = {};
/** @type {Record<string, number>} gzipped bytes of what a first visit may fetch */
const firstLoad = { 'index.html': gzipSync(readFileSync(join(DIST, 'index.html'))).length };
for (const file of readdirSync(ASSETS).filter((f) => BUDGETED.includes(extname(f))).sort()) {
    const name = stableName(file);
    const bytes = readFileSync(join(ASSETS, file));
    chunks[name] = (chunks[name] || 0) + bytes.length;
    if (!ON_DEMAND.test(file)) firstLoad[name] = (firstLoad[name] || 0) + gzipSync(bytes).length;
}
// Only one backend is downloaded; count the larger.
const [lighter] = BACKENDS.filter((n) => n in firstLoad).sort((a, b) => firstLoad[a] - firstLoad[b]);
if (!BACKENDS.every((n) => n in firstLoad)) {
    console.error(`[check-bundle-size] FAIL — expected separate chunks for both backends (${BACKENDS.join(', ')}).`);
    process.exit(1);
}
delete firstLoad[lighter];
const firstLoadBytes = sum(firstLoad);
const jsTotal = sum(Object.fromEntries(Object.entries(chunks).filter(([n]) => /\.m?js$/.test(n))));

const budget = JSON.parse(readFileSync(BUDGET, 'utf8'));
const { limits } = budget;
const problems = [];
if (!(chunks['index.js'] <= limits.entryBytes)) problems.push(`entry chunk index.js: ${kb(chunks['index.js'])}, over the hard limit of ${kb(limits.entryBytes)}`);
if (!(firstLoadBytes <= limits.firstLoadGzipBytes)) problems.push(`first visit: ${kb(firstLoadBytes)} gzipped, over the hard limit of ${kb(limits.firstLoadGzipBytes)}`);

if (process.argv.includes('--update')) {
    writeFileSync(BUDGET, JSON.stringify({ limits, total: jsTotal, chunks }, null, 2) + '\n');
    console.log(`[check-bundle-size] wrote ${BUDGET}: ${Object.keys(chunks).length} files, ${kb(jsTotal)} of JS.`);
} else {
    const check = (label, now, was) => {
        const growth = (now - was) / was;
        const line = `${label}: ${kb(was)} → ${kb(now)} (${growth >= 0 ? '+' : ''}${(growth * 100).toFixed(1)}%)`;
        if (growth > TOLERANCE) problems.push(line);
        else if (Math.abs(growth) > 0.005) console.log(`[check-bundle-size]   ${line}`);
    };
    for (const [name, size] of Object.entries(chunks)) {
        if (name in budget.chunks) check(name, size, budget.chunks[name]);
        else if (size > NEW_CHUNK_LIMIT) problems.push(`${name}: new file, ${kb(size)} (> ${kb(NEW_CHUNK_LIMIT)} unbudgeted)`);
    }
    check('JS total', jsTotal, budget.total);
}

console.log(`[check-bundle-size] entry ${kb(chunks['index.js'])} (limit ${kb(limits.entryBytes)}); first visit ${kb(firstLoadBytes)} gzipped in ${Object.keys(firstLoad).length} files (limit ${kb(limits.firstLoadGzipBytes)}).`);
if (problems.length) {
    console.error(`[check-bundle-size] FAIL:\n  ${problems.join('\n  ')}`);
    console.error('[check-bundle-size] Intended growth? `node scripts/check-bundle-size.mjs --update` and commit scripts/bundle-budget.json. The hard limits are edited by hand, with a reason.');
    process.exit(1);
}
console.log(`[check-bundle-size] OK — ${Object.keys(chunks).length} files, ${kb(jsTotal)} of JS, within ${(TOLERANCE * 100).toFixed(0)}% of budget.`);
