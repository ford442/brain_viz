// @ts-check
// [Neuro-Weaver] Drawing-buffer size shared by both backends.

/**
 * The drawing-buffer size for a canvas `width` × `height`, scaled down (aspect
 * ratio kept) when either side exceeds what the GPU can allocate. At least 1×1:
 * a hidden or minimised canvas reports 0.
 * @param {number} width
 * @param {number} height
 * @param {number} maxDimension `maxTextureDimension2D` / the smaller of MAX_TEXTURE_SIZE and MAX_VIEWPORT_DIMS.
 */
export function clampCanvasSize(width, height, maxDimension) {
    const largest = Math.max(width, height);
    const scale = largest > maxDimension ? maxDimension / largest : 1;
    return {
        width: Math.max(1, Math.floor(width * scale)),
        height: Math.max(1, Math.floor(height * scale)),
    };
}
