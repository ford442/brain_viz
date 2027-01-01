// src/shaders/mesh.js
// [Neuro-Weaver] Primary brain-surface mesh shaders (Organic/Cyber/Heatmap/SynaptiX styles).
// Split out of the former monolithic shaders.js.
import { CONSTANTS, HELPERS, VOXEL_DIM_FROM_UNIFORMS, BRICK_RENDER_HELPERS, ORGANIC_SURFACE_DISPLACEMENT, REGION_ATLAS_HELPERS, regionAtlasBindingsWGSL } from './render-shared.js';
import { UNIFORMS_STRUCT_WGSL } from './uniform-layout.js';

/** What is cut out of the surface, in every style: shared by its colour and depth passes. */
const SURFACE_CUTS = `    // V2.2 Clipping: Discard pixels behind plane
    if (input.clipDist < 0.0) { discard; }

    // [Phase 6] Dendritic Growth: Discard outside growth radius
    if (input.distToCenter > uniforms.growth * 1.8) { discard; }

    // [Neuro-Weaver] Cellular apoptosis: cells (a coarse model-space lattice)
    // drop out in a stable random order as uniforms.apoptosis rises to 1.
    if (uniforms.apoptosis > 0.0) {
        let cell = floor(input.modelPos * 18.0);
        let cellHash = fract(sin(dot(cell, vec3<f32>(12.9898, 78.233, 37.719))) * 43758.5453);
        if (cellHash < clamp(uniforms.apoptosis, 0.0, 1.0) * 0.7) { discard; }
    }
`;

