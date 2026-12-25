// GLSL sources for the WebGL fallback renderer (src/brain-renderer-webgl.js)

// [UI] The mesh program draws the cortex lit, and fibers/bridges/wireframe
// unlit (uLit = 0; those VAOs leave the normal attribute disabled, so it reads
// as zero). Lighting is the Lighting tab's ambient + one directional light,
// plus a Fresnel rim so the silhouette reads as a solid with depth; the WebGPU
// mesh shader (src/shaders/mesh.js) is the look it approximates.
export const meshVertexSource = `#version 300 es
precision highp float;
layout(location = 0) in vec3 aPosition;
layout(location = 1) in vec3 aColor;
layout(location = 2) in vec3 aNormal;
uniform mat4 uMvp;
uniform mat4 uModel;
uniform float uPointSize;
out vec3 vColor;
out vec3 vNormal;
out vec3 vWorldPos;
void main() {
    gl_Position = uMvp * vec4(aPosition, 1.0);
    gl_PointSize = uPointSize;
    vColor = aColor;
    vNormal = mat3(uModel) * aNormal;
    vWorldPos = (uModel * vec4(aPosition, 1.0)).xyz;
}
`;

export const meshFragmentSource = `#version 300 es
precision highp float;
in vec3 vColor;
in vec3 vNormal;
in vec3 vWorldPos;
uniform float uLit;
uniform vec3 uLightDir;
uniform float uAmbient;
uniform float uDirIntensity;
uniform vec3 uCameraPos;
out vec4 outColor;
void main() {
    if (uLit < 0.5 || dot(vNormal, vNormal) < 1e-6) {
        outColor = vec4(vColor, 1.0);
        return;
    }
    vec3 n = normalize(vNormal);
    vec3 v = normalize(uCameraPos - vWorldPos);
    if (dot(n, v) < 0.0) n = -n;
    vec3 l = normalize(uLightDir);
    float diffuse = max(dot(n, l), 0.0);
    // Wrapped half-Lambert fill so the unlit side keeps its folds.
    float fill = 0.5 * (dot(n, -l) * 0.5 + 0.5);
    vec3 h = normalize(l + v);
    float spec = pow(max(dot(n, h), 0.0), 24.0) * 0.12;
    float rim = pow(1.0 - max(dot(n, v), 0.0), 3.0);
    vec3 base = vColor * (uAmbient + uDirIntensity * diffuse + 0.25 * fill);
    vec3 color = base + vec3(spec) + rim * vec3(0.0, 0.9, 0.9) * 0.55;
    outColor = vec4(color, 1.0);
}
`;

export const pointVertexSource = `#version 300 es
precision highp float;
layout(location = 0) in vec3 aPosition;
layout(location = 1) in vec4 aColorSize;
uniform mat4 uMvp;
uniform float uPixelRatio; // aColorSize.w is in CSS pixels
out vec4 vColorSize;
void main() {
    // [UI] A size of 0 means "inactive": cull it. It used to be drawn at the
    // 1.5 px minimum, alpha 0 but still writing depth — the 32³ lattice of
    // inactive voxels punched a dotted moiré grid into the Organic mesh.
    if (aColorSize.w <= 0.0) {
        gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
        gl_PointSize = 0.0;
        vColorSize = vec4(0.0);
        return;
    }
    gl_Position = uMvp * vec4(aPosition, 1.0);
    gl_PointSize = max(1.5, aColorSize.w) * uPixelRatio;
    vColorSize = aColorSize;
}
`;

export const pointFragmentSource = `#version 300 es
precision highp float;
in vec4 vColorSize;
out vec4 outColor;
void main() {
    vec2 uv = gl_PointCoord * 2.0 - 1.0;
    float d = dot(uv, uv);
    if (d > 1.0 || vColorSize.w <= 0.0) {
        discard;
    }
    float glow = smoothstep(1.0, 0.0, d);
    outColor = vec4(vColorSize.rgb * glow, vColorSize.a * glow);
}
`;
