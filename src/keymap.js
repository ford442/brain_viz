// @ts-check
// [Neuro-Weaver] Every keyboard shortcut in the app, and the one listener that
// dispatches them. A binding declared twice throws (as HandlerRegistry does),
// so a collision fails `npm test` instead of firing two things. The legend is
// generated from these bindings (src/ui-legend-panel.js).
//
// Two keyboard modes. In the default mode letters and punctuation play
// mini-routines; in synth mode (toggle: `) the home row plays notes and no
// routine fires. Digits switch the visual style in both; 6-8 start the
// training demos. Routines that used to sit on a digit are on Alt+that digit.
import { MODE_DEFS } from './ui-mode-selector.js';

/**
 * @typedef {'global'|'routine'|'synth'} KeyScope
 *   `global` applies in both keyboard modes, `routine` in the default mode,
 *   `synth` in synth mode. Only scopes that can be active together collide.
 *
 * @typedef {'alt'|'ctrl'|'meta'|'shift'} Modifier
 *
 * @typedef {{ type: 'style', style: number }
 *   | { type: 'routine', routine: string }
 *   | { type: 'training', course: string }
 *   | { type: 'note', frequency: number }
 *   | { type: 'synthToggle' }
 *   | { type: 'dismiss' }
 *   | { type: 'continueScan' }} KeyAction
 *
 * @typedef {Object} KeyBinding
 * @property {string} key `KeyboardEvent.key`; for an Alt+digit chord, the digit.
 * @property {Modifier[]} [modifiers]
 * @property {KeyScope} scope
 * @property {KeyAction} action
 * @property {string} label What the legend says it does.
 * @property {string} group Legend section.
 * @property {boolean} [whileTyping] Fires even when a text field has focus.
 *
 * @typedef {'default'|'synth'} KeyboardMode
 */

/** Legend sections, in order. */
export const KEY_GROUPS = Object.freeze(['Modes', 'Training', 'Views', 'States', 'Neurochemical', 'Systems', 'Cinematic', 'Demos', 'Synth', 'General']);

/** @type {readonly KeyScope[]} */
const SCOPES = ['global', 'routine', 'synth'];

/** @param {EventTarget|null} target */
function isTypingTarget(target) {
    const el = /** @type {HTMLElement|null} */ (target);
    const tag = el?.tagName;
    return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || el?.isContentEditable === true;
}

/**
 * The key and modifiers a keyboard event stands for. A printable key already
 * says whether Shift was down ('a' / 'A', '1' / '!'), so Shift only counts for
 * named keys. Alt+digit is read from the physical key: macOS turns Option+1
 * into '¡'.
 * @param {KeyboardEvent} event
 * @returns {{ key: string, modifiers: Modifier[] }}
 */
function readChord(event) {
    const digit = event.altKey ? /^Digit([0-9])$/.exec(event.code ?? '') : null;
    const key = digit ? digit[1] : event.key;
    /** @type {Modifier[]} */
    const modifiers = [];
    if (event.altKey) modifiers.push('alt');
    if (event.ctrlKey) modifiers.push('ctrl');
    if (event.metaKey) modifiers.push('meta');
    if (event.shiftKey && (digit || key.length > 1)) modifiers.push('shift');
    return { key, modifiers };
}

/** @param {readonly string[]} modifiers @param {string} key */
const chordId = (modifiers, key) => [...modifiers].sort().join('+') + ' ' + key;

/** @param {KeyBinding} binding */
export function describeKeys(binding) {
    const names = /** @type {Record<string, string>} */ ({ ' ': 'Space', Escape: 'Esc', alt: 'Alt', ctrl: 'Ctrl', meta: 'Meta', shift: 'Shift' });
    return [...(binding.modifiers ?? []), binding.key].map((part) => names[part] ?? part).join('+');
}

