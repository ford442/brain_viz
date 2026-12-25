// ui-panels.js — barrel re-export of the panels the first frame needs. The rest
// (BCI, Session, XR, Training, Live, Exchange, Persona) are chunks loaded by
// src/main-features.js; re-exporting one here would pull it back into the entry.
export { mountControlsShell } from './ui/templates/shell.js';
export { initTabSwitching } from './ui/tab-switching.js';
export { setupLegendPanel } from './ui-legend-panel.js';
export { setupOverlays } from './ui-overlays.js';
export { setupRoutineTransport } from './ui-routine-transport.js';
export { setupNeuromodulatorPanel } from './ui-neuromodulator-panel.js';
export { setupPathwayPanel } from './ui-pathway-panel.js';
export { setupClipmapPanel } from './ui-clipmap-panel.js';
export { setupGpuDiagnosticsPanel } from './ui-gpu-diagnostics.js';
