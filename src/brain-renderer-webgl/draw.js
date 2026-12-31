// @ts-check
import { Mat4 } from '../math-utils.js';
import { frameEase } from '../sim-clock.js';
import { avatarLocalMatrices, isMultiBrainActive } from '../multi-brain-layout.js';

const IDENTITY = new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);

/** @param {import('./types.js').WebGLRendererClass} Klass */
export function applyDrawMethods(Klass) {
    Object.assign(Klass.prototype, /** @satisfies {import('./types.js').WebGLMixin} */ ({
        updateCameraState() {
            this.syncAutoFrame();
            const ease = frameEase(0.1, this.frameSeconds);
            this.rotation.x += (this.targetRotation.x - this.rotation.x) * ease;
            this.rotation.y += (this.targetRotation.y - this.rotation.y) * ease;
            this.zoom += (this.targetZoom - this.zoom) * ease;
            this.fov += (this.targetFov - this.fov) * ease;
            this.camera.zoom = this.zoom;
        },

        updateMatrices() {
            this.updateCameraState();
            const aspect = Math.max(1, this.canvas.width) / Math.max(1, this.canvas.height);
            const projection = Mat4.perspective(this.fov, aspect, 0.1, 100.0);
            const view = Mat4.lookAt([0, 0, this.zoom], [0, 0, 0], [0, 1, 0]);
            let shakeX = 0.0;
            let shakeY = 0.0;
            if (this.params.shake > 0.001) {
                shakeX = (Math.random() - 0.5) * this.params.shake;
                shakeY = (Math.random() - 0.5) * this.params.shake;
            }
            const model = Mat4.multiply(Mat4.rotateX(this.rotation.x + shakeX), Mat4.rotateY(this.rotation.y + shakeY));
            // Kept for the lit mesh shader (normals and the view vector in world space).
            this.modelMatrix = model;
            const pv = Mat4.multiply(view, projection);
            return Mat4.multiply(model, pv);
        },

        /**
         * Mesh-program uniforms shared by every draw. `lit` turns on the
         * Organic shading (the cortex); fibers, bridges and wireframe stay flat.
         * @param {Float32Array|number[]} mvp
         * @param {boolean} lit
         */
        setMeshUniforms(mvp, lit) {
            const gl = this.gl;
            const prog = this.meshProgram;
            gl.useProgram(prog);
            gl.uniformMatrix4fv(gl.getUniformLocation(prog, 'uMvp'), false, mvp);
            gl.uniform1f(gl.getUniformLocation(prog, 'uPointSize'), 1.0);
            gl.uniform1f(gl.getUniformLocation(prog, 'uLit'), lit ? 1.0 : 0.0);
            if (!lit) return;
            const p = this.params;
            gl.uniformMatrix4fv(gl.getUniformLocation(prog, 'uModel'), false, this.modelMatrix ?? IDENTITY);
            const lx = p.lightDirX ?? 1.0, ly = p.lightDirY ?? 1.0, lz = p.lightDirZ ?? 1.0;
            const len = Math.hypot(lx, ly, lz) || 1;
            gl.uniform3f(gl.getUniformLocation(prog, 'uLightDir'), lx / len, ly / len, lz / len);
            gl.uniform1f(gl.getUniformLocation(prog, 'uAmbient'), p.ambientLight ?? 0.2);
            gl.uniform1f(gl.getUniformLocation(prog, 'uDirIntensity'), p.dirIntensity ?? 0.8);
            gl.uniform3f(gl.getUniformLocation(prog, 'uCameraPos'), 0, 0, this.zoom);
        },

        drawMesh(mvp, wireframe = false, vao = null) {
            const gl = this.gl;
            this.setMeshUniforms(mvp, !wireframe);
            gl.bindVertexArray(vao || (wireframe ? this.wireVao : this.meshVao));
            if (this.cortexMesh && !wireframe) {
                // As on WebGPU (drawSurface()): depth first, so overlapping folds do not blend in file order.
                gl.colorMask(false, false, false, false);
                gl.enable(gl.POLYGON_OFFSET_FILL);
                gl.polygonOffset(0, 16);
                gl.drawElements(gl.TRIANGLES, this.baseIndices.length, gl.UNSIGNED_INT, 0);
                gl.disable(gl.POLYGON_OFFSET_FILL);
                gl.colorMask(true, true, true, true);
            }
            gl.drawElements(wireframe ? gl.LINES : gl.TRIANGLES, wireframe ? this.wireIndexCount : this.baseIndices.length, gl.UNSIGNED_INT, 0);
        },

        drawBridges(mvp) {
            if (!this.bridgeVertexCount) return;
            const gl = this.gl;
            this.setMeshUniforms(mvp, false);
            gl.bindVertexArray(this.bridgeVao);
            gl.drawArrays(gl.LINES, 0, this.bridgeVertexCount);
        },

        drawFibers(mvp) {
            const gl = this.gl;
            this.setMeshUniforms(mvp, false);
            gl.bindVertexArray(this.fiberVao);
            gl.lineWidth(1);
            gl.drawArrays(gl.LINES, 0, this.baseFiberVertices.length / 3);
        },

        drawPoints(mvp, vao, count) {
            const gl = this.gl;
            gl.useProgram(this.pointProgram);
            const uMvp = gl.getUniformLocation(this.pointProgram, 'uMvp');
            gl.uniformMatrix4fv(uMvp, false, mvp);
            // An XR view has the headset's own framebuffer, not the canvas's.
            gl.uniform1f(gl.getUniformLocation(this.pointProgram, 'uPixelRatio'), this.xrPresenting ? 1.0 : this.getRenderScaleState().pixelRatio);
            gl.bindVertexArray(vao);
            gl.drawArrays(gl.POINTS, 0, count);
        },

        drawScene(mvp) {
            const isolate = this.debugOptions.isolate || 'all';
            const style = this.params.style || 0;
            const shouldDrawMesh = isolate === 'all' || isolate === 'mesh';
            const shouldDrawFibers = isolate === 'all' || isolate === 'fibers';
            const shouldDrawTensor = isolate === 'all' || isolate === 'tensor';

            if (isMultiBrainActive(this.params)) {
                const local = avatarLocalMatrices();
                const avatarA = Mat4.multiply(local.avatarA, mvp);
                const partner = Mat4.multiply(local.partner, mvp);
                const interiorCount = Math.floor((this.baseSomaInstances.length / 9) * 0.45);
                if (shouldDrawFibers) {
                    this.drawFibers(avatarA);
                    this.drawFibers(partner);
                    this.drawPoints(avatarA, this.somaVao, interiorCount);
                    this.drawPoints(partner, this.somaVao, interiorCount);
                }
                if (shouldDrawMesh) {
                    this.drawMesh(avatarA, false, this.meshVao);
                    this.drawMesh(partner, false, this.partnerMeshVao);
                }
                this.drawBridges(mvp);
                this.drawImmuneParticles(mvp);
                const single = this.baseIndices.length + this.baseFiberVertices.length / 3 + this.baseSomaInstances.length / 9;
                const dual = this.baseIndices.length * 2 + (this.baseFiberVertices.length / 3) * 2 + interiorCount * 2 + this.bridgeVertexCount;
                this.synaptixPerformance = { ...this.synaptixPerformance, singleWorkUnits: single, dualWorkUnits: dual, workRatio: dual / Math.max(1, single) };
                return;
            }
            if (shouldDrawTensor && (style >= 3.0 || this.debugOptions.tensorField)) {
                // A glow overlay: test depth, never write it, so the field's
                // points cannot punch holes in the mesh drawn after them.
                this.gl.depthMask(false);
                this.drawPoints(mvp, this.tensorVao, this.voxelCount);
                this.gl.depthMask(true);
            }
            if (shouldDrawFibers && (style >= 2.0 || style >= 4.0 || isolate === 'fibers')) {
                this.drawFibers(mvp);
                this.drawPoints(mvp, this.somaVao, this.baseSomaInstances.length / 9);
            }
            // Heatmap shows the field's points alone, or over a loaded cortex.
            if (shouldDrawMesh && (style < 3.0 || style >= 4.0 || this.cortexMesh || isolate === 'mesh')) {
                const wireframe = this.debugOptions.wireframe || style === 1.0;
                this.drawMesh(mvp, wireframe);
            }
            this.drawImmuneParticles(mvp);
        },

        drawImmuneParticles(mvp) {
            if (!this.immuneDrawCount) return;
            this.drawPoints(mvp, this.immuneVao, this.immuneDrawCount);
        },

        getSynaptiXPerformanceStats() {
            return { ...this.synaptixPerformance };
        },

        async benchmarkSynaptiX({ warmupFrames = 20, sampleFrames = 60 } = {}) {
            const measure = async (dual) => {
                this.setParams({ dualAvatarEnabled: dual, style: 4.0 });
                for (let i = 0; i < warmupFrames; i++) await new Promise(requestAnimationFrame);
                const samples = [];
                let previous = performance.now();
                for (let i = 0; i < sampleFrames; i++) {
                    await new Promise(requestAnimationFrame);
                    const now = performance.now();
                    samples.push(now - previous);
                    previous = now;
                }
                samples.sort((a, b) => a - b);
                return samples[Math.floor(samples.length / 2)] || 0;
            };
            const singleMedianMs = await measure(false);
            const dualMedianMs = await measure(true);
            const result = { singleMedianMs, dualMedianMs, frameTimeRatio: dualMedianMs / Math.max(0.001, singleMedianMs) };
            this.synaptixPerformance = { ...this.synaptixPerformance, ...result };
            return result;
        },
    }));
}