export class Keymap {
    /** @param {readonly KeyBinding[]} [bindings] */
    constructor(bindings = []) {
        /** @type {KeyBinding[]} */
        this.bindings = [];
        /** @type {Map<string, KeyBinding>} `<scope> <chord>` -> binding */
        this._index = new Map();
        /** @type {Map<KeyAction['type'], { press: (action: any, event: KeyboardEvent) => void, release?: (action: any) => void }>} */
        this._handlers = new Map();
        /** @type {Map<string, KeyBinding>} Notes held down, by physical key. */
        this._held = new Map();
        /** @type {Set<(mode: KeyboardMode) => void>} */
        this._modeListeners = new Set();
        /** @type {KeyboardMode} */
        this.mode = 'default';
        for (const binding of bindings) this.add(binding);
    }

    /** @param {KeyBinding} binding */
    add(binding) {
        if (!SCOPES.includes(binding.scope)) throw new Error(`[Keymap] Unknown scope "${binding.scope}" for ${describeKeys(binding)}`);
        // Notes play whichever case the letter arrives in.
        const keys = binding.action.type === 'note'
            ? [binding.key.toLowerCase(), binding.key.toUpperCase()]
            : [binding.key];
        const overlapping = binding.scope === 'global' ? SCOPES : [binding.scope, 'global'];
        for (const key of keys) {
            const id = chordId(binding.modifiers ?? [], key);
            for (const scope of overlapping) {
                const taken = this._index.get(`${scope} ${id}`);
                if (taken) {
                    throw new Error(`[Keymap] Duplicate binding ${describeKeys(binding)}: "${binding.label}" and "${taken.label}"`);
                }
            }
        }
        for (const key of keys) this._index.set(`${binding.scope} ${chordId(binding.modifiers ?? [], key)}`, binding);
        this.bindings.push(binding);
    }

    /**
     * Say what an action type does. One owner per type.
     * @template {KeyAction['type']} T
     * @param {T} type
     * @param {(action: Extract<KeyAction, { type: T }>, event: KeyboardEvent) => void} press
     * @param {(action: Extract<KeyAction, { type: T }>) => void} [release]
     * @returns {() => void} Removes the handler.
     */
    on(type, press, release) {
        if (this._handlers.has(type)) throw new Error(`[Keymap] "${type}" already has a handler`);
        this._handlers.set(type, { press, release });
        return () => { this._handlers.delete(type); };
    }

    /**
     * The binding a key event means in the current mode.
     * @param {KeyboardEvent} event
     */
    find(event) {
        const { key, modifiers } = readChord(event);
        const id = chordId(modifiers, key);
        const scope = this.mode === 'synth' ? 'synth' : 'routine';
        return this._index.get(`${scope} ${id}`) ?? this._index.get(`global ${id}`);
    }

    /** @param {KeyboardEvent} event */
    keydown(event) {
        if (event.repeat) return;
        const binding = this.find(event);
        if (!binding || (!binding.whileTyping && isTypingTarget(event.target))) return;

        if (binding.action.type === 'synthToggle') {
            this.setMode(this.mode === 'synth' ? 'default' : 'synth');
            return;
        }
        const handler = this._handlers.get(binding.action.type);
        if (!handler) return;
        if (binding.action.type === 'note') this._held.set(event.code || event.key, binding);
        // Keep the browser's own Alt shortcuts from also firing.
        if (binding.modifiers?.length) event.preventDefault();
        handler.press(binding.action, event);
    }

    /** @param {KeyboardEvent} event */
    keyup(event) {
        const id = event.code || event.key;
        const binding = this._held.get(id);
        if (!binding) return;
        this._held.delete(id);
        this._handlers.get(binding.action.type)?.release?.(binding.action);
    }

    /** Let go of every held note (mode change, focus lost). */
    releaseAll() {
        for (const binding of this._held.values()) this._handlers.get(binding.action.type)?.release?.(binding.action);
        this._held.clear();
    }

