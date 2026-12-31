// @ts-check
// src/anatomy/axis-frames.js
// [Anatomy] What the axes of a mesh file may mean. Apart from cortex-glb.js, so
// that the panel can list them without the parser.

/**
 * How a file's axes map to (R, A, S). `gltf` is the convention the glTF
 * specification fixes; the others are what other exporters write.
 * @type {Readonly<Record<string, { label: string, toRas: (x: number, y: number, z: number) => [number, number, number], mirrors: boolean }>>}
 */
export const AXIS_FRAMES = Object.freeze({
    gltf: { label: 'glTF axes: +Y up, +Z front, −X right', toRas: (x, y, z) => [-x, z, y], mirrors: false },
    ras: { label: 'RAS axes: +X right, +Y front, +Z up', toRas: (x, y, z) => [x, y, z], mirrors: false },
    lps: { label: 'LPS axes: +X left, +Y back, +Z up', toRas: (x, y, z) => [-x, -y, z], mirrors: false },
    mirrored: { label: 'Mirrored: +Y up, +Z front, +X right', toRas: (x, y, z) => [x, z, y], mirrors: true },
});
