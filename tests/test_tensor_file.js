// tests/test_tensor_file.js
// Tensor imports (src/tensor-file.js): good files load, and every malformed one
// is refused with a message meant for the person who chose it.
import assert from 'node:assert/strict';
import test from 'node:test';
import { readBinTensor, readCsvValues, readNpyTensor, readRegionSeries, splitFrames } from '../src/tensor-file.js';
import { userFacingMessage } from '../src/ui/toast.js';
import { DEFAULT_VOXEL_DIM, fitField, voxelCountFor } from '../src/voxel-dim.js';
import { TensorPlayer } from '../src/tensor-player.js';

const COUNT = voxelCountFor(DEFAULT_VOXEL_DIM);
const file = (name, ...parts) => /** @type {any} */ (new File(parts, name));

/** @param {{ descr?: string, shape?: string, fortran?: boolean, data?: ArrayBufferView, version?: number, header?: string }} o */
function npy({ descr = '<f4', shape = '(4,)', fortran = false, data = new Float32Array([1, 2, 3, 4]), version = 1, header }) {
    const text = header ?? `{'descr': '${descr}', 'fortran_order': ${fortran ? 'True' : 'False'}, 'shape': ${shape}, }`;
    const wide = version >= 2;
    const head = new Uint8Array(wide ? 12 : 10);
    head.set([0x93, 0x4e, 0x55, 0x4d, 0x50, 0x59, version, 0]);
    const view = new DataView(head.buffer);
    if (wide) view.setUint32(8, text.length, true); else view.setUint16(8, text.length, true);
    return file('t.npy', head, text, data);
}

/** The promise rejects with a message the toast would show verbatim. */
async function refuses(promise, pattern) {
    const error = await promise.then(() => assert.fail(`should have been refused (${pattern})`), (e) => e);
    assert.match(userFacingMessage(error, 'FALLBACK'), pattern);
}

// .npy
assert.deepEqual([...await readNpyTensor(npy({}))], [1, 2, 3, 4]);
assert.deepEqual([...await readNpyTensor(npy({ version: 2 }))], [1, 2, 3, 4], 'version 2 has a 4-byte header length');
assert.deepEqual([...await readNpyTensor(npy({ descr: '<f8', data: new Float64Array([1, 2, 3, 4]) }))], [1, 2, 3, 4]);
await refuses(readNpyTensor(file('t.npy', '')), /is empty/);
await refuses(readNpyTensor(file('t.npy', 'hello world, not numpy')), /not a valid \.npy/);
await refuses(readNpyTensor(file('t.npy', new Uint8Array([0x93, 0x4e, 0x55, 0x4d, 0x50, 0x59, 1]))), /truncated/);
await refuses(readNpyTensor(npy({ shape: '(9,)' })), /truncated/);
await refuses(readNpyTensor(npy({ shape: '(0,)' })), /no values/);
await refuses(readNpyTensor(npy({ descr: '<i8' })), /float32/);
await refuses(readNpyTensor(npy({ shape: '(2, 2)', fortran: true })), /Fortran/);
await refuses(readNpyTensor(npy({ header: '{}' })), /damaged/);
await refuses(readNpyTensor(npy({ data: new Float32Array([1, NaN, 3, 4]) })), /NaN/);

// .bin
assert.equal((await readBinTensor(file('t.bin', new Float32Array(8)))).length, 8);
await refuses(readBinTensor(file('t.bin', new Uint8Array(7))), /whole number of 4-byte/);
await refuses(readBinTensor(file('t.bin', new Float32Array([Infinity]))), /infinite/);

// .csv of plain values; one very long line must not overflow the stack
assert.deepEqual([...await readCsvValues(file('t.csv', 'a,b\n1,2\r\n3,4\n'))], [1, 2, 3, 4]);
assert.equal((await readCsvValues(file('t.csv', new Array(300_000).fill('1').join(',')))).length, 300_000);
await refuses(readCsvValues(file('t.csv', 'a,b\nc,d')), /no numbers/);

// Frames
assert.equal(splitFrames(new Float32Array(COUNT * 2), DEFAULT_VOXEL_DIM, 't.bin').length, 2);
await refuses((async () => splitFrames(new Float32Array(COUNT + 1), DEFAULT_VOXEL_DIM, 't.bin'))(), /whole number of/);

// Region series
const series = (text) => readRegionSeries(file('s.csv', text), 30, DEFAULT_VOXEL_DIM);
assert.deepEqual(await series('time,frontal\n0,0.1\n1,0.9\n'), [{ time: 0, frontal: 0.1 }, { time: 1, frontal: 0.9 }]);
await refuses(series('foo,bar\n1,2\n3,4'), /"time" column/);
await refuses(series('time,frontal\n0,1'), /at least 2/);
await refuses(series('time,frontal\n0,1\n1,oops'), /line 3: "frontal"/);
await refuses(series('time,frontal\n0,1\n1'), /line 3: "frontal"/);
await refuses(series('time,frontal\n5,1\n1,1'), /increase/);
await refuses(series('time,frontal\n0,1\n1e9,1'), /longest series/);

// Loaded frames survive a resolution change.
await test('Loaded frames survive a resolution change', async () => {
    const shown = [];
    const renderer = { voxelDim: DEFAULT_VOXEL_DIM, tensorPlaybackMode: true, setVoxelData: (f) => shown.push(f.length) };
    const player = new TensorPlayer(/** @type {any} */ (renderer));
    player.loadFrames([new Float32Array(COUNT).fill(0.5)]);
    player.seek(0);
    renderer.voxelDim = 48;
    player.seek(0);
    assert.deepEqual(shown, [COUNT, voxelCountFor(48)]);
    const odd = new Float32Array(7);
    assert.equal(fitField(odd, 48), odd, 'a size that fits no grid is left for the caller to refuse');
});