    /** @param {KeyboardMode} mode */
    setMode(mode) {
        if (mode === this.mode) return;
        this.releaseAll();
        this.mode = mode;
        for (const listener of this._modeListeners) listener(mode);
    }

    /**
     * @param {(mode: KeyboardMode) => void} listener
     * @returns {() => void}
     */
    onModeChange(listener) {
        this._modeListeners.add(listener);
        return () => { this._modeListeners.delete(listener); };
    }

    /**
     * Start dispatching. The app attaches exactly one keymap, once.
     * @param {Document} [doc]
     * @param {Window} [win]
     * @returns {{ dispose: () => void }}
     */
    attach(doc = document, win = window) {
        const listeners = new AbortController();
        const { signal } = listeners;
        doc.addEventListener('keydown', (e) => this.keydown(e), { signal });
        doc.addEventListener('keyup', (e) => this.keyup(e), { signal });
        win.addEventListener('blur', () => this.releaseAll(), { signal });
        return {
            dispose: () => {
                this.releaseAll();
                listeners.abort();
            },
        };
    }
}

/**
 * @param {string} group
 * @param {Array<[string, string]>} entries `[routine id (and its key), label]`
 * @returns {KeyBinding[]}
 */
const routines = (group, entries) => entries.map(([key, label]) => ({
    key, scope: 'routine', action: { type: 'routine', routine: key }, label, group,
}));

/**
 * Routines that sat on a digit: the digit is now Alt+digit.
 * @param {string} group
 * @param {Array<[string, string]>} entries
 * @returns {KeyBinding[]}
 */
const altRoutines = (group, entries) => routines(group, entries).map((binding) => ({ ...binding, modifiers: ['alt'] }));

/** @type {KeyBinding[]} */
const MODE_BINDINGS = MODE_DEFS.map(({ style, name, key }) => ({
    key, scope: 'global', action: { type: 'style', style }, label: name, group: 'Modes',
}));

/** @type {KeyBinding[]} */
const TRAINING_BINDINGS = /** @type {const} */ ([
    ['6', 'calm-focus', 'Calm Focus demo'],
    ['7', 'panic-recovery', 'Panic Recovery demo'],
    ['8', 'flow-sustain', 'Flow Sustain demo'],
]).map(([key, course, label]) => ({
    key, scope: 'global', action: { type: 'training', course }, label, group: 'Training',
}));