export const vertexShader = `
${CONSTANTS}
${VOXEL_DIM_FROM_UNIFORMS}
${HELPERS}
${REGION_ATLAS_HELPERS}

${UNIFORMS_STRUCT_WGSL}

struct VertexInput {
    @location(0) position: vec3<f32>,
    @location(1) normal: vec4<f32>,
}

struct VertexOutput {
    @builtin(position) position: vec4<f32>,
    @location(0) worldPos: vec3<f32>,
    @location(1) normal: vec3<f32>,
    @location(2) color: vec3<f32>,
    @location(3) activity: f32,
    @location(4) clipDist: f32,
    @location(5) signal: f32,
    @location(6) distToCenter: f32, // [Phase 6]
    // [Clipmap] Model-space (field-space) position, for per-fragment brick reads.
    @location(7) modelPos: vec3<f32>,
    // [Telemetry] 1 in the region the Scope tab points at.
    @location(8) highlight: f32,
    // [Anatomy] x: 1 on a loaded cortex. y: shade of the folds, 1 on a gyrus and
    // on the procedural surface.
    @location(9) cortex: vec2<f32>,
}

@group(0) @binding(0) var<uniform> uniforms: Uniforms;
${ORGANIC_SURFACE_DISPLACEMENT}
// [Verified] Volumetric Data: Flattened 3D buffer representing brain activity
@group(0) @binding(1) var<storage, read> activityTensor: array<f32>;
@group(0) @binding(2) var<storage, read> aiTensor: array<f32>;
// [Anatomy] §3.1 region atlas, read by calculateSignalFlow().
${regionAtlasBindingsWGSL(7, 8)}

fn getAIVoxelValue(worldPos: vec3<f32>) -> f32 {
    let normPos = (worldPos / BRAIN_RANGE) * 0.5 + 0.5;
    if (any(normPos < vec3<f32>(0.0)) || any(normPos > vec3<f32>(1.0))) { return 0.0; }
    let x = u32(normPos.x * f32(voxel_dim()));
    let y = u32(normPos.y * f32(voxel_dim()));
    let z = u32(normPos.z * f32(voxel_dim()));
    let index = min(z, voxel_dim()-1u) * voxel_dim() * voxel_dim() + min(y, voxel_dim()-1u) * voxel_dim() + min(x, voxel_dim()-1u);
    return aiTensor[index];
}

fn sampleSmoothedAIVoxelValue(worldPos: vec3<f32>) -> f32 {
    let step = (BRAIN_RANGE / f32(voxel_dim())) * 0.45;
    let center = getAIVoxelValue(worldPos);
    let neighbors =
        getAIVoxelValue(worldPos + vec3<f32>( step, 0.0, 0.0)) +
        getAIVoxelValue(worldPos + vec3<f32>(-step, 0.0, 0.0)) +
        getAIVoxelValue(worldPos + vec3<f32>(0.0,  step, 0.0)) +
        getAIVoxelValue(worldPos + vec3<f32>(0.0, -step, 0.0)) +
        getAIVoxelValue(worldPos + vec3<f32>(0.0, 0.0,  step)) +
        getAIVoxelValue(worldPos + vec3<f32>(0.0, 0.0, -step));
    return (center * 0.5) + (neighbors * (0.5 / 6.0));
}

fn calculateSignalFlow(startPos: vec3<f32>, endPos: vec3<f32>, time: f32, speed: f32, segmentPhase: f32, flowBias: f32, myelin: f32, radius: f32, bundleId: f32) -> f32 {
    let midpoint = mix(startPos, endPos, 0.5);
    let region = getRegionPhysics(regionLabelAt(midpoint), uniforms.style);
    let diffusionNorm = clamp(region.y / 0.15, 0.0, 1.0);
    var travel = fract(time * speed + segmentPhase + bundleId * 0.031);

    if (flowBias < -0.1) {
        travel = 1.0 - travel;
    }

    let regionSpeed = mix(0.78, 1.2, region.x);
    let segmentSpan = mix(0.10, 0.22, 1.0 - myelin) * mix(1.2, 0.75, diffusionNorm) + radius * 0.12;
    let centerT = fract(travel * regionSpeed);
    let t0 = clamp(centerT - segmentSpan * 1.8, 0.0, 1.0);
    let t1 = clamp(centerT - segmentSpan * 0.9, 0.0, 1.0);
    let t2 = centerT;
    let t3 = clamp(centerT + segmentSpan * 0.9, 0.0, 1.0);
    let t4 = clamp(centerT + segmentSpan * 1.8, 0.0, 1.0);

    let s0 = sampleSmoothedVoxelValue(mix(startPos, endPos, t0));
    let s1 = sampleSmoothedVoxelValue(mix(startPos, endPos, t1));
    let s2 = sampleSmoothedVoxelValue(mix(startPos, endPos, t2));
    let s3 = sampleSmoothedVoxelValue(mix(startPos, endPos, t3));
    let s4 = sampleSmoothedVoxelValue(mix(startPos, endPos, t4));

    let weighted = (s0 * 0.12) + (s1 * 0.20) + (s2 * 0.36) + (s3 * 0.20) + (s4 * 0.12);
    let regionalBoost = mix(0.72, 1.28, region.x) * mix(0.88, 1.12, myelin) * mix(1.08, 0.88, diffusionNorm);
    return clamp(weighted * regionalBoost, 0.0, 1.5);
}

@vertex
fn main(input: VertexInput, @builtin(vertex_index) vertexIndex: u32) -> VertexOutput {
    var output: VertexOutput;
    var finalPos = input.position;
    var finalNormal = normalize(input.normal.xyz);
    // [Anatomy] normal.w is 0 on the procedural surface and CORTEX_NORMAL_W (2) +
    // sulcal depth on a loaded cortex (src/anatomy/surface.js).
    let loadedCortex = input.normal.w > 0.5;
    output.cortex = select(vec2<f32>(0.0, 1.0), vec2<f32>(1.0, 1.0 - 0.6 * clamp(input.normal.w - 2.0, 0.0, 1.0)), loadedCortex);

    // TMS Distortion
    if (uniforms.tmsActive > 0.0) {
        let dist = distance(finalPos, uniforms.tmsCenter);
        let radius = uniforms.tmsRadius;
        let falloff = exp(-(dist * dist) / (radius * radius));
        let pull = normalize(finalPos - uniforms.tmsCenter + vec3<f32>(0.001));
        let twist = cross(pull, vec3<f32>(0.0, 1.0, 0.0));
        let distortion = (pull * 0.1 + twist * 0.15) * falloff * uniforms.tmsPulse;
        finalPos = finalPos + distortion;
    }

    var finalColor = vec3<f32>(0.0);
    var signalStrength = 0.0;
    let activity = sampleSmoothedVoxelValue(finalPos);
    let aiActivity = sampleSmoothedAIVoxelValue(finalPos);

    let worldPos = (uniforms.modelMatrix * vec4<f32>(finalPos, 1.0)).xyz;

    // --- SYNAPTIX SURFACE MODE ---
    if (uniforms.style >= 4.0) {
        // Dual displacement fields: slow organic breathing vs sharp AI gyri.
        let humanWave = 0.55 + 0.45 * sin(uniforms.time * 1.35 + activity * 4.0 + input.position.y * 3.5);
        let humanDisp = normalize(input.position) * activity * (0.02 + humanWave * 0.035);
        let gridCoord = input.position * 22.0 + vec3<f32>(uniforms.time * 0.15, uniforms.time * 0.2, uniforms.time * 0.18);
        let grid = abs(fract(gridCoord) - 0.5);
        let ridge = step(0.41, max(grid.x, max(grid.y, grid.z)));
        let aiFacetNoise = hashNoise3(input.position * 18.0 + vec3<f32>(uniforms.time * 0.5));
        let aiSpike = smoothstep(0.55, 0.92, aiActivity + aiFacetNoise * 0.35);
        let aiRidge = normalize(input.position) * ridge * aiSpike * aiActivity * 0.055;
        let aiDisp = normalize(input.position) * aiActivity * (0.012 + aiSpike * 0.02);
        finalPos = input.position + humanDisp + aiDisp + aiRidge;
        // The procedural surface is round enough to be lit as a sphere; folds are not.
        finalNormal = normalize(select(input.position, finalNormal * 1.5, loadedCortex) + aiRidge * 4.0 + vec3<f32>(grid.y - grid.z, grid.z - grid.x, grid.x - grid.y) * aiSpike * 0.2);
        signalStrength = aiActivity;
        finalColor = vec3<f32>(0.0);
    }
    // --- HEATMAP MODE ---
    else if (uniforms.style >= 3.0) {
        finalPos = input.position;
        finalColor = getHeatmapColor(activity);

        if (uniforms.colorShift > 0.0) {
             let warmShift = vec3<f32>(1.0, 0.5, 0.0);
             finalColor = mix(finalColor, warmShift, uniforms.colorShift * activity * 0.8);
        }
    }
    // --- GHOST MODE ---
    else {
            finalPos = organicSurfaceDisplace(input.position, activity);

            finalColor = vec3<f32>(0.2, 0.6, 1.0);

            // Explicit Shader integration for Serotonin color shift
            if (uniforms.colorShift > 0.0) {
                let warmShift = vec3<f32>(1.0, 0.7, 0.2); // Warm gold/orange for Serotonin
                finalColor = mix(finalColor, warmShift, uniforms.colorShift);
            }

            // Style 1 (Cyber): Digital Grid
            if (uniforms.style > 0.5 && uniforms.style < 1.5) {
                finalColor = vec3<f32>(0.0, 0.9, 0.5);

                // Grid Effect: Local space grid lines
                let gridScale = 20.0;
                let g = abs(fract(input.position * gridScale) - 0.5);
                let gridLine = step(0.48, max(g.x, max(g.y, g.z)));

                if (gridLine > 0.5) {
                    finalColor += vec3<f32>(0.6, 1.0, 0.8) * activity * 2.0;
                }
            }
    }

    // Apply cyanosis color shift from hypoxia (oxygen deprivation)
    if (uniforms.hypoxiaStress > 0.1) {
        let cyanosisShift = uniforms.hypoxiaStress * 0.6; // Up to 60% shift at severe hypoxia
        let cyanosisColor = vec3<f32>(0.3, 0.4, 0.7); // Cyanotic blue/purple
        finalColor = mix(finalColor, cyanosisColor, cyanosisShift);

        // At extreme hypoxia (>0.8), add a purple tint
        if (uniforms.hypoxiaStress > 0.8) {
            let deepCyanosis = vec3<f32>(0.5, 0.2, 0.7); // Deep purple
            finalColor = mix(finalColor, deepCyanosis, (uniforms.hypoxiaStress - 0.8) * 2.0);
        }
    }

    output.position = uniforms.mvpMatrix * vec4<f32>(finalPos, 1.0);
    output.worldPos = (uniforms.modelMatrix * vec4<f32>(finalPos, 1.0)).xyz;
    output.modelPos = finalPos;
    output.highlight = 0.0;
    if (uniforms.regionHighlight != 0.0) {
        output.highlight = regionHighlighted(regionLabelAt(input.position), uniforms.regionHighlight);
    }
    output.normal = normalize((uniforms.modelMatrix * vec4<f32>(finalNormal, 0.0)).xyz);
    output.color = finalColor;
    output.activity = activity;
    output.signal = signalStrength;
    // [V2.3] Clipping Logic: Calculate distance to plane
    // [Neuro-Weaver] Refactored: Renamed planeDist to sliceDepth for clarity
    // Clipping Logic: Dot product determines side of the plane
    // [Neuro-Weaver] V2.6: Use slicePlane
    let planeNormal = uniforms.slicePlane.xyz;
    let sliceDepth = uniforms.slicePlane.w;
    output.clipDist = dot(output.worldPos, planeNormal) + sliceDepth;
    
    // [Phase 6] Dendritic Growth: Distance from center
    output.distToCenter = length(output.worldPos);

    return output;
}
`;

