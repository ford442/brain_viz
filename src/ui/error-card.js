// @ts-check
// [Neuro-Weaver] The designed error card (#error in index.html). One place owns
// it so a failed start-up, a lost GPU device and a renderer that initialised but
// is not drawing all look the same and all offer a way forward.
import { buildRendererUrl, persistRendererPreference } from '../brain-renderer-factory.js';

/**
 * @typedef {Object} ErrorCardAction
 * @property {string} id - Becomes the button's id (`error-action-<id>`).
 * @property {string} label
 * @property {() => void | Promise<void>} onClick
 */

/**
 * Show the card. Replaces any previous message/actions. Text is set as
 * textContent, never HTML, so an Error message can't inject markup.
 * @param {{ title: string, message: string, actions?: ErrorCardAction[], reason?: string }} card
 *   `reason` is a stable machine-readable tag (`data-reason`) for tests.
 */
export function showErrorCard({ title, message, actions = [], reason = '' }) {
    const card = document.getElementById('error');
    if (!card) return;
    const titleEl = card.querySelector('.error-title');
    if (titleEl) titleEl.textContent = title;
    const msgEl = document.getElementById('error-message');
    if (msgEl) {
        msgEl.textContent = message;
        if (actions.length) {
            const row = document.createElement('div');
            row.className = 'error-actions';
            for (const action of actions) {
                const button = document.createElement('button');
                button.type = 'button';
                button.id = `error-action-${action.id}`;
                button.className = 'error-action';
                button.textContent = action.label;
                button.addEventListener('click', () => { void action.onClick(); });
                row.appendChild(button);
            }
            msgEl.appendChild(row);
        }
    }
    card.dataset.reason = reason;
    card.classList.add('visible');
}

/** Hide the card (the title/message are rewritten by the next showErrorCard()). */
export function hideErrorCard() {
    const card = document.getElementById('error');
    if (!card) return;
    card.classList.remove('visible');
    delete card.dataset.reason;
}

/**
 * The one-click way out of a broken WebGPU renderer: reload on the WebGL2 backend
 * (the same switch as the Activity tab's renderer selector).
 * @returns {ErrorCardAction}
 */
export function switchToWebGLAction() {
    return {
        id: 'webgl',
        label: 'Switch to the WebGL2 renderer',
        onClick: () => {
            persistRendererPreference('webgl');
            window.location.assign(buildRendererUrl('webgl'));
        },
    };
}