/** @type {KeyBinding[]} */
const ROUTINE_BINDINGS = [
    ...altRoutines('Views', [['7', 'Top view'], ['8', 'Bottom view'], ['9', 'Isometric view'], ['0', 'Microscope focus']]),
    ...altRoutines('States', [['1', 'Surprise'], ['2', 'Calm'], ['3', 'Scan'], ['4', 'Serotonin surge'], ['5', 'Epiphany'], ['6', 'Cortisol decay']]),
    ...routines('States', [
        ['P', 'Panic attack'], ['s', 'Stress spike'], ['H', 'Hypoxic crisis'], ['<', 'Hypothermia'],
        ['~', 'Stroke lesion'], ['?', 'Cognitive dissonance'], ['@', 'Circadian rhythm'], ['$', 'Seasonal lighting'],
    ]),
    ...routines('Neurochemical', [
        ['d', 'Dopamine'], ['a', 'Adrenaline'], ['u', 'Noradrenaline'], ['r', 'Acetylcholine'],
        ['Q', 'Acetylcholine pulse'], ['h', 'GABA'], ['y', 'Oxytocin burst'], ['O', 'Oxytocin'],
        ['e', 'Endorphin'], ['Y', 'Cortisol surge'], ['j', 'Melatonin'], ['{', 'Pulse saturation'],
        [':', 'Sleep spindles'], ['[', 'Synaptic binding kinetics'],
    ]),
    ...routines('Systems', [
        [',', 'Pupillary dilation'], ['R', 'Respiration'], ['!', 'Glitch storm'], ['I', 'Neuro-inflammation'],
        ['C', 'Glial cleanup'], ['F', 'Fluid dynamics'], ['}', 'Plasticity decay'], ['_', 'Visual cortex fatigue'],
        ['+', 'Dendritic growth'], ['*', 'Synchronized burst'], ['^', 'Signal trails'], ['|', 'Environmental noise'],
        ['&', 'Drug delivery'], ['"', 'Spatial memory'], ['(', 'Cortical thickness'], [']', 'Apoptosis'],
        ['N', 'Neuroplasticity'], ['K', 'Memory formation'], ['Z', 'Synaptic pruning'], ['D', 'Dynamic topology'],
        ['z', 'Neurogenesis'], ['k', 'Long-term potentiation'], ['b', 'Collaborative brain storming'],
        ['m', 'Cellular memory'], ['M', 'Memory fragmentation'], ['U', 'Eureka moment'], ['L', 'Cognitive load'],
        ['c', 'Cellular senescence'], ['E', 'Visual cortex processing'], ['T', 'Default mode ↔ task positive'],
        ['W', 'Web traffic sync'],
    ]),
    ...routines('Cinematic', [
        ['g', 'Volumetric fog'], ['-', 'Deep breathing'], ['=', 'Exponential easing'], ['l', 'Dynamic lighting'],
        ['t', 'Time warp'], ['x', 'Time modulation'], ['%', 'Particle speed burst'], ['V', 'HRV glitch sync'],
        ['o', 'Orbit collision avoidance'], ['n', 'Neuro-cinema'], ['f', 'Sharpen focus'], ['S', 'Frontal tour'],
        ['v', 'Environmental turbulence'], ['p', 'Sparkle interpolation'], ['#', 'Psychedelic visuals'],
    ]),
    ...routines('Demos', [
        ['X', 'SynaptiX showcase'], ['J', 'Multi-brain mode'], ['i', 'Interactive overlay'], ['q', 'Choose-your-path story'],
        ['w', 'Routine variables'], ['A', 'Generated narrative'], ['B', 'Biofeedback audio'],
        ['.', 'External data sonification'], ['/', 'Spatial audio mapping'], ['>', 'Gamma waves (binaural)'],
        ['G', 'Binaural generation'], [';', 'Field feedback'],
    ]),
];

// One chromatic octave from C3 (130.81 Hz) on the home row.
/** @type {KeyBinding[]} */
const SYNTH_BINDINGS = /** @type {const} */ ([
    ['a', 'C3', 130.81], ['w', 'C♯3', 138.59], ['s', 'D3', 146.83], ['e', 'D♯3', 155.56], ['d', 'E3', 164.81],
    ['f', 'F3', 174.61], ['t', 'F♯3', 185.0], ['g', 'G3', 196.0], ['y', 'G♯3', 207.65], ['h', 'A3', 220.0],
    ['u', 'A♯3', 233.08], ['j', 'B3', 246.94], ['k', 'C4', 261.63],
]).map(([key, note, frequency]) => ({
    key, scope: 'synth', action: { type: 'note', frequency }, label: note, group: 'Synth',
}));

/** @type {KeyBinding[]} */
const GENERAL_BINDINGS = [
    { key: '`', scope: 'global', action: { type: 'synthToggle' }, label: 'Synth mode on / off', group: 'General' },
    { key: ' ', scope: 'global', action: { type: 'continueScan' }, label: 'Continue a paused scan', group: 'General' },
    { key: 'Escape', scope: 'global', action: { type: 'dismiss' }, label: 'Close this list, leave synth mode', group: 'General', whileTyping: true },
];

export const KEY_BINDINGS = Object.freeze([
    ...MODE_BINDINGS, ...TRAINING_BINDINGS, ...ROUTINE_BINDINGS, ...SYNTH_BINDINGS, ...GENERAL_BINDINGS,
]);

export const createKeymap = () => new Keymap(KEY_BINDINGS);
