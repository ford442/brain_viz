// @ts-check
// [Neuro-Weaver] The one object the composition layer passes around. main.js
// builds it; each setup function says which parts it needs with
// `Pick<AppContext, …>`, so the typecheck sees the wiring.

/**
 * @typedef {Object} RendererInfo What createBrainRenderer() reports.
 * @property {'webgpu'|'webgl'} rendererType
 * @property {'webgpu'|'webgl'} requestedRenderer
 * @property {boolean} usingWebGPU
 * @property {boolean} usingWebGL
 * @property {string|null} fallbackReason
 */

/**
 * @typedef {Object} Disposable
 * @property {() => void} dispose Remove listeners, timers and nodes this added.
 */

/**
 * @typedef {Object} LoadedFeatures Filled in as src/main-features.js loads each
 *   chunk, so every entry is optional.
 * @property {import('./sonification-engine.js').SonificationEngine & Disposable} [sonification]
 * @property {import('./reactivity-router.js').ReactivityRouter & Disposable} [reactivity]
 * @property {import('./bci/bci-session.js').BCISession & Disposable} [bci]
 * @property {ReturnType<typeof import('./ui-session-panel.js').setupSessionPanel>} [session]
 * @property {ReturnType<typeof import('./ui-personality-panel.js').setupPersonality>} [personality]
 * @property {import('./training-engine.js').TrainingEngine} [training]
 * @property {import('./live-input-bus.js').LiveInputBus & Disposable} [liveInput]
 * @property {Disposable} [scope]
 * @property {ReturnType<typeof import('./ui-anatomy-panel.js').setupAnatomyPanel>} [anatomy]
 */

/**
 * @typedef {Object} AppContext
 * @property {import('./renderer-contract.js').AppRenderer} renderer
 * @property {RendererInfo} rendererInfo
 * @property {import('./routine-player.js').RoutinePlayer} player
 * @property {import('./audio-reactor.js').AudioReactor} audioReactor
 * @property {import('./synaptix-engine.js').SynaptiXEngine} synaptixEngine
 * @property {import('./tensor-player.js').TensorPlayer} tensorPlayer
 * @property {import('./inference-engine.js').InferenceEngine} inferenceEngine
 * @property {{ value: string }} aiPrompt The prompt AI dreaming runs on.
 * @property {ReturnType<typeof import('./ui-mode-selector.js').setupModeSelector>} modeSelector
 * @property {import('./keymap.js').Keymap} keymap
 * @property {import('./frame-tasks.js').FrameTasks} frameTasks
 * @property {import('./main-dom.js').UIInputs} inputs
 * @property {import('./main-dom.js').UILabels} labels
 * @property {HTMLElement} controls The control column.
 * @property {Record<string, HTMLElement>} slots Placeholders that keep the panels' order in #controls.
 * @property {ReturnType<typeof import('./ui-routine-transport.js').setupRoutineTransport>} transport
 * @property {ReturnType<typeof import('./ui-utils.js').initDirectorTools>} directorLabels
 * @property {LoadedFeatures} features
 */

export {};
