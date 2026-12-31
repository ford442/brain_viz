// tests/test_anatomy_recording.js
// Playing a 4D NIfTI: the mask, the scaling, blending in time, streaming a few
// frames at a time, and following the routine's clock.

import assert from 'node:assert/strict';
import test from 'node:test';

import { NiftiRecording } from '../src/anatomy/recording.js';
import { RecordingSource } from '../src/anatomy/recording-source.js';
import { engineToVoxel, mniToEngine } from '../src/anatomy/space.js';
import { NiftiFrames, readNiftiHeader } from '../src/anatomy/nifti.js';
import { RecordingPlayback } from '../src/anatomy/recording-playback.js';
import { TensorPlayer } from '../src/tensor-player.js';
import { voxelCountFor } from '../src/voxel-dim.js';
import { asFile, asGzip, buildNifti, mniGrid } from './nifti-builder.js';

const SPOT = [-50, -20, 10];
const inHead = (mm) => Math.hypot(mm[0] / 65, (mm[1] + 18) / 85, (mm[2] - 8) / 65) < 1;
const inSpot = (mm) => Math.hypot(...mm.map((v, i) => v - SPOT[i])) < 15;
const FRAMES = 12;
const grid = mniGrid(6, 'LAS');
const spot = (dim) => engineToVoxel(...mniToEngine(...SPOT), dim);
const opposite = (dim) => engineToVoxel(...mniToEngine(-SPOT[0], SPOT[1], SPOT[2]), dim);

/** A raw scan: a bright head on dim air, and a spot on the left that rises by up to 5% half way through. */
const scan = ([, , , t], mm) => (inHead(mm) ? Math.round(10000 * (inSpot(mm) ? 1 + 0.05 * Math.max(0, 1 - Math.abs(t - 6) / 3) : 1)) : 40);
const scanBytes = buildNifti({ dims: [...grid.dims, FRAMES], affine: grid.affine, type: 'int16', value: scan, seconds: 2 });

for (const [kind, file] of [['.nii', asFile(scanBytes, 'bold.nii')], ['.nii.gz', asGzip(scanBytes, 'bold.nii.gz')]]) {
    await test(`A raw scan shows what changes, inside the brain, on the right side (${kind})`, async () => {
        const recording = await NiftiRecording.open(file);
        const info = recording.info();
        assert.equal(info.normalisation, 'change', 'a raw scan plays as change from the average');
        assert.deepEqual([info.frames, info.frameSeconds, info.report.warnings], [FRAMES, 2, []]);
        const at = async (t, dim) => recording.frame(t, dim, 'change');
        for (const dim of [32, 64]) {
            const peak = await at(6, dim), rest = await at(0, dim);
            assert.equal(peak.length, voxelCountFor(dim));
            assert.ok(peak[spot(dim)] > 0.6, `spot is ${peak[spot(dim)]}`);
            assert.ok(rest[spot(dim)] < 0.05 && peak[opposite(dim)] < 0.05, 'only the spot, only at its time');
            assert.equal(peak[0], 0, 'air is masked');
            assert.ok(peak.every((v) => v >= 0 && v <= 1));
        }
        // Backwards, which a gzip file has to start over for.
        const again = await at(6, 32);
        await at(1, 32);
        assert.deepEqual(await at(6, 32), again);
        recording.close();
    });
}

await test('A statistic plays as its own value, between percentiles of the mask', async () => {
    const value = ([, , , t], mm) => (inHead(mm) ? (inSpot(mm) ? 4 * (t / (FRAMES - 1)) - 1 : Math.sin(mm[0] + t)) : 0);
    const recording = await NiftiRecording.open(asFile(buildNifti({ dims: [...grid.dims, FRAMES], affine: grid.affine, type: 'float32', value, seconds: 1 }), 'z.nii'));
    assert.equal(recording.normalisation, 'level');
    const [low, high] = recording.range.level;
    assert.ok(low < 0 && high > low);
    const first = await recording.frame(0, 32, 'level'), last = await recording.frame(FRAMES - 1, 32, 'level');
    assert.ok(last[spot(32)] > first[spot(32)]);
});

