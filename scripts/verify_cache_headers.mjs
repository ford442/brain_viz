#!/usr/bin/env node
// scripts/verify_cache_headers.mjs
// [Neuro-Weaver] Checks a deployed site's Cache-Control (and compression)
// against the policy in docs/performance.md § Caching, with `curl -I`.
//
//   npm run verify:cache -- https://test.1ink.us/brain-viz/
//
// Exit 0 = the host follows the policy. The headers are printed either way, so
// the output can go into a release report as it is.
import { execFileSync } from 'node:child_process';

const base = process.argv[2]?.replace(/\/*$/, '/');
if (!base || !/^https?:\/\//.test(base)) {
    console.error('usage: npm run verify:cache -- <https://host/brain-viz/>');
    process.exit(2);
}

/** @param {string[]} args */
const curl = (args) => execFileSync('curl', ['-sS', '--max-time', '30', ...args], { encoding: 'latin1', maxBuffer: 64 * 1024 * 1024 });

/** @param {string} path @returns {{ status: string, headers: Record<string, string[]> }} */
function head(path) {
    const text = curl(['-I', '-H', 'Accept-Encoding: br, gzip', new URL(path, base).toString()]);
    const block = text.trim().split(/\r?\n\r?\n/).pop() ?? ''; // the last one: a proxy's CONNECT answer comes first
    const [status, ...lines] = block.split(/\r?\n/);
    /** @type {Record<string, string[]>} */
    const headers = {};
    for (const line of lines) {
        const i = line.indexOf(':');
        if (i > 0) (headers[line.slice(0, i).trim().toLowerCase()] ??= []).push(line.slice(i + 1).trim());
    }
    return { status, headers };
}

const page = curl(['--compressed', base]).replaceAll('\0', ''); // also readable if the host re-encoded it as UTF-16
const assets = [...new Set([...page.matchAll(/(?:src|href)="[^"]*?(assets\/[^"]+)"/g)].map((m) => m[1]))];
if (!assets.length) {
    console.error(`[cache] FAIL — ${base} references no assets/… files; is this the app?`);
    process.exit(1);
}
const FILES = [
    { path: '', kind: 'revalidate' },
    { path: 'version.json', kind: 'revalidate' },
    { path: 'routines/deep_thought.json', kind: 'revalidate' },
    ...assets.map((path) => ({ path, kind: 'immutable' })),
];

let failures = 0;
for (const { path, kind } of FILES) {
    const { status, headers } = head(path);
    const values = headers['cache-control'] ?? [];
    const cc = values.join(', ').toLowerCase();
    const maxAge = Number(/max-age=(\d+)/.exec(cc)?.[1] ?? NaN);
    /** @type {string[]} */
    const problems = [];
    if (!/ 200\b/.test(status)) problems.push(`answered "${status}"`);
    if (values.length > 1) problems.push(`${values.length} Cache-Control headers; two rules are fighting`);
    if (kind === 'immutable' && !(maxAge >= 31536000 && /immutable/.test(cc))) problems.push('hashed file: expected "public, max-age=31536000, immutable"');
    if (kind === 'revalidate' && !(/no-cache/.test(cc) || (maxAge === 0 && /must-revalidate/.test(cc)))) problems.push('unhashed file: expected "no-cache"');
    if (kind === 'revalidate' && !headers.etag && !headers['last-modified']) problems.push('no ETag or Last-Modified, so it can never answer 304');
    failures += problems.length;
    console.log(`${problems.length ? 'FAIL' : 'ok  '} /${path}\n       ${status}`);
    for (const h of ['cache-control', 'content-encoding', 'content-type', 'etag', 'last-modified']) if (headers[h]) console.log(`       ${h}: ${headers[h].join(' | ')}`);
    for (const p of problems) console.log(`       -> ${p}`);
    if (/\.(js|css)$/.test(path) && !headers['content-encoding']) console.log('       note: sent uncompressed');
}
console.log(failures ? `[cache] FAIL — ${failures} problem(s). The fix is deploy/apache.htaccess or deploy/nginx-cache.conf.` : '[cache] OK — the host follows the policy.');
process.exit(failures ? 1 : 0);
