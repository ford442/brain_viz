// scripts/lib/on-demand.mjs
// [Neuro-Weaver] Built files the app must fetch only when someone uses the
// feature behind them: ONNX Runtime and the model (AI dreaming), the timeline
// editor, the C++/WASM engine. Shared by the size budget
// (scripts/check-bundle-size.mjs) and the smoke test's network check.
export const ON_DEMAND = /\.(onnx|wasm)$|(^|\/)(ort[-.]|onnx-runtime-|timeline-editor-|ui-timeline-editor-|wasm-engine-worker-)/;
