// @ts-check
// ui-overlays.js — the caption, overlay, choice and slider-sync side of routine
// events. Routine files are untrusted (docs/nwroutine.md): every string an
// event carries reaches the page through src/ui/rich-text.js or textContent.
import { renderRichText, richTextToPlainText } from './ui/rich-text.js';
import { isReservedKey, ownEntry } from './safe-keys.js';

/** Sliders a `calm` event sets back to the renderer's values. */
const CALM_SYNC_KEYS = /** @type {const} */ (['amplitude', 'frequency', 'smoothing', 'colorShift', 'sparkle', 'shake', 'stress', 'cortisol', 'cognitiveLoad', 'fluidActive', 'fogDensity', 'aberration', 'grain', 'focus', 'aperture', 'ambientLight', 'dirIntensity', 'lightDirX', 'lightDirY', 'lightDirZ']);

/** @param {HTMLElement} el */
function hoverButton(el) {
    el.onmouseover = () => { el.style.background = '#0077ff'; };
    el.onmouseout = () => { el.style.background = '#0055aa'; };
}

/** @param {Partial<CSSStyleDeclaration>} [extra] */
function overlayButton(extra = {}) {
    const button = document.createElement('button');
    button.type = 'button';
    Object.assign(button.style, {
        padding: '10px 20px', background: '#0055aa', color: 'white', border: 'none',
        cursor: 'pointer', borderRadius: '4px', fontFamily: 'monospace', fontSize: '14px',
    }, extra);
    hoverButton(button);
    return button;
}

/**
 * @param {import('./routine-player.js').RoutinePlayer} player
 * @param {{ applyFilter: (filter: string) => void }} filterOverlay
 * @param {import('./main-dom.js').UIInputs} inputs
 * @param {import('./main-dom.js').UILabels} labels
 */
