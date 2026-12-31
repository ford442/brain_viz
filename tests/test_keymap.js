// tests/test_keymap.js
// [Neuro-Weaver] One keymap (src/keymap.js): a key bound twice fails the
// build, digits 1-5 only switch style, every hotkey routine is reachable, and
// notes play only in synth mode.
import assert from 'node:assert/strict';
import test from 'node:test';
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

import { Keymap, KEY_BINDINGS, KEY_GROUPS, createKeymap, describeKeys } from '../src/keymap.js';
import { MINI_ROUTINES } from '../src/mini-routines.js';
import { BUILTIN_COURSES } from '../src/training-engine.js';
import { MODE_DEFS } from '../src/ui-mode-selector.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

/** @returns {any} */
const keyEvent = (key, extra = {}) => ({
    key, code: /^[0-9]$/.test(key) ? `Digit${key}` : '', repeat: false,
    altKey: false, ctrlKey: false, metaKey: false, shiftKey: false,
    target: { tagName: 'BODY' }, defaultPrevented: false,
    preventDefault() { this.defaultPrevented = true; },
    ...extra,
});

/** A keymap that records what its handlers were asked to do. */
function recording() {
    const keymap = createKeymap();
    const calls = [];
    for (const type of /** @type {const} */ (['style', 'routine', 'training', 'continueScan', 'dismiss'])) {
        keymap.on(type, (action) => calls.push(action));
    }
    keymap.on('note', (action) => calls.push(action), (action) => calls.push({ ...action, released: true }));
    const press = (key, extra) => {
        calls.length = 0;
        keymap.keydown(keyEvent(key, extra));
        return [...calls];
    };
    return { keymap, calls, press };
}

test('the shipped keymap has no duplicate binding', () => {
    assert.doesNotThrow(createKeymap);
});

test('a duplicate binding throws', () => {
    const binding = (key, scope, type = 'dismiss') => /** @type {any} */ ({ key, scope, action: { type, frequency: 1 }, label: `${key}/${scope}`, group: 'General' });
    const dup = /Duplicate binding/;
    assert.throws(() => new Keymap([binding('a', 'routine'), binding('a', 'routine')]), dup);
    assert.throws(() => new Keymap([binding('a', 'global'), binding('a', 'routine')]), dup);
    assert.throws(() => new Keymap([binding('a', 'synth'), binding('a', 'global')]), dup);
    assert.throws(() => new Keymap([binding('a', 'synth', 'note'), binding('A', 'global')]), dup, 'a note takes both cases');
    assert.doesNotThrow(() => new Keymap([binding('a', 'routine'), binding('a', 'synth', 'note')]), 'never active together');
    assert.throws(() => createKeymap().add(binding('1', 'routine')), dup);
    const keymap = new Keymap([]);
    keymap.on('style', () => {});
    assert.throws(() => keymap.on('style', () => {}), /already has a handler/);
});

test('digits 1-5 switch to their labelled style and nothing else', () => {
    const { press } = recording();
    MODE_DEFS.forEach(({ key, style }, i) => {
        assert.equal(key, String(i + 1));
        assert.deepEqual(press(key), [{ type: 'style', style }]);
    });
});

test('the training demo digits match the built-in courses', () => {
    const courses = KEY_BINDINGS.flatMap((b) => b.action.type === 'training' ? [[b.key, b.action.course]] : []);
    assert.deepEqual(courses, BUILTIN_COURSES.map((c, i) => [String(6 + i), c.id]));
});

test('every hotkey mini-routine has one binding, and every binding a routine', () => {
    const bound = KEY_BINDINGS.flatMap((b) => b.action.type === 'routine' ? [b.action.routine] : []);
    const hotkeys = Object.keys(MINI_ROUTINES).filter((id) => id.length === 1);
    assert.deepEqual([...bound].sort(), [...hotkeys].sort());
    for (const id of bound) assert.ok(MINI_ROUTINES[id], id);
});

test('routines that sat on a digit are on Alt+digit, read from the physical key', () => {
    const { press } = recording();
    const event = { altKey: true, code: 'Digit4' };
    assert.deepEqual(press('¢', event), [{ type: 'routine', routine: '4' }], 'macOS Option+4');
    const chord = keyEvent('4', { altKey: true });
    const { keymap } = recording();
    keymap.keydown(chord);
    assert.equal(chord.defaultPrevented, true, 'the browser must not act on Alt+4 too');
});

test('typing in a field and held-key repeats fire nothing, except Escape', () => {
    const { keymap, press } = recording();
    for (const target of [{ tagName: 'INPUT' }, { tagName: 'TEXTAREA' }, { isContentEditable: true }]) {
        for (const key of ['1', 'a', ' ', '`']) assert.deepEqual(press(key, { target }), [], `${key} in ${JSON.stringify(target)}`);
        // The synth toggle calls no handler, so look at the mode as well.
        assert.equal(keymap.mode, 'default', `\` typed in ${JSON.stringify(target)}`);
        assert.deepEqual(press('Escape', { target }), [{ type: 'dismiss' }]);
    }
    assert.deepEqual(press('a', { repeat: true }), []);
    assert.deepEqual(press('a', { ctrlKey: true }), [], 'Ctrl+A stays the browser\'s');
});

test('synth mode plays notes instead of routines, and releases them', () => {
    const { keymap, calls, press } = recording();
    assert.deepEqual(press('a'), [{ type: 'routine', routine: 'a' }], 'no note outside synth mode');
    press('`');
    assert.equal(keymap.mode, 'synth');
    assert.deepEqual(press('a', { code: 'KeyA' }), [{ type: 'note', frequency: 130.81 }]);
    calls.length = 0;
    // Shift went down while the key was held: the release still finds the note.
    keymap.keyup(keyEvent('A', { code: 'KeyA', shiftKey: true }));
    assert.deepEqual(calls, [{ type: 'note', frequency: 130.81, released: true }]);
    assert.deepEqual(press('q'), [], 'routines are off in synth mode');
    assert.deepEqual(press('2'), [{ type: 'style', style: 1 }], 'styles still switch');
    press('s', { code: 'KeyS' });
    calls.length = 0;
    press('`');
    assert.equal(keymap.mode, 'default');
});

test('leaving synth mode releases held notes', () => {
    const { keymap, calls } = recording();
    keymap.setMode('synth');
    keymap.keydown(keyEvent('s', { code: 'KeyS' }));
    calls.length = 0;
    keymap.setMode('default');
    assert.deepEqual(calls, [{ type: 'note', frequency: 146.83, released: true }]);
});

test('every binding has a legend section and a readable name', () => {
    for (const binding of KEY_BINDINGS) {
        assert.ok(KEY_GROUPS.includes(binding.group), binding.group);
        assert.ok(binding.label.trim(), describeKeys(binding));
    }
});

test('only the keymap and the section headers listen for keys', () => {
    const offenders = readdirSync(join(ROOT, 'src'), { recursive: true })
        .map(String)
        .filter((file) => file.endsWith('.js'))
        .filter((file) => /addEventListener\(\s*['"]key(down|up|press)['"]|\.onkey(down|up|press)\s*=/.test(readFileSync(join(ROOT, 'src', file), 'utf8')))
        .map((file) => relative('.', file).replaceAll('\\', '/'))
        .sort();
    // panel-layout: Enter/Space on a focused section header (accessibility, not a shortcut).
    assert.deepEqual(offenders, ['keymap.js', 'ui/panel-layout.js']);
});
