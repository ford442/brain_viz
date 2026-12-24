// scripts/lib/soak-chart.mjs
// [Neuro-Weaver] The soak run as a static SVG (scripts/soak.mjs): one panel per
// measure, one line per renderer backend, y axes from zero so that "flat" is
// flat. The numbers themselves are in soak.json next to it.
const COLORS = { webgpu: '#257de0', webgl: '#f47230' };
const LABELS = { webgpu: 'WebGPU', webgl: 'WebGL2' };
const INK = '#191919';
const MUTED = '#666666';
const PANELS = [
    { key: 'heapMB', title: 'JS heap after garbage collection (MB)' },
    { key: 'gpuObjects', title: 'Live GPU objects (buffers, textures, programs, …)' },
    { key: 'domNodes', title: 'DOM nodes' },
];
const W = 760;
const LEFT = 56;
const RIGHT = 104;
const TOP = 78;
const PANEL_H = 120;
const GAP = 50;

/** A round axis maximum at or above `v`, with its tick step. @param {number} v */
function axis(v) {
    const raw = Math.max(v, 1) / 3;
    const magnitude = 10 ** Math.floor(Math.log10(raw));
    const step = [1, 2, 2.5, 5, 10].map((m) => m * magnitude).find((s) => s >= raw) ?? raw;
    return { step, max: Math.ceil((v * 1.05) / step) * step };
}

/** @param {{ backend: string, minutes: number, samples: any[] }[]} results */
export function soakSvg(results) {
    const minutes = Math.max(...results.map((r) => r.minutes));
    const height = TOP + PANELS.length * (PANEL_H + GAP);
    const x = (/** @type {number} */ m) => LEFT + (Math.min(m, minutes) / minutes) * (W - LEFT - RIGHT);
    const fmt = (/** @type {number} */ v) => v.toLocaleString('en-US', { maximumFractionDigits: 1 });
    const parts = [];
    parts.push(`<text x="16" y="28" fill="${INK}" font-size="16" font-weight="600">${minutes}-minute soak: looping routine, style and resolution switches</text>`);
    results.forEach((r, i) => {
        const lx = 16 + i * 90;
        parts.push(`<line x1="${lx}" y1="48" x2="${lx + 16}" y2="48" stroke="${COLORS[r.backend]}" stroke-width="2"/><text x="${lx + 22}" y="52" fill="${MUTED}" font-size="12">${LABELS[r.backend]}</text>`);
    });
    PANELS.forEach((panel, p) => {
        const top = TOP + p * (PANEL_H + GAP) + 8;
        const { step, max } = axis(Math.max(...results.flatMap((r) => r.samples.map((s) => s[panel.key]))));
        const y = (/** @type {number} */ v) => top + PANEL_H - (v / max) * PANEL_H;
        parts.push(`<text x="16" y="${top - 10}" fill="${INK}" font-size="12" font-weight="600">${panel.title}</text>`);
        for (let v = 0; v <= max + 1e-9; v += step) {
            parts.push(`<line x1="${LEFT}" y1="${y(v)}" x2="${W - RIGHT}" y2="${y(v)}" stroke="#e7e7e7"/><text x="${LEFT - 8}" y="${y(v) + 4}" fill="${MUTED}" font-size="11" text-anchor="end">${fmt(v)}</text>`);
        }
        // End labels, nudged apart when the two lines finish close together.
        const ends = results.map((r) => ({ r, v: r.samples[r.samples.length - 1][panel.key] })).sort((a, b) => b.v - a.v);
        let previous = -Infinity;
        for (const { r, v } of ends) {
            const points = r.samples.map((s) => `${x(s.minute).toFixed(1)},${y(s[panel.key]).toFixed(1)}`);
            const labelY = Math.max(y(v) + 4, previous + 13);
            previous = labelY;
            parts.push(`<polyline points="${points.join(' ')}" fill="none" stroke="${COLORS[r.backend]}" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"/>`);
            parts.push(`<text x="${W - RIGHT + 8}" y="${labelY.toFixed(1)}" fill="${INK}" font-size="11">${LABELS[r.backend]} ${fmt(v)}</text>`);
        }
        const last = p === PANELS.length - 1;
        for (let i = 0; i <= 6; i++) {
            const m = (minutes / 6) * i;
            parts.push(`<text x="${x(m)}" y="${top + PANEL_H + 16}" fill="${MUTED}" font-size="11" text-anchor="middle">${fmt(m)}${last && i === 6 ? ' min' : ''}</text>`);
        }
    });
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${height}" width="${W}" height="${height}" font-family="system-ui, sans-serif" role="img" aria-label="Soak test: heap, GPU objects and DOM nodes over ${minutes} minutes">
<rect width="100%" height="100%" fill="#ffffff"/>
${parts.join('\n')}
</svg>
`;
}