export const fragmentShader = `
${CONSTANTS}
${VOXEL_DIM_FROM_UNIFORMS}
${HELPERS}

${UNIFORMS_STRUCT_WGSL}
@group(0) @binding(0) var<uniform> uniforms: Uniforms;
@group(0) @binding(1) var<storage, read> activityTensor: array<f32>;
@group(0) @binding(2) var<storage, read> aiTensor: array<f32>;
${BRICK_RENDER_HELPERS}

fn getAIVoxelValue(worldPos: vec3<f32>) -> f32 {
    let normPos = (worldPos / BRAIN_RANGE) * 0.5 + 0.5;
    if (any(normPos < vec3<f32>(0.0)) || any(normPos > vec3<f32>(1.0))) { return 0.0; }
    let x = u32(normPos.x * f32(voxel_dim()));
    let y = u32(normPos.y * f32(voxel_dim()));
    let z = u32(normPos.z * f32(voxel_dim()));
    let index = min(z, voxel_dim()-1u) * voxel_dim() * voxel_dim() + min(y, voxel_dim()-1u) * voxel_dim() + min(x, voxel_dim()-1u);
    return aiTensor[index];
}

fn sampleSmoothedAIVoxelValue(worldPos: vec3<f32>) -> f32 {
    let step = (BRAIN_RANGE / f32(voxel_dim())) * 0.45;
    let center = getAIVoxelValue(worldPos);
    let neighbors =
        getAIVoxelValue(worldPos + vec3<f32>( step, 0.0, 0.0)) +
        getAIVoxelValue(worldPos + vec3<f32>(-step, 0.0, 0.0)) +
        getAIVoxelValue(worldPos + vec3<f32>(0.0,  step, 0.0)) +
        getAIVoxelValue(worldPos + vec3<f32>(0.0, -step, 0.0)) +
        getAIVoxelValue(worldPos + vec3<f32>(0.0, 0.0,  step)) +
        getAIVoxelValue(worldPos + vec3<f32>(0.0, 0.0, -step));
    return (center * 0.5) + (neighbors * (0.5 / 6.0));
}

struct FragmentInput {
    @location(0) worldPos: vec3<f32>,
    @location(1) normal: vec3<f32>,
    @location(2) color: vec3<f32>,
    @location(3) activity: f32,
    @location(4) clipDist: f32,
    @location(5) signal: f32,
    @location(6) distToCenter: f32, // [Phase 6]
    @location(7) modelPos: vec3<f32>,
    @location(8) highlight: f32,
    @location(9) cortex: vec2<f32>,
}

@fragment
fn main(input: FragmentInput) -> @location(0) vec4<f32> {
    var color = shadeBrain(input);
    // [Anatomy] Only the nearest layer of a loaded cortex is drawn. The volume
    // styles are as dense as the procedural shell, seen front and back.
    if (input.cortex.x > 0.5 && uniforms.style >= 3.0) { color.a = 1.0 - (1.0 - color.a) * (1.0 - color.a); }
    let tint = clamp(input.highlight, 0.0, 1.0);
    return vec4<f32>(mix(color.rgb * input.cortex.y, vec3<f32>(1.0, 0.78, 0.25), tint * 0.55), max(color.a, tint * 0.45));
}

fn shadeBrain(input: FragmentInput) -> vec4<f32> {
${SURFACE_CUTS}
    // Shared view-dependent calculations for frosted-glass translucency
    let normal = normalize(input.normal);
    let viewDir = normalize(vec3<f32>(0.0, 0.0, 5.0) - input.worldPos);
    let NdotV = abs(dot(normal, viewDir));
    let rim = pow(1.0 - NdotV, 3.0);

    // --- SYNAPTIX MODE (Style 4.0) ---
    // activityTensor now contains compute-blended human+AI composite.
    // aiTensor still holds raw AI for comparison.
    if (uniforms.style >= 4.0) {
        // [SynaptiX] Bichromatic volumetric raymarch through both tensors
        let rayOrigin = vec3<f32>(0.0, 0.0, uniforms.zoom);
        let rayDir = normalize(input.worldPos - rayOrigin);
        let bounds = raySphereBounds(rayOrigin, rayDir, BRAIN_RANGE);

        var volumeColor = vec3<f32>(0.0);
        var volumeAlpha = 0.0;
        if (bounds.y > bounds.x) {
            let planeNormal = uniforms.slicePlane.xyz;
            let planeOffset = uniforms.slicePlane.w;
            var startT = max(bounds.x, 0.0);
            var endT = bounds.y;
            let originPlane = dot(rayOrigin, planeNormal) + planeOffset;
            let dirPlane = dot(rayDir, planeNormal);
            if (abs(dirPlane) > 1e-4) {
                let planeT = -originPlane / dirPlane;
                if (originPlane < 0.0) {
                    startT = max(startT, planeT);
                } else if (originPlane + dirPlane * endT < 0.0) {
                    endT = min(endT, planeT);
                }
            }
            if (endT > startT) {
                let span = endT - startT;
                let stepCount: u32 = 24u;
                let stepSize = span / f32(stepCount);
                var t = startT;
                var transmittance = 1.0;
                for (var i = 0u; i < 28u; i = i + 1u) {
                    if (i >= stepCount || transmittance < 0.03) { break; }
                    let samplePos = rayOrigin + rayDir * (t + stepSize * 0.5);
                    let jitter = 0.86 + 0.14 * hashNoise3(samplePos * 2.75 + vec3<f32>(uniforms.time * 0.08));
                    let humanVal = clamp(getVoxelValue(samplePos) * jitter, 0.0, 1.0);
                    let aiVal = clamp(getAIVoxelValue(samplePos) * jitter, 0.0, 1.0);
                    let density = max(humanVal, aiVal);
                    if (density > 0.0005) {
                        // Multi-Brain: avatar bind groups select a stable cyan/magenta identity.
                        var sampleColor = mix(
                            vec3<f32>(0.0, 0.85, 1.0) * humanVal,
                            vec3<f32>(1.0, 0.0, 0.85) * aiVal,
                            uniforms.aiInfluence
                        );
                        // White-gold resonance at overlap
                        let diff = abs(humanVal - aiVal);
                        let resonance = 1.0 - smoothstep(0.0, uniforms.resonanceThreshold, diff);
                        let overlayBlend = 4.0 * uniforms.aiInfluence * (1.0 - uniforms.aiInfluence);
                        sampleColor += vec3<f32>(1.0, 0.92, 0.55) * resonance * max(humanVal, aiVal) * 1.8 * overlayBlend;
                        let depthT = clamp((t + stepSize * 0.5 - startT) / span, 0.0, 1.0);
                        let depthTint = mix(vec3<f32>(0.55, 0.75, 1.0), vec3<f32>(1.0, 0.58, 0.12), depthT);
                        let emission = sampleColor * depthTint;
                        let alpha = 1.0 - exp(-density * stepSize * 8.5);
                        volumeColor += transmittance * emission * alpha;
                        transmittance *= (1.0 - alpha * 0.9);
                    } else {
                        transmittance *= 0.995;
                    }
                    t += stepSize;
                }
                volumeAlpha = clamp(1.0 - transmittance, 0.0, 1.0);
            }
        }

        let blended = input.activity; // Composite from compute shader
        let aiRaw = input.signal;     // Raw AI from aiTensor

        // Bichromatic shell: cyan base, magenta where AI dominates
        var mixedColor = mix(
            vec3<f32>(0.0, 0.85, 1.0) * blended,
            vec3<f32>(1.0, 0.0, 0.85) * aiRaw,
            uniforms.aiInfluence
        );

        // Resonance burst: white-gold where human and AI align
        let diff = abs(blended - aiRaw);
        let resonance = 1.0 - smoothstep(0.0, uniforms.resonanceThreshold, diff);
        let overlayBlend = 4.0 * uniforms.aiInfluence * (1.0 - uniforms.aiInfluence);
        mixedColor += vec3<f32>(1.0, 0.92, 0.55) * resonance * blended * 2.5 * overlayBlend;

        // Divergence noise: violet chaos where they differ
        let divergence = smoothstep(uniforms.resonanceThreshold * 2.0, uniforms.resonanceThreshold * 5.0, diff);
        let noise = hashNoise3(input.worldPos * 4.0 + vec3<f32>(uniforms.time * 0.6));
        mixedColor += vec3<f32>(0.7, 0.15, 0.9) * divergence * noise * 0.4;

        // Blend shell over volumetric background
        mixedColor = mix(volumeColor, mixedColor, 0.55 + rim * 0.3);
        let rimAlpha = smoothstep(0.5, 1.0, rim);
        var glassAlpha = 0.04 + rimAlpha * 0.22;
        var maxAlpha = 0.55;
        if (input.cortex.x > 0.5) {
            // [Anatomy] The layers glow with activity alone. A faint light of the
            // layer's own colour keeps the folds of a real cortex in sight at rest.
            let facing = smoothstep(-0.1, 0.2, dot(normal, viewDir));
            let layerColor = mix(vec3<f32>(0.0, 0.85, 1.0), vec3<f32>(1.0, 0.0, 0.85), uniforms.aiInfluence);
            mixedColor += layerColor * facing * (0.06 + 0.3 * NdotV * NdotV);
            glassAlpha = mix(0.02, 0.42 + rimAlpha * 0.22, facing);
            maxAlpha = 0.7;
        }
        let finalAlpha = clamp(glassAlpha + blended * 0.18 + volumeAlpha * 0.25, 0.0, maxAlpha);

        let avatarGain = select(1.0, 0.18 + uniforms.aiLayer * 0.82, uniforms.aiInfluence > 0.5);
        return vec4<f32>(mixedColor * avatarGain, finalAlpha * avatarGain);
    }

    // [Neuro-Weaver] Style 3.0: Translucent Heatmap Shell
    // Volume raymarch through the tensor so the interior reads as a true thermal body
    if (uniforms.style >= 3.0) {
        // [Clipmap] March in model space — the field's own space — so the
        // volume turns with the shell (marching in world space sampled a volume
        // that stayed put while the brain rotated) and so the fine brick, which
        // is placed in model space, lines up. The single-brain model matrix is
        // a pure rotation, so its inverse is its transpose; the world-space
        // slice plane comes along by the same rotation.
        let invRotation = transpose(mat3x3<f32>(uniforms.modelMatrix[0].xyz, uniforms.modelMatrix[1].xyz, uniforms.modelMatrix[2].xyz));
        let rayOrigin = invRotation * vec3<f32>(0.0, 0.0, uniforms.zoom);
        let rayDir = normalize(input.modelPos - rayOrigin);
        let bounds = raySphereBounds(rayOrigin, rayDir, BRAIN_RANGE);

        if (bounds.y <= bounds.x) {
            discard;
        }

        let volume = raymarchHeatmapVolume(rayOrigin, rayDir, bounds.x, bounds.y, invRotation * uniforms.slicePlane.xyz, uniforms.slicePlane.w, uniforms.time);
        let shellTint = getHeatmapColor(pow(input.activity, 0.9));
        let rimBoost = smoothstep(0.4, 1.0, rim) * 0.22;
        let shellBurst = smoothstep(0.68, 0.98, input.activity) * 0.18;
        let mixedColor = mix(volume.rgb, shellTint + vec3<f32>(1.0, 0.88, 0.5) * shellBurst, 0.12 + rimBoost);
        let alpha = clamp(volume.a + 0.08 + rimBoost + shellBurst * 0.15, 0.0, 0.94);
        return vec4<f32>(mixedColor, alpha);
    }

    // [Neuro-Weaver] Frosted-glass skin for modes 0 (Organic) and 1 (Cyber), and
    // for a loaded cortex around the tracts of mode 2 (Connectome)
    // Low base alpha + rim silhouette + activity punch-through = see-through glass effect
    let rimAlpha = smoothstep(0.5, 1.0, rim);
    var glassAlpha = 0.04 + rimAlpha * 0.22;
    var maxAlpha = 0.35;
    if (input.cortex.x > 0.5) {
        // [Anatomy] A real cortex is many folds deep. What faces the viewer is
        // denser than the plain shell, so its folds read; what faces away is
        // fainter, or it would blur them. Around the tracts it stays thin.
        let facing = smoothstep(-0.1, 0.2, dot(normal, viewDir));
        let density = select(0.42, 0.1, uniforms.style >= 2.0);
        glassAlpha = mix(0.02, density + rimAlpha * 0.22, facing);
        maxAlpha = 0.7;
    }
    // [Clipmap] Per-fragment activity from the fine brick where it exists — the
    // vertex-interpolated coarse value is one sample per ~0.09 world units.
    let activity = detailedFieldValue(input.modelPos, input.activity);
    let activityAlpha = activity * 0.18;
    // [Clipmap Phase C] Inside the cortical patch's footprint the patch draws
    // the cortex; the global mesh fades out under it.
    let finalAlpha = clamp(glassAlpha + activityAlpha, 0.0, maxAlpha) * (1.0 - patchFootprint(input.modelPos));

    // [Phase 2] Dynamic Lighting Control
    let NdotL = max(0.0, dot(input.normal, normalize(uniforms.lightDir)));
    let diffuse = vec3<f32>(1.0) * NdotL * uniforms.dirIntensity;
    let ambient = vec3<f32>(1.0) * uniforms.ambientLight;

    var col = input.color * (ambient + diffuse);
    col += vec3<f32>(0.8) * rimAlpha;

    // Activity glow punches through glass where brain is active
    let activityGlowColor = vec3<f32>(0.5, 0.8, 1.0);
    let mixFactor = clamp(activity * 1.5 * rimAlpha, 0.0, 1.0);
    col = mix(col, activityGlowColor, mixFactor);

    // Apply volumetric fog based on fragment depth
    let cameraPos = vec3<f32>(0.0, 0.0, uniforms.zoom);
    let depth = length(input.worldPos - cameraPos);
    let fogFactor = exp(-uniforms.fogDensity * depth * 0.5);
    let fogColor = vec3<f32>(0.02, 0.02, 0.05); // Deep space background color
    col = mix(fogColor, col, clamp(fogFactor, 0.0, 1.0));

    return vec4<f32>(col, clamp(finalAlpha, 0.0, 1.0));
}
`;

/** [Anatomy] Depth of a loaded cortex, before its colour: a folded surface shows its nearest layer only. */
export const cortexDepthFragmentShader = `
${UNIFORMS_STRUCT_WGSL}
@group(0) @binding(0) var<uniform> uniforms: Uniforms;

struct FragmentInput {
    @location(4) clipDist: f32,
    @location(6) distToCenter: f32,
    @location(7) modelPos: vec3<f32>,
}

@fragment
fn main(input: FragmentInput) {
${SURFACE_CUTS}}
`;