await test('NaN outside the brain does not reach the field', async () => {
    const value = ([, , , t], mm) => (inHead(mm) ? 1 + t * (mm[2] > 0 ? 1 : 0.2) : NaN);
    const recording = await NiftiRecording.open(asFile(buildNifti({ dims: [...grid.dims, 4], affine: grid.affine, type: 'float32', value }), 'nan.nii'));
    for (let t = 0; t < 4; t++) assert.ok((await recording.frame(t, 32, recording.normalisation)).every(Number.isFinite));
});

await test('Recordings that cannot play are refused on opening', async () => {
    await assert.rejects(NiftiRecording.open(asFile(buildNifti({ ...grid, value: () => 1 }), 'one.nii')), /single volume/);
    await assert.rejects(NiftiRecording.open(asGzip(scanBytes.slice(0, scanBytes.length - 10), 'cut.nii.gz')), /is truncated/);
    await assert.rejects(NiftiRecording.open(asFile(scanBytes.slice(0, scanBytes.length - 10), 'cut.nii')), /is truncated/);
    await assert.rejects(NiftiRecording.open(asFile(buildNifti({ dims: [...grid.dims, 3], affine: grid.affine }), 'zero.nii')), /holds no signal/);
});

await test('A missing or absurd frame time is reported', async () => {
    const open = async (seconds, units) => (await NiftiRecording.open(asFile(buildNifti({ dims: [...grid.dims, 3], affine: grid.affine, type: 'int16', value: scan, seconds, units }), 't.nii'))).info();
    assert.equal((await open(2500, 2 | 16)).frameSeconds, 2.5, 'milliseconds');
    const missing = await open(0);
    assert.equal(missing.frameSeconds, 2);
    assert.match(missing.report.warnings[0], /2 s is assumed/);
    assert.equal((await open(2000)).frameSeconds, 2);
});

await test('Skipping to a far frame of a gzip file can be stopped, and the file is still readable', async () => {
    const file = asGzip(scanBytes, 'bold.nii.gz');
    const frames = new NiftiFrames(file, await readNiftiHeader(file));
    const abort = new AbortController();
    abort.abort();
    await assert.rejects(frames.read(11, abort.signal), { name: 'AbortError' });
    const middle = Array.from(await frames.read(5), Number).slice(4000, 4010);
    assert.deepEqual(middle, Array.from(await new NiftiFrames(asFile(scanBytes, 'bold.nii'), frames.header).read(5), Number).slice(4000, 4010));
});

// ---------------------------------------------------------------------------
// Streaming and the player
// ---------------------------------------------------------------------------
const settle = () => new Promise((resolve) => { setTimeout(resolve, 0); });

/** A source whose frame `t` is filled with the number t. */
function countingSource({ frames = 100, frameSeconds = 2 } = {}) {
    const asked = [];
    const source = new RecordingSource({ frames, frameSeconds, normalisation: 'level' }, async (frame, dim) => {
        asked.push(frame);
        return new Float32Array(voxelCountFor(dim)).fill(frame);
    });
    return { source, asked };
}

await test('The field between two time points is a blend of them', async () => {
    const { source } = countingSource();
    assert.equal(source.sample(5, 32), null, 'nothing has arrived yet');
    await settle();
    assert.equal(source.sample(5, 32)[0], 2.5);
    assert.equal(source.sample(4, 32)[7], 2);
    assert.equal(source.duration, 200);
});

await test('Only a few frames are held, however long the recording plays', async () => {
    const { source, asked } = countingSource({ frames: 5000 });
    for (let t = 0; t < 400; t += 0.5) {
        source.sample(t, 32);
        await settle();
        assert.ok(source.held.size <= 8);
    }
    assert.ok(asked.length < 210, `${asked.length} requests for 200 frames`);
    assert.deepEqual(asked, [...asked].sort((a, b) => a - b), 'asked for in order, so that gzip never starts over');
});

await test('Scrubbing drops the request it no longer needs, and a new resolution starts afresh', async () => {
    const signals = [];
    const source = new RecordingSource({ frames: 100, frameSeconds: 1, normalisation: 'level' }, (frame, dim, _, signal) => {
        signals.push([frame, signal]);
        return frame > 50 ? new Promise(() => { }) : Promise.resolve(new Float32Array(voxelCountFor(dim)));
    });
    source.sample(80, 32);
    source.sample(10, 32);
    assert.deepEqual(signals.map(([frame, signal]) => [frame, signal.aborted]), [[80, true], [10, false]]);
    await settle();
    assert.ok(source.sample(10, 32));
    assert.equal(source.sample(10, 48), null);
    await settle();
    assert.equal(source.sample(10, 48).length, voxelCountFor(48));
});

