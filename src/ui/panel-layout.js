// @ts-check
// [Neuro-Weaver] Responsive chrome for the control panel (#controls).
//
//   desktop ≥1280  a 280 px column on the left, as before;
//   tablet 768–1279 a narrower column;
//   phone  <768     a bottom sheet, collapsed to its header by default so the
//                   canvas is full-screen.
//
// The breakpoints live in src/ui/styles/panels.css; this module owns the state
// (collapsed or not) and keeps the toggle's ARIA in step. On every size the
// header's toggle hides the panel body, so the brain can always be got back.

export const PHONE_QUERY = '(max-width: 767px)';

/** @returns {boolean} */
export function isPhoneLayout() {
    return typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia(PHONE_QUERY).matches;
}

/**
 * Wire the collapse toggle. Collapsed by default on phones, expanded elsewhere;
 * crossing the phone breakpoint (rotation, a resized window) resets to that
 * size's default.
 * @returns {{ setCollapsed: (collapsed: boolean) => void, isCollapsed: () => boolean }}
 */
export function setupPanelLayout() {
    const controls = document.getElementById('controls');
    const toggle = document.getElementById('controls-toggle');
    if (!controls || !toggle) return { setCollapsed: () => {}, isCollapsed: () => false };

    const setCollapsed = (/** @type {boolean} */ collapsed) => {
        controls.classList.toggle('collapsed', collapsed);
        toggle.setAttribute('aria-expanded', String(!collapsed));
        const label = collapsed ? 'Show controls' : 'Hide controls';
        toggle.setAttribute('aria-label', label);
        toggle.title = label;
        document.body.classList.toggle('controls-collapsed', collapsed);
    };
    setCollapsed(isPhoneLayout());

    toggle.addEventListener('click', (e) => {
        e.stopPropagation();
        setCollapsed(!controls.classList.contains('collapsed'));
    });
    // On a phone the whole sheet header is the handle (a 44 px+ touch target),
    // not just the button.
    controls.querySelector('.controls-header')?.addEventListener('click', (e) => {
        if (!isPhoneLayout() || e.target === toggle || toggle.contains(/** @type {Node} */ (e.target))) return;
        setCollapsed(!controls.classList.contains('collapsed'));
    });

    if (typeof window.matchMedia === 'function') {
        window.matchMedia(PHONE_QUERY).addEventListener?.('change', (mq) => setCollapsed(mq.matches));
    }
    return { setCollapsed, isCollapsed: () => controls.classList.contains('collapsed') };
}

/**
 * The accordion section headers are <div>s (many tests select them by class):
 * give them button semantics so they work from the keyboard.
 */
export function makeSectionHeadersAccessible() {
    for (const header of document.querySelectorAll('.section-header')) {
        const el = /** @type {HTMLElement} */ (header);
        el.setAttribute('role', 'button');
        el.tabIndex = 0;
        const sync = () => el.setAttribute('aria-expanded', String(el.classList.contains('expanded')));
        sync();
        el.addEventListener('click', () => requestAnimationFrame(sync));
        el.addEventListener('keydown', (e) => {
            if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                e.stopPropagation();
                el.click();
            }
        });
    }
}

/**
 * Label the active backend in the panel header. The WebGL2 fallback is a
 * simplified debug/reference renderer (docs/webgl-fallback.md), and says so.
 * @param {{ rendererType: string, fallbackReason?: string|null }} rendererInfo
 */
export function showRendererBadge(rendererInfo) {
    const badge = document.getElementById('renderer-badge');
    if (!badge) return;
    const webgl = rendererInfo.rendererType === 'webgl';
    badge.textContent = webgl ? 'WebGL2 · debug renderer' : 'WebGPU';
    badge.dataset.renderer = rendererInfo.rendererType;
    badge.title = webgl
        ? `Simplified WebGL2 debug renderer — reduced lighting and simulation detail.${rendererInfo.fallbackReason ? ' WebGPU was unavailable on this device.' : ''} Switch renderer in Activity → Simulation Engine.`
        : 'Full-fidelity WebGPU renderer';
    badge.hidden = false;
}
