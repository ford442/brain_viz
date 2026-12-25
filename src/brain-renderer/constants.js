// @ts-check
import {
    RENDER_UNIFORM_BYTE_SIZE,
    RENDER_UNIFORM_FLOAT_COUNT as LAYOUT_RENDER_UNIFORM_FLOAT_COUNT,
    COMPUTE_UNIFORM_BYTE_SIZE,
} from '../shaders/uniform-layout.js';
import { MAX_SUBSTEPS } from '../sim-clock.js';

export const UNIFORM_BUFFER_ALIGNMENT = 256;

// Number of f32s updateUniforms() writes into the render uniform buffer each
// frame. Derived from the generated render `Uniforms` struct in
// src/shaders/uniform-layout.js — there is no hand-maintained float count.
export const RENDER_UNIFORM_FLOAT_COUNT = LAYOUT_RENDER_UNIFORM_FLOAT_COUNT;

// The struct's own size, rounded up to the 256-byte uniform binding alignment.
export const RENDER_UNIFORM_BUFFER_SIZE = Math.ceil(
    RENDER_UNIFORM_BYTE_SIZE / UNIFORM_BUFFER_ALIGNMENT
) * UNIFORM_BUFFER_ALIGNMENT;

// [Sim Clock] One `TensorParams` slot per substep a frame may take, addressed by
// dynamic offset. queue.writeBuffer() lands before the command buffer runs, so
// one slot rewritten per substep would give every substep the last one's params
// (docs/tensor-physics.md §12.4). A slot is the struct rounded up to the
// dynamic-offset alignment.
export const COMPUTE_UNIFORM_SLOT_BYTES = Math.ceil(
    COMPUTE_UNIFORM_BYTE_SIZE / UNIFORM_BUFFER_ALIGNMENT
) * UNIFORM_BUFFER_ALIGNMENT;
export const COMPUTE_UNIFORM_BUFFER_SIZE = COMPUTE_UNIFORM_SLOT_BYTES * MAX_SUBSTEPS;
