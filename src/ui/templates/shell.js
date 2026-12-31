// [Neuro-Weaver] Assembles the #controls panel markup from its tab templates and
// mounts it into the DOM. This is the single place that owns the controls shell's
// structure — index.html only provides the empty mount point.
import { renderModeSelector } from './mode-selector.js';
import { renderActivityTab } from './tab-activity.js';
import { renderNeurochemicalTab } from './tab-neurochemical.js';
import { renderStimulusTab } from './tab-stimulus.js';
import { renderCinematicTab } from './tab-cinematic.js';
import { renderLightingTab } from './tab-lighting.js';
import { renderSynaptixTab } from './tab-synaptix.js';
import { renderTrainingTab } from './tab-training.js';
import { renderBciTab } from './tab-bci.js';
import { renderXrTab } from './tab-xr.js';
import { renderSessionTab } from './tab-session.js';
import { renderLiveTab } from './tab-live.js';
import { renderScopeTab } from './tab-scope.js';
import { renderAnatomyTab } from './tab-anatomy.js';
import { renderExchangeTab } from './tab-exchange.js';
import { renderPersonalityTab } from './tab-personality.js';
import { BUILD_INFO } from '../../build-info.js';

const TABS = [
    { id: 'tab-activity', label: 'Activity', render: renderActivityTab },
    { id: 'tab-neurochemical', label: 'Neurochemical', render: renderNeurochemicalTab },
    { id: 'tab-stimulus', label: 'Stimulus', render: renderStimulusTab },
    { id: 'tab-cinematic', label: 'Cinematic', render: renderCinematicTab },
    { id: 'tab-lighting', label: 'Lighting', render: renderLightingTab },
    { id: 'tab-synaptix', label: 'SynaptiX', render: renderSynaptixTab },
    { id: 'tab-personality', label: 'Persona', render: renderPersonalityTab },
    { id: 'tab-anatomy', label: 'Anatomy', render: renderAnatomyTab },
    { id: 'tab-bci', label: 'BCI', render: renderBciTab },
    { id: 'tab-xr', label: 'XR', render: renderXrTab },
    { id: 'tab-training', label: 'Training', render: renderTrainingTab },
    { id: 'tab-live', label: 'Live', render: renderLiveTab },
    { id: 'tab-scope', label: 'Scope', render: renderScopeTab },
    { id: 'tab-session', label: 'Session', render: renderSessionTab },
    { id: 'tab-exchange', label: 'Exchange', render: renderExchangeTab },
];

function renderTabBar() {
    const buttons = TABS.map(({ id, label }, i) =>
        `<button type="button" class="tab-btn${i === 0 ? ' active' : ''}" data-tab="${id}" role="tab" aria-controls="${id}">${label}</button>`
    ).join('\n            ');
    return `<div class="tab-bar" role="tablist" aria-label="Control panels">
            ${buttons}
        </div>`;
}

/** Escape text for the template literal markup below (the build label is ours, but keep it honest). */
function escapeHtml(text) {
    return String(text).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
}

/**
 * The panel header: title, the build's version (#440's unified BUILD_INFO, never
 * a hand-typed number), the active renderer badge, and the collapse toggle that
 * turns the panel into a bottom sheet handle on phones (src/ui/panel-layout.js).
 */
function renderHeader() {
    const version = escapeHtml(`v${BUILD_INFO.version}`);
    const label = escapeHtml(BUILD_INFO.label);
    return `<div class="controls-header">
            <h2 id="controls-title"><span class="controls-title-text">Neuro-Weaver</span> <span class="controls-version" title="Build ${label}">${version}</span> <span id="routine-status-dot" class="routine-dot"></span></h2>
            <span id="renderer-badge" class="renderer-badge" hidden></span>
            <button type="button" id="controls-toggle" class="panel-toggle" aria-controls="controls" aria-expanded="true" aria-label="Hide controls" title="Hide controls"><span class="panel-toggle-icon" aria-hidden="true"></span><span class="panel-toggle-text">Controls</span></button>
        </div>`;
}

function renderControlsShell() {
    const panes = TABS.map((tab) => tab.render()).join('\n\n            ');
    return `${renderHeader()}

        ${renderModeSelector()}

        ${renderTabBar()}

        <div class="tab-content">
            ${panes}
        </div>`;
}

/** Mounts the controls shell into the #controls element. Must run before any
 * code queries controls by ID (collectInputsAndLabels, ui-mode-selector, etc). */
export function mountControlsShell() {
    const controls = document.getElementById('controls');
    if (!controls) return;
    controls.innerHTML = renderControlsShell();
}
