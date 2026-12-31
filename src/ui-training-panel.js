// @ts-check
// ui-training-panel.js — wires the Training tab (course picker, progress ring,
// live metric gauge, session history) to a TrainingEngine instance.
import { getHistory, clearHistory } from './training-engine.js';
import { renderRichText } from './ui/rich-text.js';

/** @param {number} s */
function formatSeconds(s) {
    return `${s.toFixed(1)}s`;
}

/** @param {number} count */
function stars(count) {
    const full = Math.max(0, Math.min(3, Math.round(count) || 0));
    return '★'.repeat(full) + '☆'.repeat(3 - full);
}

/**
 * The stored sessions, newest first. History lives in localStorage, so it is
 * as untrusted as a file: names are formatted by rich-text.js, never parsed
 * as HTML.
 * @param {HTMLElement} listEl
 */
export function renderHistoryList(listEl) {
    const history = getHistory();
    if (history.length === 0) {
        const empty = document.createElement('div');
        empty.style.color = '#556677';
        empty.textContent = 'No sessions yet.';
        listEl.replaceChildren(empty);
        return;
    }
    listEl.replaceChildren(...history.map((entry) => {
        const status = entry?.success ? stars(entry.stars) : 'incomplete';
        const date = new Date(entry?.date);
        const dateStr = isNaN(date.getTime()) ? '' : date.toLocaleTimeString();
        const name = document.createElement('b');
        renderRichText(name, entry?.name, { links: false });
        const row = document.createElement('div');
        row.append(`${dateStr} — `, name, `: ${status}`);
        return row;
    }));
}

/**
 * @param {import('./training-engine.js').TrainingEngine} trainingEngine
 * @returns {{ dispose: () => void } | undefined}
 */
export function setupTrainingPanel(trainingEngine) {
    /** @param {string} id */
    const byId = (id) => document.getElementById(id);
    const courseSelect = /** @type {HTMLSelectElement|null} */ (byId('training-course-select'));
    const courseDesc = byId('training-course-desc');
    const btnStart = byId('btn-training-start');
    const btnStop = byId('btn-training-stop');
    const ring = byId('training-ring');
    const ringLabel = byId('training-ring-label');
    const objectiveLabel = byId('training-objective-label');
    const metricBar = byId('training-metric-bar');
    const metricVal = byId('training-metric-val');
    const streakVal = byId('val-training-streak');
    const bestVal = byId('val-training-best');
    const historyList = byId('training-history-list');
    const btnClearHistory = byId('btn-training-clear-history');

    if (!courseSelect) return; // Training tab not present in this DOM

    const listeners = new AbortController();
    const { signal } = listeners;
    const refreshHistory = () => { if (historyList) renderHistoryList(historyList); };

    const syncDescription = () => {
        const course = trainingEngine.getCourse(courseSelect.value);
        if (courseDesc) courseDesc.textContent = course ? course.description : '';
    };

    const resetRing = () => {
        if (ring) ring.style.background = 'conic-gradient(#334455 0deg, #334455 360deg)';
        if (ringLabel) ringLabel.textContent = '--';
        if (objectiveLabel) objectiveLabel.textContent = 'No active course';
        if (metricBar) metricBar.style.width = '0%';
        if (metricVal) metricVal.textContent = 'value: -- · band: --';
        if (streakVal) streakVal.textContent = '0.0s';
        if (bestVal) bestVal.textContent = '0.0s';
    };

    courseSelect.addEventListener('change', syncDescription, { signal });
    syncDescription();
    refreshHistory();

    btnStart?.addEventListener('click', () => trainingEngine.startCourse(courseSelect.value), { signal });
    btnStop?.addEventListener('click', () => trainingEngine.stopCourse('manual'), { signal });
    btnClearHistory?.addEventListener('click', () => {
        clearHistory();
        refreshHistory();
    }, { signal });

    trainingEngine.onEvent = (/** @type {Record<string, any>} */ evt) => {
        if (evt.type === 'start') {
            if (courseSelect.value !== evt.course.id) {
                courseSelect.value = evt.course.id;
                syncDescription();
            }
            if (objectiveLabel) objectiveLabel.textContent = `${evt.course.name}: ${evt.course.objectives[0].label}`;
            return;
        }

        if (evt.type === 'progress') {
            const pct = Math.min(1, evt.holdTime / evt.objective.duration);
            const color = evt.inZone ? '#00e5e5' : '#ffaa00';
            if (ring) ring.style.background = `conic-gradient(${color} ${Math.round(pct * 360)}deg, #223344 ${Math.round(pct * 360)}deg)`;
            if (ringLabel) ringLabel.textContent = `${Math.round(pct * 100)}%`;
            if (objectiveLabel) {
                objectiveLabel.textContent = `${evt.course.name}: ${evt.objective.label} (${evt.objectiveIndex + 1}/${evt.course.objectives.length})`;
            }
            if (metricBar) {
                metricBar.style.width = `${Math.round(evt.value * 100)}%`;
                metricBar.style.background = color;
            }
            if (metricVal) {
                metricVal.textContent = `value: ${evt.value.toFixed(2)} · band: ${evt.band[0].toFixed(2)}–${evt.band[1].toFixed(2)}`;
            }
            if (streakVal) streakVal.textContent = formatSeconds(evt.streak);
            if (bestVal) bestVal.textContent = formatSeconds(evt.bestStreak);
            return;
        }

        if (evt.type === 'end') {
            if (objectiveLabel) {
                objectiveLabel.textContent = evt.success
                    ? `${evt.course.name} complete! ${stars(evt.stars)}`
                    : `${evt.course.name}: session ended (${evt.reason || 'time limit'})`;
            }
            refreshHistory();
        }
    };

    resetRing();
    return {
        dispose() {
            listeners.abort();
            trainingEngine.onEvent = null;
        },
    };
}
