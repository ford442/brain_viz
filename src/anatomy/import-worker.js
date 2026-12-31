// @ts-check
// src/anatomy/import-worker.js
// [Anatomy] The module worker that parses the files a person imports, so that a
// large or hostile one costs this thread its time, never the page's. Created by
// src/anatomy/import-client.js; the logic is in import-host.js.
//
// It makes no network request: a file goes from the picker to this worker, and
// what comes out of it goes to the page.

import { createImportHost } from './import-host.js';

/** @typedef {{ postMessage: (message: any, transfer: Transferable[]) => void, onmessage: ((event: MessageEvent) => void)|null }} WorkerScope */
const scope = /** @type {WorkerScope} */ (/** @type {unknown} */ (globalThis));

const host = createImportHost((message, transfer = []) => scope.postMessage(message, transfer));
scope.onmessage = (event) => { host.handle(event.data); };
