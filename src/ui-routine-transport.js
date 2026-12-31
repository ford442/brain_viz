// @ts-check
// ui-routine-transport.js
// TimelineEditor / setupTimelineEditor are dynamically imported on first use
// (see btnEditor.onclick below) to keep the editor UI out of the initial bundle.
import { assetUrl } from './asset-url.js';
import { showToast } from './ui/toast.js';

/** A square transport button showing one glyph. @param {string} glyph @param {string} title */
function transportButton(glyph, title) {
    const button = document.createElement('button');
    button.textContent = glyph;
    button.title = title;
    Object.assign(button.style, {
        width: '32px',
        height: '32px',
        padding: '0',
        fontSize: '14px',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
    });
    return button;
}

/**
 * @param {import('./routine-player.js').RoutinePlayer} player
 * @param {HTMLElement} controls
 * @param {import('./frame-tasks.js').FrameTasks} frameTasks
 */
export function setupRoutineTransport(player, controls, frameTasks) {
    // --- UI FOR ROUTINE ---
    const listeners = new AbortController();
    const { signal } = listeners;

    const routineContainer = document.createElement('div');
    routineContainer.style.marginTop = "10px";
    routineContainer.style.paddingTop = "10px";
    routineContainer.style.borderTop = "1px solid #444";

    // Transport Bar
    const transportBar = document.createElement('div');
    transportBar.style.display = 'flex';
    transportBar.style.alignItems = 'center';
    transportBar.style.gap = '6px';
    transportBar.style.marginBottom = '8px';

    const btnSkip = transportButton('⏮', 'Skip Forward');
    const btnPlay = transportButton('▶', 'Play / Pause');
    const btnStop = transportButton('⏹', 'Stop');
    const btnLoop = transportButton('🔁', 'Toggle Loop');
    btnLoop.style.opacity = '0.5';

    const statusDot = document.createElement('span');
    statusDot.style.width = '8px';
    statusDot.style.height = '8px';
    statusDot.style.borderRadius = '50%';
    statusDot.style.background = '#445566';
    statusDot.style.display = 'inline-block';
    statusDot.style.flexShrink = '0';

    const timeDisplay = document.createElement('span');
    timeDisplay.textContent = "00:00 / 00:00";
    timeDisplay.style.fontFamily = "'JetBrains Mono', monospace";
    timeDisplay.style.fontSize = '12px';
    timeDisplay.style.color = '#00e5e5';
    timeDisplay.style.marginLeft = 'auto';
    timeDisplay.style.marginRight = '4px';

    const btnGen = transportButton('🎲', 'Procedural Generation');

    transportBar.appendChild(btnSkip);
    transportBar.appendChild(btnPlay);
    transportBar.appendChild(btnStop);
    transportBar.appendChild(btnLoop);
    transportBar.appendChild(statusDot);
    transportBar.appendChild(timeDisplay);
    transportBar.appendChild(btnGen);
    routineContainer.appendChild(transportBar);

    // Progress bar
    const progressTrack = document.createElement('div');
    progressTrack.style.width = '100%';
    progressTrack.style.height = '3px';
    progressTrack.style.background = 'rgba(100,150,200,0.2)';
    progressTrack.style.borderRadius = '2px';
    progressTrack.style.marginBottom = '10px';
    progressTrack.style.overflow = 'hidden';

    const progressFill = document.createElement('div');
    progressFill.style.height = '100%';
    progressFill.style.width = '0%';
    progressFill.style.background = 'linear-gradient(90deg, #00e5e5, #00ffaa)';
    progressFill.style.transition = 'width 0.1s linear';
    progressTrack.appendChild(progressFill);
    routineContainer.appendChild(progressTrack);

    // Playback Speed Control
    const speedDiv = document.createElement('div');
    speedDiv.style.marginTop = "5px";
    speedDiv.style.marginBottom = "10px";
    speedDiv.style.display = "flex";
    speedDiv.style.alignItems = "center";
    speedDiv.style.gap = "10px";
    speedDiv.style.fontSize = "12px";

    const speedLabel = document.createElement('span');
    speedLabel.id = "routine-speed-label";
    speedLabel.textContent = "Speed: 1.0x";
    speedLabel.style.minWidth = "70px";
    speedLabel.style.fontFamily = "'JetBrains Mono', monospace";
    speedLabel.style.color = "#00e5e5";

    const speedSlider = document.createElement('input');
    speedSlider.type = "range";
    speedSlider.id = "routine-speed";
    speedSlider.min = "0.1";
    speedSlider.max = "5.0";
    speedSlider.step = "0.1";
    speedSlider.value = "1.0";
    speedSlider.style.flex = "1";

    speedSlider.addEventListener('input', () => {
        const val = parseFloat(speedSlider.value);
        player.setPlaybackSpeed(val);
        speedLabel.textContent = `Speed: ${val.toFixed(1)}x`;
    }, { signal });

    speedDiv.appendChild(speedLabel);
    speedDiv.appendChild(speedSlider);
    routineContainer.appendChild(speedDiv);

    // [Neuro-Script] Gallery + file import (.nwroutine / .json / .csv), filled in by
    // src/main-features.js. Every file from disk goes through the .nwroutine
    // validator and its sandbox.
    const gallerySlot = document.createElement('div');
    routineContainer.appendChild(gallerySlot);

    // --- GUI Timeline Editor (lazy-loaded: modules are only fetched on first open) ---
    /** @type {Promise<import('./timeline-editor.js').TimelineEditor|null>|null} */
    let timelineEditorReady = null;
    /** @type {Array<{ dispose: () => void }>} */
    const editors = [];

    const btnEditor = document.createElement('button');
    btnEditor.textContent = 'Open Timeline Editor';
    btnEditor.dataset.tooltip = "Create and edit custom routines interactively";
    btnEditor.style.width = '100%';
    btnEditor.style.marginTop = '8px';
    btnEditor.style.padding = '6px 10px';
    btnEditor.style.background = '#2a1a3e';
    btnEditor.style.border = '1px solid #554466';
    btnEditor.style.borderRadius = '6px';
    btnEditor.style.color = '#ccaabb';
    btnEditor.style.cursor = 'pointer';
    btnEditor.onclick = async () => {
        if (!timelineEditorReady) {
            btnEditor.disabled = true;
            const originalLabel = btnEditor.textContent;
            btnEditor.textContent = 'Loading editor…';
            timelineEditorReady = Promise.all([
                import('./timeline-editor.js'),
                import('./ui-timeline-editor.js')
            ]).then(([{ TimelineEditor }, { setupTimelineEditor }]) => {
                if (signal.aborted) return null; // disposed while loading
                const visual = setupTimelineEditor(player, routineContainer, frameTasks);
                const editor = new TimelineEditor(player, frameTasks);
                editors.push(visual, editor);
                return editor;
            }).finally(() => {
                btnEditor.disabled = false;
                btnEditor.textContent = originalLabel;
            });
        }
        try {
            const editor = await timelineEditorReady;
            if (!signal.aborted) editor?.open();
        } catch (error) {
            timelineEditorReady = null; // The next click tries again.
            console.warn('[Timeline Editor] Not loaded:', error);
            showToast({ kind: 'error', reason: 'timeline-editor', title: 'Timeline Editor not loaded', message: 'Its code could not be downloaded. Check the connection, then try again.' });
        }
    };

    routineContainer.appendChild(btnEditor);
    // --- End GUI Timeline Editor ---

    // Event Listeners
    const state = { isLoading: false, loopActive: false };

    btnPlay.onclick = async () => {
        if (player.isPlaying) {
            player.pause();
        } else {
            if (player.routine.length === 0) {
                 if (state.isLoading) return;
                 state.isLoading = true;
                 btnPlay.textContent = '⏳';
                 try {
                     await player.loadRoutineFromFile(assetUrl('routines/deep_thought.json'), state.loopActive);
                     player.play();
                 } catch (error) {
                     console.warn('[Routine] Default routine not loaded:', error);
                     showToast({ kind: 'error', reason: 'routine-bundled', title: 'Routine not loaded', message: 'The default routine could not be downloaded. Check the connection, then try again.' });
                 } finally {
                     state.isLoading = false;
                 }
            } else {
                if (player.lastPauseTime > 0) {
                    player.resume();
                } else {
                    player.play();
                }
            }
        }
    };

    btnStop.onclick = () => player.stop();

    btnSkip.onclick = () => {
        if (player.routine.length === 0) return;
        const skipAmount = 5.0;
        const target = Math.min(player.elapsedTime + skipAmount, player.duration);
        while (player.cursor < player.routine.length && player.routine[player.cursor].time <= target) {
            player.cursor++;
        }
        player.elapsedTime = target;
    };

    btnGen.onclick = () => {
         player.generateProceduralRoutine();
         player.play();
    };

    btnLoop.onclick = () => {
        state.loopActive = !state.loopActive;
        player.loop = state.loopActive;
        btnLoop.style.opacity = state.loopActive ? '1' : '0.5';
    };

    controls.appendChild(routineContainer);

    return {
        btnPlay, statusDot, timeDisplay, progressFill, state, gallerySlot,
        dispose: () => {
            listeners.abort();
            for (const editor of editors) editor.dispose();
            routineContainer.remove();
        },
    };
}

