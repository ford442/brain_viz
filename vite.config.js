import { defineConfig } from 'vite';
import { execFileSync } from 'node:child_process';
import { readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { contentSecurityPolicy } from './scripts/csp.mjs';

// [Release] One version string, generated from package.json + the commit.
// `__APP_VERSION__` / `__APP_SHA__` / `__APP_DIRTY__` are compile-time
// constants (see src/build-info.js); dist/version.json is written at build
// time so deploy.py can prove a dist/ was built from a clean HEAD.
const ROOT = fileURLToPath(new URL('.', import.meta.url));
const git = (...args) => {
  try {
    return execFileSync('git', args, { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  } catch {
    return '';
  }
};
const pkg = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8'));
const SHA = git('rev-parse', 'HEAD') || process.env.GITHUB_SHA || 'unknown';
// Vite writes vite.config.js.timestamp-*.mjs next to this file while loading it;
// that transient file must not make every build look dirty.
const DIRTY = git('status', '--porcelain', '--untracked-files=normal', '--', '.', ':!vite.config.js.timestamp-*') !== '';

// WASM release policy: `npm run build` ships WITHOUT the C++ engine so the
// artifact is identical on every machine (public/wasm/ is untracked and would
// otherwise leak whatever a developer happened to compile). `npm run
// build:full` sets NW_WASM=1 to opt in. See docs/wasm-engine.md.
const INCLUDE_WASM = process.env.NW_WASM === '1';

/** @returns {import('vite').Plugin} */
function releasePlugin() {
  let outDir = 'dist';
  // closeBundle also runs after a failed build; only finalize once writeBundle
  // proved this build wrote its files, or a failure would stamp the previous
  // build's dist/ with the new SHA.
  let written = false;
  return {
    name: 'neuro-weaver-release',
    apply: 'build',
    configResolved(cfg) {
      outDir = cfg.build.outDir;
    },
    writeBundle() {
      written = true;
    },
    closeBundle() {
      if (!written) return;
      const dir = new URL(`./${outDir}/`, import.meta.url);
      const wasmDir = new URL('wasm/', dir);
      if (!INCLUDE_WASM && existsSync(wasmDir)) rmSync(wasmDir, { recursive: true, force: true });
      writeFileSync(
        new URL('version.json', dir),
        JSON.stringify({
          version: pkg.version,
          sha: SHA,
          dirty: DIRTY,
          wasm: INCLUDE_WASM,
          builtAt: new Date().toISOString(),
        }, null, 2) + '\n',
      );
    },
  };
}

const crossOriginIsolationHeaders = {
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Embedder-Policy': 'require-corp',
};

export default defineConfig(({ command, isPreview }) => ({
  // Deployed under test.1ink.us/brain-viz/ (see deploy.py). Without this,
  // Vite emits all asset URLs (including the ONNX Runtime .mjs/.wasm
  // files behind src/onnx-runtime.js) at host-root '/assets/'
  // instead of '/brain-viz/assets/', 404ing them in production and
  // forcing InferenceEngine to fall back to synthetic activations. Only
  // applied to `build` — the dev server (and
  // verification/verify_suite.py) still expect localhost:5173 root.
  // `vite preview` reports command === 'serve', so test isPreview too: preview
  // must mirror the production paths (http://localhost:4173/brain-viz/).
  base: command === 'build' || isPreview ? '/brain-viz/' : '/',
  plugins: [releasePlugin()],
  define: {
    __APP_VERSION__: JSON.stringify(pkg.version),
    __APP_SHA__: JSON.stringify(SHA),
    __APP_DIRTY__: JSON.stringify(DIRTY),
  },
  // Cross-origin isolation (crossOriginIsolated === true) is required for
  // SharedArrayBuffer, multi-threaded ONNX Runtime and WASM pthreads. It must be
  // served by *every* host that serves the app, not just the dev server — see
  // deploy.py for the production-server requirement.
  server: { headers: crossOriginIsolationHeaders },
  // The preview server mirrors production, CSP included. The dev server does not:
  // Vite's HMR injects <style> elements the policy blocks.
  preview: { headers: { ...crossOriginIsolationHeaders, 'Content-Security-Policy': contentSecurityPolicy() } },
  optimizeDeps: {
    exclude: ['onnxruntime-web']
  },
  // [Phase 1 WASM] Ensure the Emscripten-generated WASM glue JS in public/wasm/
  // is served as-is and not processed by Vite's optimizer.
  assetsInclude: ['**/*.wasm'],
  // [Phase D] The WASM engine runs in a module worker
  // (src/wasm-engine-worker.js) that import()s the Emscripten glue at runtime.
  // Vite's default worker format is 'iife', a classic script, which cannot
  // rely on dynamic import(); build workers as ES modules instead.
  worker: {
    format: 'es'
  },
  build: {
    // Do not inline WASM binaries — they are loaded at runtime by the Emscripten glue.
    assetsInlineLimit: 0
  }
}));
