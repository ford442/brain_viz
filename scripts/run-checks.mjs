#!/usr/bin/env node
// scripts/run-checks.mjs
// [Neuro-Weaver] `npm test`: every headless check, side by side, and all of them
// run to the end — a failing one never hides the others. CI runs the same npm
// scripts as separate jobs (.github/workflows/ci.yml).
//
//   npm test                 # all of them
//   npm run test:unit        # one of them
import { spawn } from 'node:child_process';

const CHECKS = ['test:unit', 'check:facade', 'lint', 'typecheck', 'knip'];

/** @param {string} script @returns {Promise<{ script: string, ok: boolean, seconds: number, output: string }>} */
function run(script) {
    const started = Date.now();
    return new Promise((resolve) => {
        const chunks = [];
        // `npm_execpath` is the npm that started us; node runs it directly, so no shell is needed.
        const npm = process.env.npm_execpath;
        const child = npm
            ? spawn(process.execPath, [npm, 'run', '--silent', script], { stdio: ['ignore', 'pipe', 'pipe'] })
            : spawn('npm', ['run', '--silent', script], { stdio: ['ignore', 'pipe', 'pipe'], shell: process.platform === 'win32' });
        child.stdout.on('data', (d) => chunks.push(d));
        child.stderr.on('data', (d) => chunks.push(d));
        const done = (ok, extra = '') => resolve({ script, ok, seconds: (Date.now() - started) / 1000, output: Buffer.concat(chunks).toString() + extra });
        child.on('error', (error) => done(false, String(error)));
        child.on('close', (code) => done(code === 0));
    });
}

// Each check's output is printed whole when it ends, so parallel runs do not interleave.
const results = await Promise.all(CHECKS.map((script) => run(script).then((r) => {
    console.log(`\n──── ${r.script}: ${r.ok ? 'ok' : 'FAILED'} (${r.seconds.toFixed(1)} s) ────`);
    if (r.output.trim()) console.log(r.output.trimEnd());
    return r;
})));

console.log(`\n${results.map((r) => `${r.ok ? 'ok    ' : 'FAILED'} ${r.script}`).join('\n')}`);
process.exitCode = results.every((r) => r.ok) ? 0 : 1;
