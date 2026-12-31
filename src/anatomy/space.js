// @ts-check
// src/anatomy/space.js
// [Anatomy] World space: the one transform between MNI millimetres and engine
// space. Everything that places real anatomy — NIfTI volumes, cortex meshes,
// recordings — goes through it, and everything that says "left" agrees with it.
// docs/anatomy.md → *World space* is the written version.
//
// MNI (and NIfTI) coordinates are RAS+: +R towards the subject's right, +A
// towards the front, +S towards the top, in millimetres. Engine space is what
// the camera sees at rotation (0, 0): +x right on screen, +y up, +z towards the
// viewer, with the frontal lobe at +z. So the brain faces the viewer, and the
// subject's left is on the viewer's right, as with a person you look at:
//
//     x = −(R − 0) / 60      y = (S − 8) / 60      z = (A + 18) / 60
//
// The linear part is a rotation, never a mirror: its determinant is +1/60³. A
// mirrored brain looks just as plausible and is wrong, which is what
// tests/test_anatomy_space.js is for. It is also the glTF axis convention
// (+Y up, +Z forward, −X right), so a mesh exported in MNI space needs only a
// scale and a shift.
//
// Dependency-free: the entry chunk uses HEMISPHERE_X.

/** The MNI point, (R, A, S) in mm, at the engine's origin: mid-way along the cerebrum on each axis. */
const MNI_CENTER = Object.freeze({ r: 0, a: -18, s: 8 });

/** Millimetres per engine unit. A 175 mm long brain is 2.9 units, inside the field's ±1.6. */
export const MM_PER_UNIT = 60;

/** Which side of x = 0 a hemisphere is on. The only place the sign is written. */
export const HEMISPHERE_X = Object.freeze({ left: 1, right: -1 });

/** Half the side of the cube the field covers (docs/tensor-physics.md §4.1), in engine units. */
export const FIELD_HALF_EXTENT = 1.6;

/**
 * MNI mm to engine space.
 * @param {number} r @param {number} a @param {number} s
 * @returns {[number, number, number]} (x, y, z)
 */
export function mniToEngine(r, a, s) {
    return [(MNI_CENTER.r - r) / MM_PER_UNIT, (s - MNI_CENTER.s) / MM_PER_UNIT, (a - MNI_CENTER.a) / MM_PER_UNIT];
}

/**
 * Engine space to MNI mm: the exact inverse of mniToEngine().
 * @param {number} x @param {number} y @param {number} z
 * @returns {[number, number, number]} (R, A, S)
 */
export function engineToMni(x, y, z) {
    return [MNI_CENTER.r - x * MM_PER_UNIT, z * MM_PER_UNIT + MNI_CENTER.a, y * MM_PER_UNIT + MNI_CENTER.s];
}

/**
 * The field voxel an engine-space point falls in (§4.2), or −1 outside the field.
 * @param {number} x
 * @param {number} y
 * @param {number} z
 * @param {number} dim
 * @returns {number} `z·dim² + y·dim + x`
 */
export function engineToVoxel(x, y, z, dim) {
    const cell = (/** @type {number} */ p) => Math.floor(((p / FIELD_HALF_EXTENT + 1) / 2) * dim);
    const i = cell(x), j = cell(y), k = cell(z);
    return i >= 0 && j >= 0 && k >= 0 && i < dim && j < dim && k < dim ? (k * dim + j) * dim + i : -1;
}
