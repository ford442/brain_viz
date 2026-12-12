// @ts-check
// [Neuro-Weaver] URLs of files shipped in public/ (routines, models). The app is
// deployed under a sub-path (vite `base` = /brain-viz/), so a root-absolute
// '/routines/x.json' resolves to the host root and 404s in production while
// working on the dev server. Always build such URLs here.

/**
 * @param {string} path Path inside public/, with or without a leading slash.
 * @returns {string} e.g. '/brain-viz/routines/deep_thought.json' in a production build, '/routines/…' under `vite dev` and in Node.
 */
export function assetUrl(path) {
    let base = '/';
    try {
        // Written literally so Vite replaces it at build time (a cast or a destructured
        // `import.meta` is not rewritten and reads undefined in production); undefined in plain Node.
        // @ts-expect-error import.meta.env is Vite's (no vite/client types here).
        base = import.meta.env?.BASE_URL ?? '/';
    } catch {
        base = '/';
    }
    return `${base.endsWith('/') ? base : `${base}/`}${path.replace(/^\/+/, '')}`;
}
