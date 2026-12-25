# Release & deploy

One path: `npm ci && npm run build && DEPLOY_TOKEN=… DEPLOY_TARGET=test npm run deploy`.

- **Node** is pinned in `.nvmrc` (24) and `package.json` `engines`; CI reads `.nvmrc`. Node < 21 has no global
  `navigator`, which is what broke `npm test` in CI while it passed locally.
- **Version** = `package.json` `version` + the commit SHA (`src/build-info.js`, Vite `define`s). Read it from the
  console (`[Neuro-Weaver] v… (sha)`), `window.__NW_BUILD__`, the page title, or `<site>/brain-viz/version.json`
  (`{ version, sha, dirty, wasm, builtAt }`, written by the build).
- **WASM policy:** `npm run build` ships *without* the C++ engine (`dist/wasm/` is removed even if `public/wasm/`
  has a local build), so the artifact is identical on every machine. `npm run build:full` (needs emsdk) sets
  `NW_WASM=1` and keeps it. `version.json.wasm` says which one you have.
- **Preview** serves at `http://localhost:4173/brain-viz/`, the same paths as production.
- `deploy.py` refuses a dirty tree, a `dist/` not built from `HEAD`, or an `index.html` that is not UTF-8 /
  whose assets are not under `/brain-viz/`, then checks the live `version.json` SHA.
- **Caching and headers** are the host's: `deploy/apache.htaccess` or `deploy/nginx-cache.conf`, installed once by hand.
  Check with `npm run verify:cache -- https://test.1ink.us/brain-viz/` ([`performance.md`](performance.md) § Caching).

## Preventing the UTF-16 / `./brain-viz/` staging breakage
The bad `index.html` (BOM `ff fe`, `./brain-viz/assets/…`) is what a Windows PowerShell 5 rewrite produces
(`(Get-Content …) -replace … > file` or `Out-File` default to UTF-16LE), or a hand-edited/re-saved `dist/index.html`.
The cause was not provable from the repo. Prevention: never edit `dist/`; rebuild. `deploy.py` now refuses it.
