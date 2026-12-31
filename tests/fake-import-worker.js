// tests/fake-import-worker.js
// The anatomy importer's worker, in the test's own thread.
import { createImportHost } from '../src/anatomy/import-host.js';

/** A Worker that runs the host in this thread, cloning messages as a real one does. */
export function fakeWorker() {
    const worker = {
        terminated: false,
        /** @type {any[]} */ received: [],
        onmessage: null, onerror: null,
        postMessage(message) {
            worker.received.push(message.type);
            queueMicrotask(() => { if (!worker.terminated) host.handle(message); });
        },
        terminate() { worker.terminated = true; },
    };
    const host = createImportHost((message, transfer = []) => {
        const data = structuredClone(message, { transfer });
        setTimeout(() => { if (!worker.terminated) worker.onmessage?.({ data }); }, 0);
    });
    return worker;
}
