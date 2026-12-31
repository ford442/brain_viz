// tests/test_anatomy_worker.js
// The import worker's protocol, client and host together without a real Worker:
// what a file is, one worker per import, cancelling, frames, and failures.

import assert from 'node:assert/strict';
import test from 'node:test';

import { importAnatomyFile } from '../src/anatomy/import-client.js';
import { createImportHost } from '../src/anatomy/import-host.js';
import { userFacingMessage } from '../src/ui/toast.js';
import { voxelCountFor } from '../src/voxel-dim.js';
import { cortexGlb, makeCortex } from './cortex-builder.js';
import { fakeWorker } from './fake-import-worker.js';
import { asFile, asGzip, buildNifti, mniGrid } from './nifti-builder.js';

const run = (file, settings = {}) => {
    const worker = fakeWorker();
    return { worker, ...importAnatomyFile(file, { ...settings, spawn: () => /** @type {any} */ (worker) }) };
};

const grid = mniGrid(6);
const labels = asGzip(buildNifti({ ...grid, value: (_, mm) => (mm[1] > 20 ? 1 : mm[1] < -60 ? 2 : 0) }), 'atlas.nii.gz');
const bold = asFile(buildNifti({ dims: [...grid.dims, 6], affine: grid.affine, type: 'int16', value: ([, , , t], mm) => (Math.hypot(mm[0], mm[1] + 18, mm[2]) < 60 ? 1000 + (mm[1] > 20 ? t * 20 : 0) : 0) }), 'bold.nii');
const table = asFile(new TextEncoder().encode('index\tname\n1\tFrontal pole\n2\tOccipital pole\n'), 'atlas.tsv');

await test('Each kind of file reaches its own parser, and the worker ends with the import', async () => {
    const shares = [];
    const parcellation = run(labels, { table, onProgress: (share) => shares.push(share) });
    const { result, source } = await parcellation.finished;
    assert.deepEqual([result.kind, result.regions.map((r) => r.name), source], ['parcellation', ['Unlabelled', 'Frontal pole', 'Occipital pole'], null]);
    assert.ok(parcellation.worker.terminated);
    assert.ok(shares.length > 2 && shares.at(-1) === 1 && shares.every((s, i) => i === 0 || s > shares[i - 1]));

    const cortex = run(asFile(await cortexGlb(makeCortex(12), { exact: true }), 'renamed.bin'), { options: { maxTriangles: 100000 } });
    const mesh = (await cortex.finished).result;
    assert.equal(mesh.kind, 'cortex', 'recognised by its contents, not its name');
    assert.ok(mesh.positions instanceof Float32Array && mesh.parcellation.volumes[64].length === voxelCountFor(64));
    assert.ok(cortex.worker.terminated);
});

await test('A recording keeps its worker, streams frames from it, and ends it on close', async () => {
    const { finished, worker } = run(bold);
    const { result, source } = await finished;
    assert.equal(result.kind, 'recording');
    assert.equal(worker.terminated, false);
    assert.equal(source.sample(5, 32), null);
    for (let i = 0; i < 200 && !source.sample(5, 32); i++) await new Promise((resolve) => { setTimeout(resolve, 5); });
    const field = source.sample(5, 32);
    assert.equal(field.length, voxelCountFor(32));
    assert.ok(field.some((v) => v > 0));
    source.close();
    assert.ok(worker.terminated);
});

await test('A frame that is cancelled is not answered; the next one is', async () => {
    const answers = [];
    const host = createImportHost((message) => answers.push(message));
    await host.handle({ type: 'import', file: bold });
    const ask = (id, frame) => host.handle({ type: 'frame', id, frame, dim: 32, normalisation: 'change' });
    const first = ask(1, 5), second = ask(2, 3);
    host.handle({ type: 'cancel', id: 1 });
    await Promise.all([first, second]);
    assert.deepEqual(answers.filter((m) => m.type !== 'progress').map((m) => [m.type, m.id]), [['done', undefined], ['frame', 2]]);
});

await test('Rejections arrive with their text, and end the worker', async () => {
    const cases = [
        [asFile(new TextEncoder().encode('hello'), 'notes.docx'), /not a file this panel can read/],
        [asFile(new TextEncoder().encode('{}'), 'brain.gltf'), /one \.glb file/],
        [asFile(new TextEncoder().encode('<xml>'), 'lh.pial.surf.gii'), /GIFTI/],
        [asFile(new Uint8Array(0), 'empty.nii'), /is empty/],
        [asFile(new Uint8Array(2000).fill(7), 'junk.nii'), /not a NIfTI file/],
    ];
    for (const [file, pattern] of cases) {
        const { finished, worker } = run(file);
        await assert.rejects(finished, (error) => {
            assert.match(error.message, pattern);
            assert.equal(userFacingMessage(error, 'fallback'), error.message);
            return true;
        });
        assert.ok(worker.terminated);
    }
});

await test('Running out of memory and unexpected errors get a designed message', async () => {
    const failing = (error) => Object.assign(asFile(new Uint8Array(1000), 'big.nii'), { slice: () => { throw error; } });
    const answers = [];
    const host = createImportHost((message) => answers.push(message));
    await host.handle({ type: 'import', file: failing(new RangeError('Array buffer allocation failed')) });
    assert.match(answers.at(-1).message, /more memory than the browser can give/);
    await host.handle({ type: 'import', file: failing(new TypeError('x is not a function')) });
    assert.equal(answers.at(-1).expected, false);

    const { finished, worker } = run(labels);
    worker.onerror({});
    await assert.rejects(finished, /stopped unexpectedly/);
    assert.ok(worker.terminated);
});

await test('Cancelling ends the worker at once', async () => {
    const { finished, worker, cancel } = run(labels);
    cancel();
    await assert.rejects(finished, { name: 'AbortError' });
    assert.ok(worker.terminated);
});
