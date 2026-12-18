// @ts-check
// [Neuro-Weaver] Orbit-camera input shared by both renderer backends: drag to
// rotate, wheel or pinch to zoom. Pointer events, so mouse, pen and touch take
// the same path (touch used to do nothing: the backends listened for mouse
// events only, which a finger drag never sends). The canvas has
// `touch-action: none` (tokens.css) so the browser does not scroll or zoom the
// page under the gesture.

export const ROTATE_PER_PX = 0.01;
export const ZOOM_MIN = 2;
export const ZOOM_MAX = 10;
const PINCH_ZOOM_PER_PX = 0.02;

/**
 * @typedef {Object} OrbitTarget
 * @property {{ x: number, y: number }} targetRotation
 * @property {number} targetZoom
 * @property {boolean} [paintModeActive] - Paint Energy owns the pointer while set.
 */

/** @param {number} z */
export function clampZoom(z) {
    return Math.max(ZOOM_MIN, Math.min(ZOOM_MAX, z));
}

/**
 * @param {OrbitTarget} target
 * @param {number} dx
 * @param {number} dy
 */
export function applyOrbitDrag(target, dx, dy) {
    target.targetRotation.y += dx * ROTATE_PER_PX;
    target.targetRotation.x += dy * ROTATE_PER_PX;
    target.targetRotation.x = Math.max(-Math.PI / 2, Math.min(Math.PI / 2, target.targetRotation.x));
}

/**
 * Attach the handlers to `canvas`. Removed when `signal` aborts.
 * @param {OrbitTarget} target
 * @param {HTMLCanvasElement} canvas
 * @param {AbortSignal} signal
 */
export function attachOrbitInput(target, canvas, signal) {
    /** @type {Map<number, { x: number, y: number }>} */
    const pointers = new Map();
    let pinchDistance = 0;

    const distance = () => {
        const [a, b] = [...pointers.values()];
        return Math.hypot(a.x - b.x, a.y - b.y);
    };

    canvas.addEventListener('pointerdown', (e) => {
        if (target.paintModeActive) return;
        if (e.pointerType === 'mouse' && e.button !== 0) return;
        pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
        try { canvas.setPointerCapture(e.pointerId); } catch { /* synthetic event */ }
        if (pointers.size === 2) pinchDistance = distance();
    }, { signal });

    canvas.addEventListener('pointermove', (e) => {
        const last = pointers.get(e.pointerId);
        if (!last || target.paintModeActive) return;
        const dx = e.clientX - last.x;
        const dy = e.clientY - last.y;
        last.x = e.clientX;
        last.y = e.clientY;
        if (pointers.size === 1) {
            applyOrbitDrag(target, dx, dy);
        } else if (pointers.size === 2) {
            const d = distance();
            // Fingers apart = closer (smaller zoom distance).
            target.targetZoom = clampZoom(target.targetZoom - (d - pinchDistance) * PINCH_ZOOM_PER_PX);
            pinchDistance = d;
        }
    }, { signal });

    const release = (/** @type {PointerEvent} */ e) => {
        pointers.delete(e.pointerId);
        if (pointers.size === 2) pinchDistance = distance();
    };
    canvas.addEventListener('pointerup', release, { signal });
    canvas.addEventListener('pointercancel', release, { signal });
    canvas.addEventListener('lostpointercapture', release, { signal });

    canvas.addEventListener('wheel', (e) => {
        e.preventDefault();
        target.targetZoom = clampZoom(target.targetZoom + e.deltaY * 0.01);
    }, { signal, passive: false });
}
