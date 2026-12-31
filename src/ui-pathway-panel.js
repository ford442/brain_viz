// @ts-check
import { PATHWAYS, DOPAMINE_PATHWAY_DEMO } from './pathways.js';
import { setStyle, setText } from './ui/dom-write.js';

/**
 * @param {import('./renderer-contract.js').AppRenderer} renderer
 * @param {import('./routine-player.js').RoutinePlayer} player
 * @param {{ applyStyle: (style: number) => void }} modeSelector
 * @param {import('./frame-tasks.js').FrameTasks} frameTasks
 * @returns {{ update: () => void, dispose: () => void }|null}
 */
export function setupPathwayPanel(renderer, player, modeSelector, frameTasks) {
    const listeners = new AbortController();
    const { signal } = listeners;
    const select = /** @type {HTMLSelectElement|null} */ (document.getElementById('pathway-select'));
    const pulseButton = document.getElementById('pathway-pulse');
    const blockButton = document.getElementById('pathway-block');
    const demoButton = document.getElementById('pathway-demo');
    const status = document.getElementById('pathway-status');
    const swatch = document.getElementById('pathway-color');
    if (!select || !pulseButton || !blockButton || !demoButton) return null;

    for (const pathway of Object.values(PATHWAYS)) {
        const option = document.createElement('option');
        option.value = pathway.id;
        option.textContent = pathway.name;
        select.appendChild(option);
    }

    const selectedId = () => /** @type {keyof typeof PATHWAYS} */ (select.value);
    const update = () => {
        const state = renderer.getPathwayState();
        const pathway = PATHWAYS[selectedId()];
        if (pathway) setStyle(swatch, 'background', `rgb(${pathway.color.map((value) => Math.round(value * 255)).join(',')})`);
        setText(blockButton, state.blocked ? 'Unblock' : 'Block');
        if (blockButton.getAttribute('aria-pressed') !== String(state.blocked)) blockButton.setAttribute('aria-pressed', String(state.blocked));
        setText(status, state.blocked
            ? 'blocked: static and pulse emission suppressed'
            : state.pulseActive ? `pulse: ${(state.progress * 100).toFixed(0)}%` : 'ready: low static pathway highlight');
    };

    select.addEventListener('change', () => {
        renderer.selectPathway(selectedId());
        update();
    }, { signal });
    pulseButton.addEventListener('click', () => {
        modeSelector.applyStyle(2);
        renderer.pulsePathway(selectedId(), { duration: PATHWAYS[selectedId()].defaultPulseDuration, intensity: 1 });
        update();
    }, { signal });
    blockButton.addEventListener('click', () => {
        const state = renderer.getPathwayState();
        renderer.setPathwayBlocked(selectedId(), !state.blocked);
        update();
    }, { signal });
    demoButton.addEventListener('click', () => {
        modeSelector.applyStyle(2);
        player.playNow(DOPAMINE_PATHWAY_DEMO);
        update();
    }, { signal });

    renderer.selectPathway(select.value || Object.keys(PATHWAYS)[0]);
    update();
    const task = frameTasks.add('pathway-status', update, { hz: 1000 / 150 });
    return {
        update,
        dispose: () => {
            listeners.abort();
            task.dispose();
        },
    };
}
