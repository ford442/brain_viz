// @ts-check
// [Neuro-Weaver] Features that are not needed for the first frame.
//
// Each entry is its own chunk, import()ed once the brain is on screen: the tabs'
// logic (BCI, Session, XR, Training, Live, Exchange, Persona), the Neuro-Script
// gallery, sonification and the reactivity router. The tabs' markup ships with
// the shell, so nothing jumps when the logic attaches a moment later.
//
// They are loaded straight away rather than on the first click, so that the app
// keeps working when the network goes away after load. A chunk that does not
// arrive costs that one feature: it is reported in a toast and tried again when
// its tab is opened. Tests wait for <html data-nw-features="ready"> (or await
// visualizerAPI.featuresReady).
import { showToast } from './ui/toast.js';

/**
 * @typedef {Object} FeatureContext Everything a feature may be wired to.
 * @property {any} renderer
 * @property {any} player
 * @property {any} audioReactor
 * @property {any} synaptixEngine
 * @property {any} tensorPlayer
 * @property {Record<string, HTMLElement>} slots Placeholders that keep the panels' order in #controls.
 */

/**
 * @typedef {Object} FeatureDef
 * @property {string} id Key in the loaded-features object.
 * @property {string} label What the user calls it (toast text).
 * @property {string} [tab] Tab whose button retries a failed load.
 * @property {string[]} [after] Features to load first; one that failed is passed as undefined.
 * @property {() => Promise<any>} load
 * @property {(mod: any, ctx: FeatureContext, features: Record<string, any>) => unknown} setup
 */

/** @type {readonly FeatureDef[]} */
export const FEATURES = Object.freeze([
    {
        id: 'sonification', label: 'Sonification',
        load: () => import('./main-sonification-integration.js'),
        setup: (m, c) => m.setupSonificationIntegration(c.renderer, c.player, c.audioReactor, c.slots.sonification),
    },
    {
        id: 'reactivity', label: 'The Reactivity Router',
        load: () => import('./main-reactivity-integration.js'),
        setup: (m, c) => m.setupReactivityIntegration(c.renderer, c.player, c.audioReactor, c.slots.reactivity),
    },
    {
        id: 'gallery', label: 'The Neuro-Script Gallery',
        load: () => import('./ui-nwroutine-gallery.js'),
        setup: (m, c) => m.setupNwroutineGallery(c.player, c.slots.gallery),
    },
    {
        id: 'bci', label: 'The BCI panel', tab: 'tab-bci',
        load: () => import('./ui-bci-panel.js'),
        setup: (m, c) => m.setupBciPanel(c.renderer, null, c.tensorPlayer, c.player),
    },
    {
        id: 'session', label: 'The Session panel', tab: 'tab-session', after: ['bci'],
        load: () => import('./ui-session-panel.js'),
        setup: (m, c, f) => m.setupSessionPanel(c.renderer, c.tensorPlayer, f.bci ?? null, c.player, c.synaptixEngine),
    },
    {
        id: 'xr', label: 'The XR panel', tab: 'tab-xr',
        load: () => import('./ui-xr-panel.js'),
        setup: (m, c) => m.setupXrPanel(c.renderer, c.player),
    },
    {
        id: 'exchange', label: 'The Exchange panel', tab: 'tab-exchange',
        load: () => import('./ui-exchange-panel.js'),
        setup: (m, c) => m.setupExchangePanel(c.player),
    },
    {
        id: 'personality', label: 'The Persona panel', tab: 'tab-personality',
        load: () => import('./ui-personality-panel.js'),
        setup: (m, c) => m.setupPersonality(c.renderer, c.synaptixEngine),
    },
    {
        id: 'training', label: 'Training Mode', tab: 'tab-training', after: ['bci'],
        load: () => import('./main-training-integration.js'),
        setup: (m, c, f) => m.setupTrainingIntegration(c.renderer, c.player, c.audioReactor, c.synaptixEngine, f.bci ?? null),
    },
    {
        id: 'liveInput', label: 'The Live Input panel', tab: 'tab-live', after: ['bci', 'training'],
        load: () => import('./main-live-input-integration.js'),
        setup: (m, c, f) => m.setupLiveInput(c.renderer, c.player, c.audioReactor, f.bci ?? null, f.training ?? null, c.synaptixEngine),
    },
]);

/**
 * Load every feature. Resolves when each has either been set up or failed.
 * @param {FeatureContext} ctx
 * @param {Record<string, any>} features Filled in as features arrive; the update loop reads it every frame.
 * @param {readonly FeatureDef[]} [defs]
 * @returns {Promise<{ failed: string[] }>}
 */
export async function loadFeatures(ctx, features, defs = FEATURES) {
    /** @type {Map<string, Promise<boolean>>} */
    const pending = new Map();

    /** @param {FeatureDef} def @returns {Promise<boolean>} */
    const attempt = async (def) => {
        let mod;
        try {
            // The download starts now; only the wiring waits for its dependencies.
            const loading = def.load();
            loading.catch(() => {});
            await Promise.all((def.after ?? []).map((id) => pending.get(id)));
            mod = await loading;
        } catch (error) {
            console.warn(`[Features] ${def.id}: chunk not loaded:`, error);
            showToast({
                kind: 'warn',
                reason: `feature-${def.id}`,
                title: `${def.label} is unavailable`,
                message: def.tab
                    ? 'Its code could not be downloaded. Check the connection, then open its tab again.'
                    : 'Its code could not be downloaded. Check the connection, then reload the page.',
            });
            if (def.tab) retryOnTabClick(def);
            return false;
        }
        try {
            features[def.id] = setupResult(def.setup(mod, ctx, features));
            return true;
        } catch (error) {
            // Half-wired: a retry would attach its listeners twice.
            console.error(`[Features] ${def.id}: setup failed:`, error);
            showToast({ kind: 'error', reason: `feature-${def.id}`, title: `${def.label} is unavailable`, message: 'It failed to start. Reloading the page usually fixes it.' });
            return false;
        }
    };

    /** @param {FeatureDef} def */
    const retryOnTabClick = (def) => {
        const button = document.querySelector(`.tab-btn[data-tab="${def.tab}"]`);
        button?.addEventListener('click', () => { pending.set(def.id, attempt(def)); }, { once: true });
    };

    for (const def of defs) pending.set(def.id, attempt(def));
    const failed = [];
    for (const def of defs) if (!(await pending.get(def.id))) failed.push(def.id);
    return { failed };
}

/** A feature whose setup returns nothing is still loaded. @param {unknown} value */
const setupResult = (value) => value ?? true;
