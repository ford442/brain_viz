// @ts-check
// [Neuro-Weaver] The handles the app leaves on `window`: for host pages
// (triggerExternalData, setPartnerFrame, …) and for the browser checks
// (__routineDebug and friends). Nothing inside the app reads them back.

/**
 * @typedef {Window & typeof globalThis & {
 *   RoutinePlayerInstance?: unknown,
 *   routineEngine?: import('./routine-player.js').RoutinePlayer,
 *   playerState?: Record<string, number>,
 *   visualizerAPI?: ReturnType<import('./routine-player.js').RoutinePlayer['getAPI']> & { featuresReady?: Promise<{ failed: string[] }>, setNeuromodulatorParams?: Function },
 *   __routineDebug?: object,
 *   __synaptixDebug?: object,
 *   __liveInputDebug?: object,
 *   triggerExternalData?: (feedType?: string) => void,
 *   setPartnerFrame?: (data: Float32Array | ArrayLike<number> | null) => boolean,
 *   setLiveAIFrame?: (data: Float32Array | ArrayLike<number> | null) => boolean,
 *   setSynaptiXPrompt?: (prompt: unknown) => void,
 *   setSynaptiXLiveSource?: (engine: import('./synaptix-engine.js').SynaptiXEngine) => void,
 *   runSynaptiXShowcase?: (routinePath?: string) => Promise<boolean>,
 *   runSynaptiXHallucinationDemo?: () => Promise<unknown>,
 *   updateNeuromodulatorUI?: (profileKey: string) => void,
 *   latestWebcamEmotion?: Record<string, number>,
 * }} AppWindow
 */

// `globalThis` is `window` in the page; it also exists in the Node tests.
export const appWindow = /** @type {AppWindow} */ (/** @type {unknown} */ (globalThis));
