// [Release] Build identity. The three constants are compile-time `define`s from
// vite.config.js (package.json version + the commit the bundle was built from);
// under plain Node (tests) or an unconfigured tool they fall back to 'dev'.
/* global __APP_VERSION__, __APP_SHA__, __APP_DIRTY__ */

/** @type {{ version: string, sha: string, shortSha: string, dirty: boolean, label: string }} */
export const BUILD_INFO = (() => {
    // The identifiers only exist after Vite's `define` pass, so tsc cannot
    // resolve them (no .d.ts in this project, see jsconfig.json).
    // @ts-ignore
    const version = typeof __APP_VERSION__ === 'string' ? __APP_VERSION__ : 'dev';
    // @ts-ignore
    const sha = typeof __APP_SHA__ === 'string' ? __APP_SHA__ : 'unknown';
    // @ts-ignore
    const dirty = typeof __APP_DIRTY__ === 'boolean' ? __APP_DIRTY__ : false;
    const shortSha = sha.slice(0, 7);
    return { version, sha, shortSha, dirty, label: `v${version} (${shortSha}${dirty ? '+dirty' : ''})` };
})();

/** Announce the build where a tester can read it: console, `window.__NW_BUILD__`, the title. */
export function announceBuild() {
    console.info(`[Neuro-Weaver] ${BUILD_INFO.label} sha=${BUILD_INFO.sha}`);
    if (typeof window !== 'undefined') /** @type {*} */ (window).__NW_BUILD__ = BUILD_INFO;
    if (typeof document !== 'undefined') {
        document.title = `Neuro-Weaver Brain Viz ${BUILD_INFO.label}`;
        document.documentElement.dataset.version = BUILD_INFO.version;
        document.documentElement.dataset.sha = BUILD_INFO.sha;
    }
}
