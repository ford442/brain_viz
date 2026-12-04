// @ts-check
// [Neuro-Weaver] RoutinePlayer frame clock: device-loss halt and drift-free
// delta time. Split out of routine-player.js.

/**
 * Checks if the WebGPU context is lost or renderer is invalid.
 * Implementing graceful degradation logic.
 * @param {any} player - a RoutinePlayer
 * @returns {boolean} True if the context is invalid and execution should halt.
 */
export function checkGracefulDegradation(player) {
    if (!player.renderer) return true;

    if (player.renderer.isDestroyed) {
         console.warn("[Routine Engine] WebGPU Renderer is destroyed. Stopping tick loop safely.");
         return true;
    }

    const isWebGPUBackend = player.renderer.backendType !== 'webgl';
    if (!isWebGPUBackend) return false;

    // Device loss is the isContextLost flag set by handleDeviceLost();
    // `device.lost` is a Promise and is always truthy — never test it.
    if (!player.renderer.device || player.renderer.isContextLost === true || player._deviceLost) {
        console.warn("[Routine Engine] WebGPU device is missing or lost. Halting execution gracefully.");
        player._deviceLost = true;
        return true;
    }

    if (typeof player.renderer.isRunning !== 'undefined' && !player.renderer.isRunning && !player.renderer.xrPresenting) {
         console.warn("[Routine Engine] WebGPU Renderer is not running. Pausing tick loop safely.");
         return true;
    }

    return false;
}

/**
 * Calculates the delta time for the current frame, using a debt system
 * to compensate for frame stalls.
 * @param {any} player - a RoutinePlayer
 * @param {number} now - The current performance.now() timestamp
 * @returns {number} The drift-free delta time
 */
export function calculateDriftFreeDeltaTime(player, now) {
    let deltaTime = (now - player.lastFrameTime) / 1000.0;
    if (isNaN(deltaTime) || deltaTime < 0) deltaTime = 0; // Safety: ensure deltaTime is always a valid number
    if (deltaTime > 1.0) deltaTime = 1.0; // Prevent huge jumps

    // Timeline Compensation & Catch-up Logic
    if (!player.timeDebt) player.timeDebt = 0;
    const MAX_FRAME_DT = 0.1; // 100ms cap
    if (deltaTime > MAX_FRAME_DT) {
        player.timeDebt += (deltaTime - MAX_FRAME_DT);
        deltaTime = MAX_FRAME_DT;
        console.log(`[Routine Engine] Timeline stall detected. Compensating. Debt: ${player.timeDebt.toFixed(2)}s`);
    } else if (player.timeDebt > 0) {
        // Burn off debt up to the max frame budget
        const catchup = Math.min(player.timeDebt, MAX_FRAME_DT - deltaTime);
        deltaTime += catchup;
        player.timeDebt -= catchup;
    }

    return deltaTime;
}
