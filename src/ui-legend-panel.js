// @ts-check
// ui-legend-panel.js — the `?` button and the shortcut list, generated from the
// keymap (src/keymap.js) so it cannot drift from what the keys do, plus the
// badge that says synth mode is on.
import { KEY_GROUPS, describeKeys } from './keymap.js';

/**
 * @param {string} tag
 * @param {string} className
 * @param {string} [text]
 */
function element(tag, className, text) {
    const el = document.createElement(tag);
    el.className = className;
    if (text !== undefined) el.textContent = text;
    return el;
}

/** @param {import('./keymap.js').Keymap} keymap */
function legendSections(keymap) {
    return KEY_GROUPS.flatMap((group) => {
        const bindings = keymap.bindings.filter((binding) => binding.group === group);
        if (bindings.length === 0) return [];
        const section = element('div', 'legend-section');
        const row = element('div', 'legend-row');
        for (const binding of bindings) {
            const item = element('div', 'legend-item');
            item.append(element('span', 'legend-key', describeKeys(binding)), element('span', '', binding.label));
            row.appendChild(item);
        }
        const title = group === 'Synth' ? 'Synth (synth mode only)' : group;
        section.append(element('div', 'legend-section-title', title), row);
        return [section];
    });
}

/** @param {import('./keymap.js').Keymap} keymap */
export function setupLegendPanel(keymap) {
    const listeners = new AbortController();
    const { signal } = listeners;

    const fabHelp = /** @type {HTMLButtonElement} */ (element('button', 'fab-help', '?'));
    fabHelp.type = 'button';
    fabHelp.title = 'Keyboard Shortcuts';
    fabHelp.setAttribute('aria-label', 'Keyboard shortcuts');
    fabHelp.setAttribute('aria-expanded', 'false');
    fabHelp.setAttribute('aria-controls', 'legend-panel');

    const legendPanel = element('div', 'legend-panel');
    legendPanel.id = 'legend-panel';
    legendPanel.setAttribute('role', 'dialog');
    legendPanel.setAttribute('aria-label', 'Keyboard shortcuts');
    legendPanel.setAttribute('aria-hidden', 'true');
    legendPanel.inert = true; // closed: its controls are not reachable by Tab

    const synthToggle = /** @type {HTMLButtonElement} */ (element('button', 'legend-synth-toggle'));
    synthToggle.type = 'button';
    synthToggle.addEventListener('click', () => keymap.setMode(keymap.mode === 'synth' ? 'default' : 'synth'), { signal });

    legendPanel.append(element('h3', '', 'Keyboard Shortcuts'), synthToggle, ...legendSections(keymap));

    const synthBadge = element('div', 'synth-indicator', '♪ Synth mode: letters play notes. ` or Esc to leave.');
    synthBadge.setAttribute('role', 'status');

    const showMode = () => {
        const on = keymap.mode === 'synth';
        synthBadge.hidden = !on;
        synthToggle.textContent = on ? 'Leave synth mode (`)' : 'Play the keyboard as a synth (`)';
        synthToggle.setAttribute('aria-pressed', String(on));
    };
    showMode();
    const stopWatching = keymap.onModeChange(showMode);

    document.body.append(fabHelp, legendPanel, synthBadge);

    // [UI] Closed by default: it used to auto-open on a first visit and cover a
    // third of the brain. The `?` button (and Escape) are the way in and out.
    let legendOpen = false;

    /** @param {boolean} open */
    const setOpen = (open) => {
        legendOpen = open;
        legendPanel.classList.toggle('open', open);
        legendPanel.setAttribute('aria-hidden', String(!open));
        legendPanel.inert = !open;
        fabHelp.setAttribute('aria-expanded', String(open));
    };

    fabHelp.addEventListener('click', (e) => {
        e.stopPropagation();
        setOpen(!legendOpen);
    }, { signal });

    document.addEventListener('click', (e) => {
        const target = /** @type {Node} */ (e.target);
        if (legendOpen && !legendPanel.contains(target) && target !== fabHelp) setOpen(false);
    }, { signal });

    const removeDismiss = keymap.on('dismiss', () => {
        if (!legendOpen) {
            keymap.setMode('default');
            return;
        }
        setOpen(false);
        fabHelp.focus();
    });

    return {
        dispose() {
            listeners.abort();
            stopWatching();
            removeDismiss();
            fabHelp.remove();
            legendPanel.remove();
            synthBadge.remove();
        },
    };
}
