// tests/test_device_lost.js
// BrainRenderer.handleDeviceLost (src/brain-renderer/core-methods.js): a device the
// renderer itself retired (dispose()/reinitialize()) is not a loss, but ANY other loss —
// including reason 'destroyed' while the loop is not running yet — is. The old guard
// (`reason === 'destroyed' && !isRunning`) swallowed the latter, leaving a blank canvas
// and no error card.
import assert from 'node:assert/strict';
import { BrainRenderer } from '../src/brain-renderer.js';

const origWarn = console.warn;
console.warn = () => {};

/** A renderer shell with just the state handleDeviceLost touches. */
function shell({ running }) {
    const r = Object.create(BrainRenderer.prototype);
    r.isRunning = running;
    r.isContextLost = false;
    r.gpuTimer = null;
    r._retiredDevices = new WeakSet();
    r._pipelineGroups = new Map();
    r.onDeviceLost = null;
    return r;
}

try {
    // 1. Browser-initiated 'destroyed' before start() — must be reported.
    {
        const r = shell({ running: false });
        let seen = null;
        r.onDeviceLost = (info) => { seen = info; };
        const device = {};
        r.handleDeviceLost({ reason: 'destroyed', message: 'Device was destroyed.' }, device);
        assert.equal(r.isContextLost, true, 'a non-retired device loss marks the context lost');
        assert.equal(seen?.reason, 'destroyed', 'and reaches the app handler (the error card)');
    }
    // 2. A device dispose() retired — ignored, however the loop state looks.
    for (const running of [false, true]) {
        const r = shell({ running });
        let called = false;
        r.onDeviceLost = () => { called = true; };
        const device = {};
        r._retiredDevices.add(device);
        r.handleDeviceLost({ reason: 'destroyed' }, device);
        assert.equal(r.isContextLost, false, `retired device is not a loss (running=${running})`);
        assert.equal(called, false);
        assert.equal(r.isRunning, running, 'and leaves the loop alone');
    }
    // 3. A genuine loss while running stops the loop.
    {
        const r = shell({ running: true });
        r.handleDeviceLost({ reason: 'unknown', message: 'gpu hang' }, {});
        assert.equal(r.isRunning, false);
        assert.equal(r.isContextLost, true);
    }
} finally {
    console.warn = origWarn;
}
console.log('test_device_lost: OK');
