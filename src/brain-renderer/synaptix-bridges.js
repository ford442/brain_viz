// @ts-check
import { synaptixBridgeVertexShader, synaptixBridgeFragmentShader } from '../shaders/synaptix-bridge.js';
import { BRIDGE_MAX_VERTICES, forEachBridgeVertex } from '../multi-brain-layout.js';
import { createCheckedPipeline } from './shader-diagnostics.js';

const MAX_VERTICES = BRIDGE_MAX_VERTICES;

export function applySynaptiXBridgeMethods(Target) {
    /**
     * Bridge vertex buffer and bind group. The pipeline is the lazily-built
     * 'synaptix' group (buildSynaptiXPipelines(), pipelines.js), compiled on
     * the first multi-brain frame.
     */
    Target.prototype.initSynaptiXBridges = function() {
        this.synaptixBridgeData = new Float32Array(MAX_VERTICES * 6);
        this.synaptixBridgeBuffer = this.device.createBuffer({
            size: this.synaptixBridgeData.byteLength,
            usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST,
        });
        this.synaptixBridgeBindGroupLayout = this.device.createBindGroupLayout({
            label: 'synaptix-bridges',
            entries: [{ binding: 0, visibility: GPUShaderStage.VERTEX, buffer: { type: 'uniform' } }],
        });
        this.synaptixBridgeBindGroup = this.device.createBindGroup({
            layout: this.synaptixBridgeBindGroupLayout,
            entries: [{ binding: 0, resource: { buffer: this.uniformBuffer } }],
        });
        this.synaptixBridgeVertexCount = 0;
    };

    /** Group 'synaptix': the two-cortex bridge lines. */
    Target.prototype.buildSynaptiXPipelines = async function() {
        const format = this.sceneFormat;
        const [vsModule, fsModule] = await Promise.all([
            this.shaderModule('synaptix-bridge.js:synaptixBridgeVertexShader', synaptixBridgeVertexShader),
            this.shaderModule('synaptix-bridge.js:synaptixBridgeFragmentShader', synaptixBridgeFragmentShader),
        ]);
        const synaptixBridgePipeline = await createCheckedPipeline(this.device, 'render', 'synaptix-bridges', () => ({
            layout: this.device.createPipelineLayout({ bindGroupLayouts: [this.synaptixBridgeBindGroupLayout] }),
            vertex: {
                module: vsModule,
                entryPoint: 'main',
                buffers: [{
                    arrayStride: 24,
                    attributes: [
                        { shaderLocation: 0, offset: 0, format: 'float32x3' },
                        { shaderLocation: 1, offset: 12, format: 'float32x3' },
                    ],
                }],
            },
            fragment: {
                module: fsModule,
                entryPoint: 'main',
                targets: [{
                    format,
                    blend: {
                        color: { srcFactor: 'src-alpha', dstFactor: 'one', operation: 'add' },
                        alpha: { srcFactor: 'one', dstFactor: 'one', operation: 'add' },
                    },
                }],
            },
            primitive: { topology: 'line-list' },
            depthStencil: { depthWriteEnabled: false, depthCompare: 'less', format: 'depth32float' },
        }));
        return { synaptixBridgePipeline };
    };

    Target.prototype.updateSynaptiXBridges = function() {
        if (!this.synaptixBridgeData || !this.synaptixBridgeBuffer) return;
        const data = this.synaptixBridgeData;
        let offset = 0;
        const vertex = forEachBridgeVertex(this.synaptixCouplingState, performance.now(), (position, color) => {
            data.set(position, offset);
            data.set(color, offset + 3);
            offset += 6;
        });
        this.synaptixBridgeVertexCount = vertex;
        this.device.queue.writeBuffer(this.synaptixBridgeBuffer, 0, this.synaptixBridgeData, 0, vertex * 6);
    };
}

