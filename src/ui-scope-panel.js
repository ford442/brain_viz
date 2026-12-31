// @ts-check
// ui-scope-panel.js
// [Telemetry] Scope tab: each region's statistics as a trace or a spectrum, how
// the regions correlate, and a CSV of it all (docs/field-telemetry.md). Reads
// subscribeFieldStats() only, and only while the tab is open.
import { ScopeHistory, correlationMatrix, scopeCsv, scopeRows, traceSpectrum } from './telemetry/scope-data.js';
import { setDisabled, setText } from './ui/dom-write.js';

/** @typedef {import('./telemetry/scope-data.js').ScopeRow} ScopeRow */

const SAMPLE_HZ = 30;
const DRAW_HZ = 15;
/** Rows drawn for an atlas with more labels than this. */
const MAX_ROWS = 12;
/** Height of a row; .scope-row has the same. */
const ROW_PX = 28;
/** Room for the matrix's labels. */
const MATRIX_LEFT = 72;
const MATRIX_TOP = 18;
/** How long a choice of most active labels stands, so rows can be read. */
const ROWS_HOLD_MS = 2000;

// The categorical pair and diverging poles, stepped for the dark plot surface.
const HUMAN = '#338ced';
const AI = '#e76624';
const NEGATIVE = [235, 98, 99];
const POSITIVE = [51, 140, 237];
const NEUTRAL = [56, 60, 66];
const GRID = 'rgba(120, 160, 190, 0.18)';

/**
 * Size a canvas's pixels to its box.
 * @param {HTMLCanvasElement} canvas
 * @param {number} height CSS pixels.
 */
function prepare(canvas, height) {
    const ratio = Math.min(2, window.devicePixelRatio || 1);
    if (canvas.style.height !== `${height}px`) canvas.style.height = `${height}px`;
    const width = canvas.clientWidth;
    const [w, h] = [Math.round(width * ratio), Math.round(height * ratio)];
    if (canvas.width !== w) canvas.width = w;
    if (canvas.height !== h) canvas.height = h;
    const ctx = canvas.getContext('2d');
    if (!ctx || !width) return null;
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
    ctx.clearRect(0, 0, width, height);
    return { ctx, width };
}

/** @param {number} r −1 to 1 */
function correlationColor(r) {
    const pole = r < 0 ? NEGATIVE : POSITIVE;
    return `rgb(${NEUTRAL.map((c, i) => Math.round(c + (pole[i] - c) * Math.abs(r))).join(',')})`;
}

/** @param {number} v */
const format = (v) => (v !== 0 && Math.abs(v) < 0.001 ? v.toExponential(1) : v.toFixed(3));

/**
 * @param {Pick<import('./app-context.js').AppContext, 'renderer'|'frameTasks'>} app
 * @returns {import('./app-context.js').Disposable}
 */
