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
- **Directory index:** both hosts serve `<folder>/` from a file named `1ink.1ink`, not from `index.html`.
  `deploy.py` writes `index.html` to both (UTF-8 with a BOM, which outranks the host's `charset=utf-16`
  header) and fails unless the directory URL loads the new entry chunk. Uploading `index.html` alone changes
  nothing a visitor sees.
- `deploy.py` refuses a dirty tree, a `dist/` not built from `HEAD`, or an `index.html` that is not UTF-8 /
  whose assets are not under `/brain-viz/`, then checks the live `version.json` SHA.
- **Caching and headers** are the host's: `deploy/apache.htaccess` or `deploy/nginx-cache.conf`, installed once by hand.
  Check with `npm run verify:cache -- https://test.1ink.us/brain-viz/` ([`performance.md`](performance.md) § Caching).

## Preventing the UTF-16 / `./brain-viz/` staging breakage
The bad `index.html` (BOM `ff fe`, `./brain-viz/assets/…`) is what a Windows PowerShell 5 rewrite produces
(`(Get-Content …) -replace … > file` or `Out-File` default to UTF-16LE), or a hand-edited/re-saved `dist/index.html`.
The cause was not provable from the repo. Prevention: never edit `dist/`; rebuild. `deploy.py` now refuses it.

## Releasing

1. On the release candidate: `npm test`, `npm run test:golden`, a staging deploy,
   `npm run smoke:prod -- https://test.1ink.us/brain-viz/` and the screenshot matrix (`npm run ui:audit`).
2. Archive what production serves (below) and rehearse the rollback on staging.
3. Tag `v<version>` on the commit that passed. Build from a clean checkout of the tag and deploy with
   `DEPLOY_TARGET=go`.
4. Verify the live site: `version.json` reports `git rev-parse v<version>`, the entry chunk matches the
   local `dist/index.html`, `smoke:prod` passes, and `npm run verify:cache` passes. Check real Chrome and
   Edge on GPU hardware, desktop and phone. Run the smoke test again the next day.

## Rolling back

To the December 2025 build (the one production served before 1.0.0), one command:

```bash
DEPLOY_TOKEN=… DEPLOY_TARGET=go python3 deploy.py --rollback deploy/rollback/brain-viz-prev-2025-12-24.zip
```

It uploads the archive and compares every file, and the directory URL, with what the server then serves.
The newer build's hashed assets stay on the server, unused. Use `DEPLOY_TARGET=test` to rehearse.

Between tagged releases, check out the previous tag and deploy it as usual (`npm ci && npm run build &&
npm run deploy`).

To save the live site before changing it (set `DEPLOY_TOKEN`: the file list needs it):

```bash
DEPLOY_TOKEN=… DEPLOY_TARGET=go python3 deploy.py --archive brain-viz-prev.zip
```

The server only lists files on `go`. On `test` it lists none, so the archive holds only what the page
names directly, without lazily loaded chunks.
