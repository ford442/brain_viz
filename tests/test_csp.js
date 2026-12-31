// The Content-Security-Policy is written once (scripts/csp.mjs) and repeated by
// the two deploy configs, which cannot import it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { contentSecurityPolicy, inlineScriptHashes } from '../scripts/csp.mjs';

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');

test('deploy configs send exactly the policy of scripts/csp.mjs', () => {
    const policy = contentSecurityPolicy();
    assert.ok(read('deploy/apache.htaccess').includes(`Header always set Content-Security-Policy "${policy}"\n`), 'deploy/apache.htaccess is out of date');
    assert.ok(read('deploy/nginx-isolation.conf').includes(`add_header Content-Security-Policy "${policy}" always;\n`), 'deploy/nginx-isolation.conf is out of date');
});

test('the policy allows the inline boot script by hash, and no other inline or eval script', () => {
    const scripts = contentSecurityPolicy().split('; ').find((d) => d.startsWith('script-src '));
    assert.equal(inlineScriptHashes().length, 1);
    assert.ok(scripts?.includes(inlineScriptHashes()[0]));
    assert.ok(scripts.includes("'wasm-unsafe-eval'"));
    assert.ok(!scripts.includes("'unsafe-inline'"));
    assert.ok(!scripts.includes("'unsafe-eval'"));
});

test('the documented WebSocket bridges are reachable', () => {
    const connect = contentSecurityPolicy().split('; ').find((d) => d.startsWith('connect-src '))?.split(' ') ?? [];
    for (const source of ['wss:', 'ws://127.0.0.1:*', 'ws://localhost:*']) assert.ok(connect.includes(source), source);
});