export function setupScopePanel({ renderer, frameTasks }) {
    const listeners = new AbortController();
    const { signal } = listeners;
    /** @template {HTMLElement} T @param {string} id @returns {T} */
    const byId = (id) => /** @type {T} */ (document.getElementById(id));
    const pane = byId('tab-scope');
    const view = /** @type {HTMLSelectElement} */ (byId('scope-view'));
    const stat = /** @type {HTMLSelectElement} */ (byId('scope-stat'));
    const grouping = /** @type {HTMLSelectElement} */ (byId('scope-grouping'));
    const rowList = byId('scope-rows');
    const canvas = /** @type {HTMLCanvasElement} */ (byId('scope-canvas'));
    const matrix = /** @type {HTMLCanvasElement} */ (byId('scope-matrix'));
    const axis = byId('scope-axis');
    const readout = byId('scope-readout');
    const matrixReadout = byId('scope-matrix-readout');
    const exportButton = /** @type {HTMLButtonElement} */ (byId('btn-scope-csv'));

    const history = new ScopeHistory();
    /** @type {(() => void)|null} */
    let unsubscribe = null;
    /** @type {ScopeRow[]} */
    let rows = [];
    let rowsKey = '';
    let rowsPickedAt = -Infinity;
    /** @type {HTMLElement[]} */
    let valueCells = [];
    /** Where the pointer is over each plot, in CSS pixels. @type {{ x: number, y: number }|null} */
    let tracePointer = null;
    /** @type {{ x: number, y: number }|null} */
    let matrixPointer = null;
    /** @type {ScopeRow|null} */
    let highlighted = null;

    /** @param {ScopeRow|null} row */
    const highlight = (row) => {
        if (row === highlighted) return;
        highlighted = row;
        renderer.setRegionHighlight(row?.target ?? null);
    };

    /** @param {number} now */
    const updateRows = (now) => {
        if (now - rowsPickedAt < ROWS_HOLD_MS) return;
        rowsPickedAt = now;
        const next = scopeRows(history.samples, /** @type {import('./telemetry/scope-data.js').ScopeGrouping} */ (grouping.value), MAX_ROWS);
        const key = JSON.stringify(next.map((row) => [row.name, row.target]));
        if (key === rowsKey) return;
        rowsKey = key;
        rows = next;
        highlight(null);
        valueCells = [];
        rowList.replaceChildren(...rows.map((row) => {
            const button = document.createElement('button');
            button.type = 'button';
            button.className = 'scope-row';
            const name = document.createElement('span');
            name.className = 'scope-row-name';
            name.textContent = row.name;
            const value = document.createElement('span');
            value.className = 'scope-row-value';
            valueCells.push(value);
            button.append(name, value);
            button.addEventListener('pointerenter', () => highlight(row));
            button.addEventListener('pointerleave', () => highlight(null));
            button.addEventListener('focus', () => highlight(row));
            button.addEventListener('blur', () => highlight(null));
            return button;
        }));
    };

    /**
     * One line per row and field, all rows on one scale from zero.
     * @param {{ human: ArrayLike<number>, ai: ArrayLike<number> }[]} lines
     * @param {(index: number) => number} position Of a value along the row, 0 to 1.
     */
    const drawRows = (lines, position) => {
        const height = Math.max(1, rows.length) * ROW_PX;
        const target = prepare(canvas, height);
        let top = 0;
        for (const line of lines) for (const values of [line.human, line.ai]) for (let i = 0; i < values.length; i++) top = Math.max(top, values[i]);
        if (!target) return top;
        // Without a partner its flat zero would only sit on the baseline.
        const hasAi = lines.some((line) => Array.prototype.some.call(line.ai, (v) => v > 0));
        const { ctx, width } = target;
        ctx.lineWidth = 1;
        ctx.strokeStyle = GRID;
        ctx.beginPath();
        for (let row = 1; row <= rows.length; row++) {
            ctx.moveTo(0, row * ROW_PX - 0.5);
            ctx.lineTo(width, row * ROW_PX - 0.5);
        }
        ctx.stroke();
        ctx.lineWidth = 1.5;
        ctx.lineJoin = 'round';
        lines.forEach((line, row) => {
            for (const [values, color] of /** @type {[ArrayLike<number>, string][]} */ ([[line.ai, AI], [line.human, HUMAN]])) {
                if (color === AI && !hasAi) continue;
                ctx.strokeStyle = color;
                ctx.beginPath();
                for (let i = 0; i < values.length; i++) {
                    const y = (row + 1) * ROW_PX - 2 - (values[i] / (top || 1)) * (ROW_PX - 5);
                    ctx.lineTo(position(i) * width, y);
                }
                ctx.stroke();
            }
        });
        if (tracePointer) {
            ctx.lineWidth = 1;
            ctx.strokeStyle = 'rgba(220, 240, 255, 0.5)';
            ctx.beginPath();
            ctx.moveTo(tracePointer.x, 0);
            ctx.lineTo(tracePointer.x, height);
            ctx.stroke();
        }
        return top;
    };

    /** The value index under the pointer. @param {number} count @param {(index: number) => number} position */
    const pointedIndex = (count, position) => {
        const at = (tracePointer?.x ?? 0) / Math.max(1, canvas.clientWidth);
        let best = 0;
        for (let i = 1; i < count; i++) if (Math.abs(position(i) - at) < Math.abs(position(best) - at)) best = i;
        return best;
    };

    /** @param {number[]} times @param {{ human: number[], ai: number[] }[]} traces */
    const drawTraces = (times, traces) => {
        const end = times[times.length - 1];
        const position = (/** @type {number} */ i) => 1 - (end - times[i]) / history.seconds;
        const top = drawRows(traces, position);
        setText(axis, `last ${history.seconds} s of simulated time · full scale ${format(top)}`);
        const row = rowAt(tracePointer);
        if (row === null) return;
        const i = pointedIndex(times.length, position);
        setText(readout, `${rows[row].name} at ${times[i].toFixed(2)} s: human ${format(traces[row].human[i])}, AI ${format(traces[row].ai[i])}`);
    };

    /** @param {number[]} times @param {{ human: number[], ai: number[] }[]} traces */
    const drawSpectra = (times, traces) => {
        const spectra = traces.map(({ human, ai }) => ({ human: traceSpectrum(times, human), ai: traceSpectrum(times, ai) }));
        const first = spectra[0]?.human;
        if (!first) {
            prepare(canvas, Math.max(1, rows.length) * ROW_PX);
            setText(axis, 'Collecting samples for a spectrum…');
            return;
        }
        const position = (/** @type {number} */ i) => i / (first.amplitude.length - 1);
        const lines = spectra.map(({ human, ai }) => ({ human: human?.amplitude ?? [], ai: ai?.amplitude ?? [] }));
        const top = drawRows(lines, position);
        setText(axis, `0 to ${((first.amplitude.length - 1) * first.hz).toFixed(1)} Hz of simulated time · full scale ${format(top)}`);
        const row = rowAt(tracePointer);
        if (row === null) return;
        const i = pointedIndex(first.amplitude.length, position);
        setText(readout, `${rows[row].name} at ${(i * first.hz).toFixed(2)} Hz: human ${format(lines[row].human[i])}, AI ${format(lines[row].ai[i])}`);
    };

    /** @param {{ x: number, y: number }|null} pointer @returns {number|null} */
    const rowAt = (pointer) => {
        const row = pointer ? Math.floor(pointer.y / ROW_PX) : -1;
        return row >= 0 && row < rows.length ? row : null;
    };

    /** @param {number[][]} traces */
    const drawMatrix = (traces) => {
        const n = rows.length;
        const cell = Math.min(ROW_PX, Math.floor(240 / Math.max(1, n)));
        const target = prepare(matrix, n * cell + MATRIX_TOP);
        if (!target || !n) return;
        const { ctx, width } = target;
        const r = correlationMatrix(traces);
        const cw = (width - MATRIX_LEFT) / n;
        ctx.font = getComputedStyle(rowList).font;
        ctx.fillStyle = '#99aabb';
        ctx.textBaseline = 'middle';
        rows.forEach(({ name }, i) => {
            ctx.textAlign = 'left';
            ctx.fillText(name, 4, MATRIX_TOP + (i + 0.5) * cell, MATRIX_LEFT - 10);
            ctx.textAlign = 'center';
            ctx.fillText(name.slice(0, Math.max(1, Math.floor(cw / 7))), MATRIX_LEFT + (i + 0.5) * cw, MATRIX_TOP / 2);
        });
        for (let y = 0; y < n; y++) {
            for (let x = 0; x < n; x++) {
                ctx.fillStyle = correlationColor(r[y][x]);
                ctx.fillRect(MATRIX_LEFT + x * cw + 1, MATRIX_TOP + y * cell + 1, cw - 2, cell - 2);
            }
        }
        if (!matrixPointer) return;
        const [x, y] = [Math.floor((matrixPointer.x - MATRIX_LEFT) / cw), Math.floor((matrixPointer.y - MATRIX_TOP) / cell)];
        if (x < 0 || y < 0 || x >= n || y >= n) return;
        highlight(rows[y]);
        setText(matrixReadout, `${rows[y].name} × ${rows[x].name}: r = ${r[y][x].toFixed(2)}`);
    };

    /** @param {number} now */
    const draw = (now) => {
        const open = pane.classList.contains('active') && pane.offsetParent !== null;
        if (!open) {
            unsubscribe?.();
            unsubscribe = null;
            highlight(null);
            return;
        }
        unsubscribe ??= renderer.subscribeFieldStats((sample) => history.push(sample), { hz: SAMPLE_HZ });
        const { samples } = history;
        setDisabled(exportButton, samples.length === 0);
        if (!samples.length) return;
        updateRows(now);
        const key = /** @type {import('./telemetry/scope-data.js').ScopeStat} */ (stat.value);
        const times = samples.map((sample) => sample.time);
        const traces = rows.map(({ read }) => {
            const stats = samples.map(read);
            return { human: stats.map((s) => s.human[key]), ai: stats.map((s) => s.ai[key]) };
        });
        traces.forEach(({ human }, row) => setText(valueCells[row], format(human[human.length - 1])));
        if (view.value === 'spectrum') drawSpectra(times, traces);
        else drawTraces(times, traces);
        drawMatrix(traces.map(({ human }) => human));
    };

    const repick = () => { rowsPickedAt = -Infinity; };
    grouping.addEventListener('change', repick, { signal });
    canvas.addEventListener('pointermove', (event) => {
        tracePointer = { x: event.offsetX, y: event.offsetY };
        const row = rowAt(tracePointer);
        highlight(row === null ? null : rows[row]);
    }, { signal });
    canvas.addEventListener('pointerleave', () => { tracePointer = null; highlight(null); }, { signal });
    matrix.addEventListener('pointermove', (event) => { matrixPointer = { x: event.offsetX, y: event.offsetY }; }, { signal });
    matrix.addEventListener('pointerleave', () => { matrixPointer = null; highlight(null); }, { signal });
    exportButton.addEventListener('click', () => {
        const csv = scopeCsv(history.samples, /** @type {import('./telemetry/scope-data.js').ScopeGrouping} */ (grouping.value));
        const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv' }));
        const link = document.createElement('a');
        link.href = url;
        link.download = 'field-statistics.csv';
        link.click();
        URL.revokeObjectURL(url);
    }, { signal });

    const task = frameTasks.add('scope', draw, { hz: DRAW_HZ });
    return {
        dispose() {
            task.dispose();
            listeners.abort();
            unsubscribe?.();
            highlight(null);
        },
    };
}