export function setupOverlays(player, filterOverlay, inputs, labels) {
    // [Phase 4] Narrative Overlay
    const narrative = document.createElement('div');
    narrative.id = 'narrative-overlay';
    Object.assign(narrative.style, {
        position: 'absolute',
        bottom: '15%',
        width: '100%',
        textAlign: 'center',
        color: 'rgba(200, 240, 255, 0.95)',
        fontFamily: "'JetBrains Mono', monospace",
        fontSize: '22px',
        letterSpacing: '1px',
        textShadow: '0 0 10px rgba(0,150,255,0.6), 0 0 40px rgba(0,100,200,0.3)',
        pointerEvents: 'none',
        transition: 'opacity 1.0s ease-in-out',
        opacity: '0',
        zIndex: '100'
    });
    const narrativeText = document.createElement('span');
    narrativeText.id = 'narrative-text';
    // The typewriter types plain text, which keeps the caption's line breaks.
    narrativeText.style.whiteSpace = 'pre-line';
    narrative.appendChild(narrativeText);
    const narrativeCursor = document.createElement('span');
    narrativeCursor.id = 'narrative-cursor';
    narrativeCursor.textContent = '|';
    narrativeCursor.style.color = '#00e5e5';
    narrativeCursor.style.fontWeight = '100';
    narrativeCursor.style.display = 'none';
    narrative.appendChild(narrativeCursor);
    document.body.appendChild(narrative);

    // [Phase 2] Interactive Visual Overlay Container
    const visualOverlay = document.createElement('div');
    visualOverlay.id = 'visual-overlay';
    Object.assign(visualOverlay.style, {
        position: 'absolute',
        top: '50%',
        left: '50%',
        transform: 'translate(-50%, -50%)',
        background: 'rgba(0, 20, 40, 0.9)',
        border: '2px solid #00aaff',
        padding: '20px 40px',
        borderRadius: '10px',
        color: '#fff',
        fontFamily: 'monospace',
        textAlign: 'center',
        display: 'none',
        zIndex: '300',
        boxShadow: '0 0 20px rgba(0, 150, 255, 0.5)'
    });
    document.body.appendChild(visualOverlay);

    /** @type {ReturnType<typeof setTimeout>|undefined} */
    let narrativeTimeout;
    /** @type {ReturnType<typeof setInterval>|undefined} */
    let typeInterval;

    const stopTyping = () => {
        clearTimeout(narrativeTimeout);
        clearInterval(typeInterval);
        narrativeTimeout = typeInterval = undefined;
    };

    /** @param {Record<string, any>} event */
    const showChoices = (event) => {
        if (!Array.isArray(event.choices)) return;
        const heading = document.createElement('h3');
        renderRichText(heading, event.message || 'Make a choice:');

        const list = document.createElement('div');
        Object.assign(list.style, { display: 'flex', flexDirection: 'column', gap: '10px', marginTop: '20px' });

        event.choices.forEach((choice, index) => {
            if (!choice) return;
            const button = overlayButton();
            button.id = `choice-btn-${index}`;
            renderRichText(button, choice.text, { links: false }); // no link inside a button
            button.onclick = () => {
                visualOverlay.style.display = 'none';

                for (const [key, value] of Object.entries(choice.stateUpdates ?? {})) {
                    if (!isReservedKey(key)) /** @type {Record<string, unknown>} */ (player.state)[key] = value;
                }

                const branch = ownEntry(player.subRoutines, choice.branch);
                if (branch) {
                    console.log(`[UI] Branching to: ${choice.branch}`);
                    // playNow resets the current routine to the branch.
                    player.playNow(branch);
                } else {
                    player.resume();
                }
            };
            list.appendChild(button);
        });

        visualOverlay.replaceChildren(heading, list);
        visualOverlay.style.display = 'block';
    };

    /** @param {Record<string, any>} event */
    const showOverlay = (event) => {
        if (!event.content) {
            visualOverlay.style.display = 'none';
            return;
        }
        renderRichText(visualOverlay, event.content, { paragraphs: true });
        visualOverlay.style.display = 'block';

        if (event.interactive) {
            player.pause();
            const button = overlayButton({ marginTop: '20px' });
            button.textContent = event.buttonText || 'Continue';
            button.onclick = () => {
                visualOverlay.style.display = 'none';
                player.resume();
            };
            visualOverlay.appendChild(button);
        } else if (event.duration) {
            setTimeout(() => { visualOverlay.style.display = 'none'; }, event.duration * 1000);
        }
    };

    /** @param {Record<string, any>} event */
    const showCaption = (event) => {
        stopTyping();
        if (!event.message) {
            narrative.style.opacity = '0';
            narrativeText.textContent = '';
            narrativeCursor.style.display = 'none';
            return;
        }
        const plainText = richTextToPlainText(event.message);

        narrative.style.opacity = '1';
        narrativeText.textContent = '';
        narrativeCursor.style.display = 'inline';

        let typed = 0;
        const maxTypingTime = event.duration ? (event.duration * 1000) / 2 : Infinity;
        const interval = plainText.length > 0 && maxTypingTime !== Infinity
            ? Math.min(30, Math.floor(maxTypingTime / plainText.length))
            : 30;

        typeInterval = setInterval(() => {
            typed++;
            narrativeText.textContent = plainText.substring(0, typed);
            if (typed >= plainText.length) {
                clearInterval(typeInterval);
                typeInterval = undefined;
                renderRichText(narrativeText, event.message);
                narrativeCursor.style.display = 'none';
            }
        }, interval);

        // Auto-fade if a duration is given.
        if (event.duration) {
            narrativeTimeout = setTimeout(() => {
                narrative.style.opacity = '0';
                narrativeTimeout = undefined;
            }, event.duration * 1000);
        }
    };

    /**
     * Show `value` on the slider and label named `key`.
     * @param {string} key
     * @param {unknown} value
     */
    const syncControl = (key, value) => {
        const slider = ownEntry(/** @type {Record<string, HTMLInputElement|HTMLSelectElement|null>} */ (inputs), key);
        if (slider) slider.value = String(value);
        const text = ownEntry(/** @type {Record<string, HTMLElement|null>} */ (labels), key);
        if (text) text.textContent = typeof value === 'number' ? value.toFixed(2) : String(value);
    };

    player.onEvent = (/** @type {Record<string, any>} */ event) => {
        if (event.type === 'choice') showChoices(event);
        if (event.type === 'overlay') showOverlay(event);
        if (event.type === 'cssFilter' && event.filter) filterOverlay.applyFilter(event.filter);
        if (event.type === 'text') showCaption(event);
        if (event.type === 'param') syncControl(event.key, event.value);
        if (event.type === 'calm') {
            // Calm sets renderer params directly; show them on the sliders.
            const params = /** @type {Record<string, unknown>} */ (/** @type {unknown} */ (player.renderer.params));
            for (const key of CALM_SYNC_KEYS) syncControl(key, params[key]);
        }
        if (event.type === 'speed') {
            const speedSlider = /** @type {HTMLInputElement|null} */ (document.getElementById('routine-speed'));
            const speedLabel = document.getElementById('routine-speed-label');
            if (speedSlider) speedSlider.value = String(event.value);
            if (speedLabel) speedLabel.textContent = `Speed: ${Number(event.value).toFixed(1)}x`;
        }
    };

    return {
        narrative, narrativeText, narrativeCursor, visualOverlay,
        dispose() {
            stopTyping();
            player.onEvent = null;
            narrative.remove();
            visualOverlay.remove();
        },
    };
}