const NO_ROUTINE = { isPlaying: false, lastPauseTime: 0, currentTime: 0 };
function playerWith(source, clock = NO_ROUTINE) {
    const renderer = { voxelDim: 32, tensorPlaybackMode: false, shown: [], setVoxelData(field) { this.shown.push(field[0]); } };
    const player = new TensorPlayer(/** @type {any} */ (renderer));
    const recording = new RecordingPlayback(source, /** @type {any} */ (renderer), clock);
    player.loadRecording(recording);
    player.play();
    player.lastFrameTime = 0;
    return { renderer, player, recording };
}

await test('On its own, a recording runs in real time and loops', async () => {
    const { source } = countingSource({ frames: 5, frameSeconds: 1 });
    const { renderer, player, recording } = playerWith(source);
    assert.ok(renderer.tensorPlaybackMode);
    const seen = [];
    let now = 0;
    for (let i = 0; i < 80; i++) { player.update(now += 100); seen.push(recording.time); await settle(); }
    assert.ok(Math.max(...seen) < 5 && seen.some((v, i) => v < seen[i - 1]), 'it wraps');
    assert.ok(renderer.shown.some((v) => v > 1 && v < 2), 'values between frames are shown');
    player.stop();
    assert.equal(renderer.tensorPlaybackMode, false);
    assert.equal(recording.time, 0);
});

await test('The scrubber follows the routine clock: play, pause, scrub, stop', async () => {
    const { source } = countingSource({ frames: 100, frameSeconds: 1 });
    const clock = { isPlaying: false, lastPauseTime: 0, currentTime: 0 };
    const { player, recording } = playerWith(source, clock);
    let now = 0;
    const frame = async () => { player.update(now += 16); await settle(); };
    recording.time = 30;
    await frame();
    assert.ok(recording.time >= 30, 'no routine: its own clock');
    clock.isPlaying = true;
    clock.currentTime = 1;
    await frame();
    assert.equal(recording.time, 1, 'a routine takes it from the start');
    clock.currentTime = 12.5;
    await frame();
    assert.equal(recording.time, 12.5);
    // Paused routine, paused recording.
    clock.isPlaying = false;
    clock.lastPauseTime = 1;
    for (let i = 0; i < 5; i++) await frame();
    assert.equal(recording.time, 12.5);
    // Scrub: goes there, and keeps following from there.
    recording.seek(50);
    assert.equal(recording.time, 50);
    clock.isPlaying = true;
    clock.currentTime = 14.5;
    await frame();
    assert.equal(recording.time, 52);
    // Twice as fast, without a jump.
    player.setSpeed(2);
    await frame();
    assert.equal(recording.time, 52);
    clock.currentTime = 15.5;
    await frame();
    assert.equal(recording.time, 54);
    // The routine ends: the recording goes on from where it was.
    Object.assign(clock, { isPlaying: false, lastPauseTime: 0, currentTime: 0 });
    await frame();
    assert.ok(recording.time >= 54 && recording.time < 55);
});

await test('A scrub while paused shows the frame when it arrives', async () => {
    const { source } = countingSource({ frames: 100, frameSeconds: 1 });
    const { renderer, player, recording } = playerWith(source);
    player.pause();
    recording.seek(40);
    assert.deepEqual(renderer.shown, []);
    await settle();
    await settle();
    player.update(16);
    assert.deepEqual(renderer.shown, [40]);
    player.update(32);
    assert.equal(renderer.shown.length, 1, 'and then rests');
});

await test('Loading anything else lets go of the recording', async () => {
    const { source, asked } = countingSource();
    const { renderer, player, recording } = playerWith(source);
    player.loadFrames([new Float32Array(voxelCountFor(32))]);
    assert.equal(player.recording, null);
    assert.equal(renderer.tensorPlaybackMode, false);
    source.sample(10, 32);
    assert.deepEqual(asked, []);
});
