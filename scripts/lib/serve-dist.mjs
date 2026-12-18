// scripts/lib/serve-dist.mjs
// [Neuro-Weaver] Serve ./dist exactly as production does (vite preview: the
// /brain-viz/ base and the COOP/COEP headers from vite.config.js). Shared by
// scripts/smoke-prod.mjs and scripts/ui-audit.mjs.
import { join } from 'node:path';
import { ROOT } from './dev-server.mjs';

/** @returns {Promise<{ url: string, stop: () => Promise<void> }>} */
export async function serveDist() {
    const { preview } = await import('vite');
    const server = await preview({ root: ROOT, configFile: join(ROOT, 'vite.config.js'), preview: { port: 0, strictPort: false, host: '127.0.0.1', open: false } });
    const url = server.resolvedUrls?.local?.[0];
    if (!url) throw new Error('vite preview did not report a URL');
    return { url, stop: () => server.close() };
}
