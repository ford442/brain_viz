// [Neuro-Weaver] The Content-Security-Policy, in one place. `vite preview` sends
// it (vite.config.js), deploy/apache.htaccess and deploy/nginx-isolation.conf
// repeat it (tests/test_csp.js holds them to this file), and `npm run
// smoke:prod` fails on any violation. docs/smoke-prod.md § Content-Security-Policy.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';

/** `'sha256-…'` sources for the classic inline scripts of index.html (the boot failure card). */
export function inlineScriptHashes(html = readFileSync(new URL('../index.html', import.meta.url), 'utf8')) {
    return [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)]
        .map(([, body]) => `'sha256-${createHash('sha256').update(body).digest('base64')}'`);
}

export function contentSecurityPolicy() {
    return Object.entries({
        'default-src': ["'self'"],
        // wasm-unsafe-eval: ONNX Runtime and the C++ field engine. No 'unsafe-eval'.
        'script-src': ["'self'", "'wasm-unsafe-eval'", ...inlineScriptHashes()],
        // The engine worker, and the threads ONNX Runtime and the pthreads build start.
        'worker-src': ["'self'", 'blob:'],
        'style-src': ["'self'", 'https://fonts.googleapis.com'],
        // style="" in the control templates; <style> elements stay blocked.
        'style-src-attr': ["'unsafe-inline'"],
        'font-src': ["'self'", 'https://fonts.gstatic.com'],
        'img-src': ["'self'", 'data:', 'blob:'],
        'media-src': ["'self'", 'blob:'],
        // The WebSocket bridges (BCI, ?external=, ?room=, partner stream) are
        // chosen by the user: any wss: host, plain ws: only on this machine.
        // https: is for routine `sound` events, which may name any URL.
        'connect-src': ["'self'", 'https:', 'wss:', 'ws://127.0.0.1:*', 'ws://localhost:*'],
        'object-src': ["'none'"],
        'base-uri': ["'self'"],
        'form-action': ["'self'"],
    }).map(([directive, sources]) => `${directive} ${sources.join(' ')}`).join('; ');
}
