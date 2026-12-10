// @ts-check
// src/brain-renderer/shader-diagnostics.js
// [Diagnostics] Shader-module and pipeline creation with errors that name
// their source.
//
// naga validates every WGSL string in CI (tests/test_wgsl_naga.js), but the
// browser's compiler (Tint on Dawn, naga on wgpu) and the driver behind it can
// still reject a shader naga accepts — a GPU-specific limit, a uniformity
// analysis difference. Those errors used to reach the console only through
// `uncapturederror`, with no shader name and no line number. Here:
//
//   - every module is created with a label naming its src/shaders/*.js export
//     (e.g. 'post-fx.js:postFragmentShader');
//   - when checking is on (Vite dev builds, or `?gpuDebug` in the URL),
//     `getCompilationInfo()` is awaited and each message is reported as
//     `[shader <label>] line:col message`, with the offending WGSL line;
//   - every pipeline is created asynchronously inside a 'validation' error
//     scope, so a bad descriptor rejects with `[pipeline <label>] …` instead of
//     surfacing later as an anonymous uncaptured error.

/**
 * @typedef {Object} CompilationMessageLike
 * @property {'error'|'warning'|'info'|string} type
 * @property {number} lineNum - 1-based; 0 when the message has no position.
 * @property {number} linePos - 1-based column.
 * @property {string} message
 */

/**
 * @typedef {Object} ShaderDiagnostic
 * @property {string} label
 * @property {string} type - 'error' | 'warning' | 'info'
 * @property {number} line
 * @property {number} column
 * @property {string} text - `[shader <label>] line:col message`, plus the WGSL line.
 */

/**
 * Format compilation messages against the source they refer to. Pure.
 * @param {string} label
 * @param {string} code
 * @param {readonly CompilationMessageLike[]} messages
 * @returns {ShaderDiagnostic[]}
 */
export function formatCompilationMessages(label, code, messages) {
    const lines = code.split('\n');
    return messages.map((m) => {
        const line = m.lineNum || 0;
        const column = m.linePos || 0;
        const where = line ? `${line}:${column}` : '-:-';
        const source = line ? (lines[line - 1] ?? '').trim() : '';
        const prefix = m.type === 'error' ? '' : `${m.type}: `;
        return {
            label,
            type: m.type,
            line,
            column,
            text: `[shader ${label}] ${where} ${prefix}${m.message}${source ? `\n    > ${source}` : ''}`,
        };
    });
}

/** A shader whose compilation reported errors. */
export class ShaderCompilationError extends Error {
    /**
     * @param {string} label
     * @param {ShaderDiagnostic[]} diagnostics
     */
    constructor(label, diagnostics) {
        super(diagnostics.filter((d) => d.type === 'error').map((d) => d.text).join('\n') || `[shader ${label}] compilation failed`);
        this.name = 'ShaderCompilationError';
        this.label = label;
        this.diagnostics = diagnostics;
    }
}

/**
 * Whether compilation info should be awaited: Vite dev builds, or any build
 * opened with `?gpuDebug` (so a user can produce a useful bug report from
 * production). Never true in Node.
 */
export function shaderChecksEnabled() {
    let dev = false;
    try {
        // Written literally so Vite can replace it; undefined in plain Node.
        // @ts-expect-error import.meta.env is Vite's (no vite/client types here).
        dev = Boolean(import.meta.env?.DEV);
    } catch {
        dev = false;
    }
    if (dev) return true;
    try {
        return typeof location !== 'undefined' && new URLSearchParams(location.search).has('gpuDebug');
    } catch {
        return false;
    }
}

/**
 * @typedef {Object} ShaderCheckOptions
 * @property {boolean} [check] - Await getCompilationInfo() (default: shaderChecksEnabled()).
 * @property {(diagnostics: ShaderDiagnostic[]) => void} [onDiagnostics] - Receives every message (errors, warnings, info).
 */

/**
 * createShaderModule() with a label, and — when checking — its compilation
 * messages logged against the source and thrown if any is an error.
 *
 * @param {GPUDevice} device
 * @param {string} label - '<file>.js:<export>', e.g. 'post-fx.js:postFragmentShader'.
 * @param {string} code
 * @param {ShaderCheckOptions} [opts]
 * @returns {Promise<GPUShaderModule>}
 */
export async function createCheckedShaderModule(device, label, code, opts = {}) {
    const module = device.createShaderModule({ label, code });
    const check = opts.check ?? shaderChecksEnabled();
    if (!check || typeof module.getCompilationInfo !== 'function') return module;
    const info = await module.getCompilationInfo();
    if (!info.messages.length) return module;
    const diagnostics = formatCompilationMessages(label, code, info.messages);
    for (const d of diagnostics) {
        if (d.type === 'error') console.error(d.text);
        else if (d.type === 'warning') console.warn(d.text);
        else console.info(d.text);
    }
    opts.onDiagnostics?.(diagnostics);
    if (diagnostics.some((d) => d.type === 'error')) throw new ShaderCompilationError(label, diagnostics);
    return module;
}

/**
 * Create a pipeline off the main thread, inside a 'validation' error scope.
 *
 * `build` runs inside the scope, so errors from the pipeline layouts it
 * creates are attributed to this pipeline too. Scopes are per-device stacks
 * that capture errors from the calls made between push and pop — both happen
 * synchronously here, so concurrent pipeline builds never see each other's
 * errors.
 *
 * @template {'render'|'compute'} K
 * @param {GPUDevice} device
 * @param {K} kind
 * @param {string} label
 * @param {() => (K extends 'render' ? GPURenderPipelineDescriptor : GPUComputePipelineDescriptor)} build
 * @returns {Promise<K extends 'render' ? GPURenderPipeline : GPUComputePipeline>}
 */
export async function createCheckedPipeline(device, kind, label, build) {
    /** @type {Promise<any>} */
    let pending;
    /** @type {Promise<GPUError|null>} */
    let scope;
    device.pushErrorScope('validation');
    try {
        const descriptor = /** @type {any} */ ({ label, ...build() });
        pending = kind === 'compute'
            ? device.createComputePipelineAsync(descriptor)
            : device.createRenderPipelineAsync(descriptor);
    } catch (err) {
        pending = Promise.reject(err);
    } finally {
        // Popped synchronously: the scope holds exactly this pipeline's calls.
        scope = device.popErrorScope();
    }
    const [outcome, scopeError] = await Promise.all([
        pending.then((pipeline) => ({ pipeline, error: null }), (error) => ({ pipeline: null, error })),
        scope.catch(() => null),
    ]);
    const error = scopeError ?? outcome.error;
    if (error) {
        const reason = /** @type {any} */ (error).reason ? ` (${/** @type {any} */ (error).reason})` : '';
        throw new Error(`[pipeline ${label}]${reason} ${/** @type {any} */ (error).message ?? String(error)}`);
    }
    return outcome.pipeline;
}
