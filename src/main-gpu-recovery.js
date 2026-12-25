// @ts-check
// [Neuro-Weaver] What the user sees, and what the timeline does, when the GPU
// goes away. The renderers own the GPU side (BrainRenderer.handleDeviceLost() /
// reinitialize(), brain-renderer-webgl/context.js); this module pauses the
// routine, recovers, and shows the designed card only when recovery fails.
import { showErrorCard, hideErrorCard, switchToWebGLAction } from './ui/error-card.js';
import { showToast } from './ui/toast.js';
import { showRenderFailedCard } from './error-boundary.js';

/** Automatic WebGPU recoveries allowed within RECOVERY_WINDOW_MS; then the user decides. */
export const MAX_AUTO_RECOVERIES = 2;
export const RECOVERY_WINDOW_MS = 60_000;
const RETRY_DELAY_MS = 1500;
/** A lost WebGL context the browser has not restored after this long gets the card. */
export const RESTORE_BUDGET_MS = 5000;

/**
 * Whether another automatic recovery is allowed: a GPU that dies again right
 * after each recovery would otherwise loop for ever. Pure (unit-tested).
 * @param {number[]} history Times of earlier automatic recoveries, ms.
 * @param {number} now
 */
export function mayAutoRecover(history, now) {
    return history.filter((t) => now - t < RECOVERY_WINDOW_MS).length < MAX_AUTO_RECOVERIES;
}

const recoveredToast = () => showToast({ kind: 'ok', reason: 'gpu-recovered', title: 'GPU reconnected', message: 'The graphics connection was lost and has been restored.' });

/**
 * @param {any} renderer
 * @param {import('./routine-player.js').RoutinePlayer} player
 */
export function setupGpuRecovery(renderer, player) {
    /** Was a routine playing when the GPU went away? */
    let resumeRoutine = false;
    const pauseRoutine = () => {
        resumeRoutine = resumeRoutine || player.isPlaying;
        player.pause();
    };
    const continueRoutine = () => {
        if (resumeRoutine && player.routine.length > 0) player.resume();
        resumeRoutine = false;
    };

    renderer.onRenderFailed = () => showRenderFailedCard(renderer);

    if (renderer.backendType === 'webgl') {
        let timer = 0;
        renderer.onContextLost = () => {
            pauseRoutine();
            window.clearTimeout(timer);
            timer = window.setTimeout(() => {
                if (!renderer.isContextLost) return;
                showErrorCard({
                    title: 'WebGL Context Lost',
                    message: 'The browser took the graphics context away and has not given it back. Reloading the page usually restores it.',
                    actions: [{ id: 'reload', label: 'Reload', onClick: () => window.location.reload() }],
                    reason: 'webgl-context-lost',
                });
            }, RESTORE_BUDGET_MS);
        };
        renderer.onContextRestored = () => {
            window.clearTimeout(timer);
            hideErrorCard();
            recoveredToast();
            continueRoutine();
        };
        return;
    }

    /** @type {number[]} */
    const recoveries = [];
    let recovering = false;

    const recover = async () => {
        if (recovering) return;
        recovering = true;
        try {
            hideErrorCard();
            // reinitialize() disposes the old buffers/pipelines/textures
            // before allocating a new set, so recovery does not leak.
            // Right after a GPU crash the browser can answer "no adapter" for a moment: ask twice.
            await renderer.reinitialize().catch(async (/** @type {unknown} */ error) => {
                console.warn('[Renderer] WebGPU did not come back yet; trying once more:', error);
                await new Promise((resolve) => setTimeout(resolve, RETRY_DELAY_MS));
                return renderer.reinitialize();
            });
            // Lost again while it was coming back: that loss could not start its own recovery.
            if (renderer.isContextLost) throw new Error('the new device was lost during start-up');
            player._deviceLost = false;
            renderer.start();
            continueRoutine();
            recoveredToast();
            console.info(`[Renderer] WebGPU recovered; routine at ${player.currentTime.toFixed(2)}s.`);
        } catch (error) {
            console.error('[Renderer] WebGPU recovery failed:', error);
            showLostCard('It could not be restored automatically.');
        } finally {
            recovering = false;
        }
    };

    /** @param {string} detail */
    const showLostCard = (detail) => showErrorCard({
        title: 'WebGPU Context Lost',
        message: `The connection to the graphics card was lost. ${detail}`,
        actions: [{ id: 'reconnect', label: 'Reconnect & Restore Timeline', onClick: recover }, switchToWebGLAction()],
        reason: 'device-lost',
    });

    renderer.onDeviceLost = (/** @type {GPUDeviceLostInfo} */ info) => {
        console.warn('[Renderer] WebGPU device lost:', { reason: info?.reason, message: info?.message, timelinePosition: player.currentTime });
        player._deviceLost = true;
        pauseRoutine();
        if (recovering) return;
        const now = performance.now();
        if (mayAutoRecover(recoveries, now)) {
            recoveries.push(now);
            void recover();
        } else {
            showLostCard('It has been lost repeatedly, so it was not reconnected automatically.');
        }
    };
}
