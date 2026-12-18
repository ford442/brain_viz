// @ts-check
// [Neuro-Weaver] Loading card: what the app is waiting for (GPU start-up, the
// ONNX model, the ONNX Runtime WASM) and how far along
// it is (lazy WebGPU shader compiles have their own pill, src/ui-gpu-diagnostics.js,
// in the same status stack). Non-blocking: pointer-events are off, the brain stays interactive.
//
// The card starts in `index.html` as `#loading-overlay.boot` (centred, so a
// first-time visitor never stares at a black page while WebGPU initialises) and
// moves to the bottom status stack once the renderer is drawing.
import { statusStack } from './toast.js';

/** @typedef {{ label: string, detail: string, fraction: number|null }} LoadingTask */

/** @type {Map<string, LoadingTask>} */
const tasks = new Map();
let hideTimer = 0;

function overlay() {
    let el = document.getElementById('loading-overlay');
    if (!el) {
        el = document.createElement('div');
        el.id = 'loading-overlay';
        el.setAttribute('role', 'status');
        el.setAttribute('aria-live', 'polite');
        statusStack().prepend(el);
    }
    return el;
}

function render() {
    if (typeof document === 'undefined') return;
    const el = overlay();
    window.clearTimeout(hideTimer);
    if (!tasks.size) {
        el.classList.remove('visible');
        // Leave the last rows up while the card fades out.
        hideTimer = window.setTimeout(() => { if (!tasks.size) el.replaceChildren(); }, 300);
        return;
    }
    const rows = [...tasks.entries()].map(([id, task]) => {
        const row = document.createElement('div');
        row.className = 'loading-row';
        row.dataset.task = id;
        const head = document.createElement('div');
        head.className = 'loading-head';
        const label = document.createElement('span');
        label.className = 'loading-label';
        label.textContent = task.label;
        const detail = document.createElement('span');
        detail.className = 'loading-detail';
        detail.textContent = task.detail || (task.fraction === null ? '' : `${Math.round(task.fraction * 100)}%`);
        head.append(label, detail);
        const bar = document.createElement('div');
        bar.className = 'loading-bar' + (task.fraction === null ? ' indeterminate' : '');
        const fill = document.createElement('span');
        if (task.fraction !== null) fill.style.width = `${Math.max(2, Math.min(100, task.fraction * 100))}%`;
        bar.appendChild(fill);
        row.append(head, bar);
        return row;
    });
    el.replaceChildren(...rows);
    el.classList.add('visible');
}

/**
 * Start (or relabel) a task. `fraction` null = indeterminate.
 * @param {string} id
 * @param {string} label
 * @param {{ detail?: string, fraction?: number|null }} [opts]
 */
export function beginLoading(id, label, { detail = '', fraction = null } = {}) {
    tasks.set(id, { label, detail, fraction });
    render();
}

/**
 * @param {string} id
 * @param {number|null} fraction
 * @param {string} [detail]
 */
export function updateLoading(id, fraction, detail) {
    const task = tasks.get(id);
    if (!task) return;
    task.fraction = fraction;
    if (detail !== undefined) task.detail = detail;
    render();
}

/** @param {string} id */
export function endLoading(id) {
    if (tasks.delete(id)) render();
}

/** The renderer is drawing: the card leaves the centre of the screen for the status stack. */
export function leaveBootPosition() {
    const el = overlay();
    el.classList.remove('boot');
    const stack = statusStack();
    if (el.parentElement !== stack) stack.prepend(el);
}

/** @param {number} bytes */
export function formatMB(bytes) {
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}
