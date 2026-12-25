// src/shaders/post-fx.js
// [Neuro-Weaver] Full-screen post-processing shaders (chromatic aberration,
// film grain, focus/DoF, bloom, and the routine-driven screen effects:
// edgeDetection (Sobel edges), psychedelic (hue rotation), visualFatigue
// (desaturate, soften, dim)).
// Split out of the former monolithic shaders.js.

// [Phase 7] Post-Processing Shaders

import { UNIFORMS_STRUCT_WGSL } from './uniform-layout.js';

export const postVertexShader = `
@vertex
fn main(@builtin(vertex_index) VertexIndex : u32) -> @builtin(position) vec4<f32> {
    var pos = array<vec2<f32>, 6>(
        vec2<f32>(-1.0, -1.0), vec2<f32>(1.0, -1.0), vec2<f32>(-1.0, 1.0),
        vec2<f32>(-1.0, 1.0), vec2<f32>(1.0, -1.0), vec2<f32>(1.0, 1.0)
    );
    return vec4<f32>(pos[VertexIndex], 0.0, 1.0);
}
`;

export const postFragmentShader = `
${UNIFORMS_STRUCT_WGSL}
@group(0) @binding(0) var<uniform> uniforms: Uniforms;
@group(0) @binding(1) var tDiffuse: texture_2d<f32>;
@group(0) @binding(2) var sDiffuse: sampler;
@group(0) @binding(3) var tDepth: texture_depth_2d;

const LUMA = vec3<f32>(0.299, 0.587, 0.114);

// [HDR] Pipeline-overridable (src/brain-renderer/pipelines.js buildPostPipeline):
// false — SDR swap chain: clamp to [0, 1], exactly what an 8-bit target did
// implicitly; true — rgba16float + extended tone mapping: keep values above
// 1.0 (bloom, sparks, hot heatmap) for the display's headroom.
override HDR_OUTPUT: bool = false;

// Rotate a colour's hue by angle radians around the grey axis.
fn hueRotate(c: vec3<f32>, angle: f32) -> vec3<f32> {
    let k = vec3<f32>(0.57735027);
    let cosA = cos(angle);
    return c * cosA + cross(k, c) * sin(angle) + k * dot(k, c) * (1.0 - cosA);
}

@fragment
fn main(@builtin(position) position: vec4<f32>) -> @location(0) vec4<f32> {
    let uv = position.xy / vec2<f32>(textureDimensions(tDiffuse));

    // [Phase 7] Depth of Field Logic
    let coords = vec2<i32>(position.xy);
    let depth = textureLoad(tDepth, coords, 0);

    // Calculate Circle of Confusion
    let coc = abs(depth - uniforms.focus);
    let blurAmount = coc * uniforms.aperture * 10.0;

    // Chromatic Aberration
    var offset = uniforms.aberration * 0.01;
    let center = vec2<f32>(0.5, 0.5);
    let dist = distance(uv, center);
    offset *= dist * 2.0;

    var color = vec3<f32>(0.0);

    // WGSL uniform control flow fix: Compute all samples, then blend

    // Simple Box Blur with Spread
    let spread = blurAmount * 0.01;
    var accum = vec3<f32>(0.0);
    var totalWeight = 0.0;

    // 9-tap kernel
    for(var i = -1; i <= 1; i++) {
        for(var j = -1; j <= 1; j++) {
            let uvOffset = vec2<f32>(f32(i), f32(j)) * spread;

            let r = textureSample(tDiffuse, sDiffuse, uv + uvOffset + vec2<f32>(offset, 0.0)).r;
            let g = textureSample(tDiffuse, sDiffuse, uv + uvOffset).g;
            let b = textureSample(tDiffuse, sDiffuse, uv + uvOffset - vec2<f32>(offset, 0.0)).b;

            accum += vec3<f32>(r, g, b);
            totalWeight += 1.0;
        }
    }
    let blurredColor = accum / totalWeight;

    let r_sharp = textureSample(tDiffuse, sDiffuse, uv + vec2<f32>(offset, 0.0)).r;
    let g_sharp = textureSample(tDiffuse, sDiffuse, uv).g;
    let b_sharp = textureSample(tDiffuse, sDiffuse, uv - vec2<f32>(offset, 0.0)).b;
    let sharpColor = vec3<f32>(r_sharp, g_sharp, b_sharp);

    if (blurAmount > 0.1) {
        color = blurredColor;
    } else {
        color = sharpColor;
    }

    // Cheap bright-pass bloom for connectome sparks and hot fibre bundles
    if (uniforms.style >= 2.0) {
        let texel = uniforms.pixelRatio / vec2<f32>(textureDimensions(tDiffuse));
        var bloom = vec3<f32>(0.0);
        var bloomWeight = 0.0;
        for (var i = -1; i <= 1; i++) {
            for (var j = -1; j <= 1; j++) {
                let w = select(0.16, 0.28, i == 0 && j == 0);
                let sampleCol = textureSample(tDiffuse, sDiffuse, uv + vec2<f32>(f32(i), f32(j)) * texel);
                let lum = max(0.0, dot(sampleCol.rgb, vec3<f32>(0.299, 0.587, 0.114)) - 0.65);
                bloom += sampleCol.rgb * lum * w;
                bloomWeight += lum * w;
            }
        }
        if (bloomWeight > 0.0) {
            let depthFade = clamp(1.0 - coc * 0.4, 0.45, 1.0);
            color += (bloom / max(0.0001, bloomWeight)) * 0.42 * depthFade;
        }
    }

    // [Render Scale] One CSS pixel, so the effects below look the same at any density.
    let texelSize = uniforms.pixelRatio / vec2<f32>(textureDimensions(tDiffuse));

    // [Neuro-Weaver] Visual cortex filter: Sobel luminance edges, tinted cyan.
    if (uniforms.edgeDetection > 0.0) {
        var gx = 0.0;
        var gy = 0.0;
        for (var i = -1; i <= 1; i++) {
            for (var j = -1; j <= 1; j++) {
                let l = dot(textureSample(tDiffuse, sDiffuse, uv + vec2<f32>(f32(i), f32(j)) * texelSize).rgb, LUMA);
                gx += l * f32(i) * select(1.0, 2.0, j == 0);
                gy += l * f32(j) * select(1.0, 2.0, i == 0);
            }
        }
        let edge = clamp(length(vec2<f32>(gx, gy)) * 2.0, 0.0, 1.0);
        let edgeColor = mix(color * 0.25, vec3<f32>(0.55, 0.95, 1.0), edge);
        color = mix(color, edgeColor, clamp(uniforms.edgeDetection, 0.0, 1.0));
    }

    // [Neuro-Weaver] Visual cortex fatigue: desaturate, soften, dim the rim.
    if (uniforms.visualFatigue > 0.0) {
        let f = clamp(uniforms.visualFatigue, 0.0, 1.0);
        let r = texelSize * (1.5 + 3.0 * f);
        let soft = (textureSample(tDiffuse, sDiffuse, uv + vec2<f32>(r.x, r.y)).rgb
            + textureSample(tDiffuse, sDiffuse, uv + vec2<f32>(-r.x, r.y)).rgb
            + textureSample(tDiffuse, sDiffuse, uv + vec2<f32>(r.x, -r.y)).rgb
            + textureSample(tDiffuse, sDiffuse, uv - r).rgb) * 0.25;
        color = mix(color, soft, f * 0.6);
        color = mix(color, vec3<f32>(dot(color, LUMA)), f * 0.75);
        color *= (1.0 - 0.3 * f) * (1.0 - 0.6 * f * smoothstep(0.3, 0.8, dist));
    }

    // [Neuro-Weaver] Psychedelic: hue cycles over time and radius, saturation up.
    if (uniforms.psychedelic > 0.0) {
        let p = clamp(uniforms.psychedelic, 0.0, 2.0);
        let rotated = hueRotate(color, p * (uniforms.time * 1.5 + dist * 6.0));
        let vivid = mix(vec3<f32>(dot(rotated, LUMA)), rotated, 1.0 + 0.6 * p);
        color = mix(color, max(vivid, vec3<f32>(0.0)), min(p, 1.0));
    }

    // Film Grain
    if (uniforms.grain > 0.0) {
        let noise = fract(sin(dot(uv + uniforms.time * 0.1, vec2<f32>(12.9898, 78.233))) * 43758.5453);
        color += (noise - 0.5) * uniforms.grain;
    }

    if (HDR_OUTPUT) {
        color = max(color, vec3<f32>(0.0));
    } else {
        color = clamp(color, vec3<f32>(0.0), vec3<f32>(1.0));
    }

    return vec4<f32>(color, 1.0);
}
`;
