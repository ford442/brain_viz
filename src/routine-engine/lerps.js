// @ts-check
// [Neuro-Weaver] RoutinePlayer parameter lerps (eased transitions, splines,
// camera / playbackSpeed / sonification targets). Split out of
// routine-player.js; RoutinePlayer.startLerp()/processLerps() delegate here.
import { Easing, evaluateSpline } from '../math-utils.js';

/**
 * Start an eased transition of one parameter. With `delay`, the lerp is
 * scheduled on the routine clock and reads its start value (and cancels
 * other lerps of the same key) when the delay ends, not now — so a
 * delayed "fade back" starts from wherever the attack left the value.
 * @param {any} player - a RoutinePlayer
 * @param {Record<string, any>} event - { key, value | path, duration?, ease?, delay?, target? }
 */
export function startLerp(player, event) {
    if (!player.renderer.params) return;

    if (event.delay > 0) {
        if (event.key !== 'playbackSpeed' && event.target !== 'sonification' && player.renderer.params[event.key] === undefined) {
            console.warn(`[Routine] Cannot lerp unknown param: ${event.key}`);
            return;
        }
        player.after(event.delay, () => player.startLerp({ ...event, delay: 0 }));
        return;
    }

    if (event.value === undefined && (!event.path || !Array.isArray(event.path))) {
        console.warn(`[Routine] Lerp requires either 'value' or 'path' array for ${event.key}`);
        return;
    }

    if (event.value !== undefined && isNaN(event.value)) {
        console.warn(`[Routine] Invalid lerp value for ${event.key}: ${event.value}`);
        return;
    }

    let currentVal;
    /** @type {Object} Lerp target: renderer params, this player, or sonification overrides. */
    let targetObj = player.renderer.params;
    if (event.key === 'playbackSpeed') {
        currentVal = player.playbackSpeed;
        targetObj = player;
    } else if (event.target === 'sonification' && player.sonificationEngine) {
        currentVal = player.sonificationEngine.overrides[event.key] !== undefined ?
                     player.sonificationEngine.overrides[event.key] :
                     (event.key === 'beatFreq' ? 40 : 1000); // defaults
        targetObj = player.sonificationEngine.overrides;
    } else {
        currentVal = player.renderer.params[event.key];
        if (currentVal === undefined) {
            console.warn(`[Routine] Cannot lerp unknown param: ${event.key}`);
            return;
        }
    }

    player.activeLerps = player.activeLerps.filter(l => l.key !== event.key);

    const lerpObj = {
        key: event.key,
        targetObj: targetObj,
        startVal: currentVal,
        elapsed: 0,
        duration: event.duration || 1.0,
        ease: event.ease || 'linear'
    };

    if (event.path && Array.isArray(event.path)) {
        // Spline Support: Insert current value at the beginning for smooth transition
        lerpObj.path = [currentVal, ...event.path];
        console.log(`[Routine] Spline Lerp started: ${event.key} path ${JSON.stringify(lerpObj.path)} (${lerpObj.duration}s)`);
    } else {
        lerpObj.endVal = event.value;
        console.log(`[Routine] Lerp started: ${event.key} -> ${event.value} (${lerpObj.duration}s)`);
    }

    player.activeLerps.push(lerpObj);
}

/**
 * Advance every active lerp by `dt` seconds and apply it.
 * @param {any} player - a RoutinePlayer
 * @param {number} dt
 */
export function processLerps(player, dt) {
    if (player.activeLerps.length === 0) return;

    player.activeLerps = player.activeLerps.filter(lerp => {
        // Dynamic Time Dilation: speed lerps must advance using raw dt,
        // otherwise lerping to 0 stalls the lerp itself.
        if (lerp.key === 'playbackSpeed') {
            lerp.elapsed += dt;
        } else {
            lerp.elapsed += dt * player.playbackSpeed;
        }

        const rawProgress = Math.min(1.0, lerp.elapsed / lerp.duration);

        const easeFunc = Easing[lerp.ease] || Easing.linear;
        const progress = easeFunc(rawProgress);

        let currentVal;
        if (lerp.path) {
            // Parameter Interpolation/Easing (Spline)
            currentVal = evaluateSpline(lerp.path, progress);
        } else {
            currentVal = lerp.startVal + (lerp.endVal - lerp.startVal) * progress;
        }

        if (lerp.isCamera) {
            if (lerp.key === 'cameraRotX') {
                player.renderer.setCameraParams({ rotation: { x: currentVal } });
            } else if (lerp.key === 'cameraRotY') {
                player.renderer.setCameraParams({ rotation: { y: currentVal } });
            } else if (lerp.key === 'cameraZoom') {
                player.renderer.setCameraParams({ zoom: currentVal });
            } else if (lerp.key === 'cameraFov') {
                player.renderer.setCameraParams({ fov: currentVal });
            }
        } else if (lerp.key === 'playbackSpeed') {
            player.setPlaybackSpeed(currentVal);
            player.emitEvent({ type: 'speed', value: currentVal });
        } else if (lerp.targetObj && lerp.targetObj !== player.renderer.params) {
            lerp.targetObj[lerp.key] = currentVal;
            player.emitEvent({ type: 'param', key: lerp.key, value: currentVal });
        } else {
            player.renderer.setParams({ [lerp.key]: currentVal });
            player.emitEvent({ type: 'param', key: lerp.key, value: currentVal });
        }

        return rawProgress < 1.0;
    });
}
