// tests/test_rich_text.js
// [Neuro-Weaver] Routine text is untrusted (docs/nwroutine.md). Pins the small
// format src/ui/rich-text.js understands, and that an imported package whose
// text carries markup is shown as written: no extra elements, no scripts, no
// writes to Object.prototype.
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { createFakeDocument } from './fake-dom.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

const document = createFakeDocument();
globalThis.document = /** @type {any} */ (document);
globalThis.window = /** @type {any} */ ({});
globalThis.requestAnimationFrame = /** @type {any} */ (() => 0);
globalThis.cancelAnimationFrame = () => {};
const storage = new Map();
globalThis.localStorage = /** @type {any} */ ({
    getItem: (key) => storage.get(key) ?? null,
    setItem: (key, value) => storage.set(key, String(value)),
});

const { parseRichText, renderRichText, richTextToPlainText, safeLinkHref, RICH_TEXT_PARSE_LIMIT } = await import('../src/ui/rich-text.js');
const { importRoutineFile } = await import('../src/nwroutine-gallery.js');
const { parsePackage, validateRoutine, TEXT_FIELD_LIMITS, MAX_CHOICES, MAX_CHOICE_TEXT } = await import('../src/nwroutine-format.js');
const { setupOverlays } = await import('../src/ui-overlays.js');
const { renderHistoryList } = await import('../src/ui-training-panel.js');
const { RoutinePlayer } = await import('../src/routine-player.js');
const { createDefaultRendererParams } = await import('../src/renderer-params.js');
const { MINI_ROUTINES } = await import('../src/mini-routines.js');

const IMG = '<img src=x onerror="alert(1)">';
const SCRIPT = '<script>alert(2)</script>';

const render = (source, options) => {
    const box = document.createElement('div');
    renderRichText(/** @type {any} */ (box), source, options);
    return box;
};
/** Compact picture of a tree: tag(children) with quoted text. */
const shape = (node) => node.childNodes
    .map((child) => child.tagName ? `${child.tagName.toLowerCase()}(${shape(child)})` : JSON.stringify(child.textContent))
    .join(' ');

test('bold, italic, links, line breaks and headings become elements', () => {
    const box = render('## Title\na **bold *nested*** move\n[docs](https://example.com/a_(b))');
    assert.equal(shape(box), 'h2("Title") "a " strong("bold " em("nested")) " move" br() a("docs")');
    assert.equal(shape(render('a **bold** and *italic*')), '"a " strong("bold") " and " em("italic")');
    const link = render('[docs](https://example.com/a_(b))').childNodes[0];
    assert.equal(link.href, 'https://example.com/a_(b)');
    assert.equal(link.rel, 'noopener noreferrer');
    assert.equal(link.target, '_blank');
    assert.equal(richTextToPlainText('# A\n**B** [C](mailto:c@example.com)'), 'A\nB C');
});

test('paragraphs: a blank line starts a new <p>', () => {
    assert.equal(shape(render('one\ntwo\n\nthree', { paragraphs: true })), 'p("one" br() "two") p("three")');
});

test('only http, https and mailto links are live', () => {
    for (const url of ['https://example.com', 'http://example.com/x?y=1', 'mailto:a@example.com', 'HTTPS://EXAMPLE.COM']) {
        assert.ok(safeLinkHref(url), url);
    }
    const unsafe = ['javascript:alert(1)', 'JavaScript:alert(1)', 'data:text/html,x', 'vbscript:x', 'file:///etc/passwd',
        '/relative', '//example.com', 'example.com', ' https://example.com', 'https://exa\tmple.com', 'java\nscript:alert(1)', ''];
    for (const url of unsafe) assert.equal(safeLinkHref(url), null, JSON.stringify(url));
    for (const source of ['[x](javascript:alert)', '[x](/relative)']) {
        assert.equal(shape(render(source)), JSON.stringify(source), 'a refused link stays as written');
    }
    assert.equal(shape(render('[x](https://example.com)', { links: false })), '"[x](https://example.com)"');
});

test('HTML is literal text', () => {
    const source = `${IMG}${SCRIPT}<b>b</b> &lt;i&gt;`;
    const box = render(source);
    assert.equal(box.descendants().length, 0);
    assert.equal(box.textContent, source);
});

test('over-long input is shown unformatted instead of scanned', () => {
    const source = '**a**'.repeat(RICH_TEXT_PARSE_LIMIT);
    assert.deepEqual(parseRichText(source), [{ heading: 0, inline: [{ type: 'text', value: source }] }]);
});

// --- The acceptance path: import a hostile package, play it, look ------------

const hostilePackage = {
    format: 'nwroutine',
    formatVersion: '1.0.0',
    manifest: { title: 'Hostile', author: 'someone' },
    routine: [
        { time: 0, type: 'text', message: `Hello ${IMG}${SCRIPT}`, duration: 4 },
        { time: 1, type: 'overlay', content: `<h1 onclick="x()">Halt</h1>\n${IMG}`, interactive: true, buttonText: SCRIPT },
        { time: 2, type: 'choice', message: `Pick ${IMG}`, choices: [{ text: SCRIPT }, { text: '[go](javascript:alert)' }] },
    ],
};

function playHostile(t) {
    const imported = importRoutineFile({ text: JSON.stringify(hostilePackage), fileName: 'hostile.nwroutine' });
    assert.deepEqual(imported.errors, []);
    assert.ok(imported.warnings.some((w) => /contains HTML markup/.test(w)), 'markup is reported');

    document.body.replaceChildren();
    const renderer = /** @type {any} */ ({ params: createDefaultRendererParams(), simListeners: new Set(), setParams() {} });
    const player = new RoutinePlayer(renderer);
    const overlays = setupOverlays(player, { applyFilter() {} }, /** @type {any} */ ({}), /** @type {any} */ ({}));
    player.loadPackage(imported.package);
    t.mock.timers.enable({ apis: ['setInterval', 'setTimeout'] });
    return { player, events: imported.package.routine, ...overlays };
}
const elements = (el) => el.descendants().map((node) => node.tagName.toLowerCase());

test('an imported caption is typed and shown as written', (t) => {
    const { player, events, narrativeText } = playHostile(t);
    player.emitEvent(events[0]);
    const text = /** @type {any} */ (narrativeText);
    t.mock.timers.tick(10);
    assert.equal(elements(text).length, 0, 'while typing');
    t.mock.timers.tick(5000);
    assert.equal(text.textContent, events[0].message);
    assert.equal(elements(text).length, 0, 'once typed');
});

test('an imported overlay and its button are shown as written', (t) => {
    const { player, events, visualOverlay } = playHostile(t);
    player.emitEvent(events[1]);
    const box = /** @type {any} */ (visualOverlay);
    // One paragraph per block of lines and the Continue button: nothing from the file.
    assert.deepEqual(elements(box), ['p', 'br', 'button']);
    assert.equal(box.childNodes[0].textContent, events[1].content.replace('\n', ''));
    assert.equal(box.childNodes[1].textContent, SCRIPT);
});

test('imported choices are shown as written', (t) => {
    const { player, events, visualOverlay } = playHostile(t);
    player.emitEvent(events[2]);
    const box = /** @type {any} */ (visualOverlay);
    assert.deepEqual(elements(box), ['h3', 'div', 'button', 'button']);
    const [heading, list] = box.childNodes;
    assert.equal(heading.textContent, events[2].message);
    assert.deepEqual(list.childNodes.map((b) => b.textContent), events[2].choices.map((c) => c.text));
});

test('training history from storage is shown as written', () => {
    storage.set('neuro_weaver_training_history', JSON.stringify([
        { name: IMG, date: '2026-01-01T00:00:00Z', success: true, stars: 99 },
        null,
    ]));
    const list = document.createElement('div');
    renderHistoryList(/** @type {any} */ (list));
    assert.deepEqual(elements(list), ['div', 'b', 'div', 'b']);
    assert.ok(list.textContent.includes(IMG));
    assert.ok(list.textContent.includes('★★★'));
});

// --- Names that would reach Object.prototype ---------------------------------

test('reserved names are rejected at import', () => {
    const cases = [
        [{ time: 0, type: 'choice', choices: [{ text: 'a', stateUpdates: JSON.parse('{"__proto__": 1}') }] }, /reserved name "__proto__"/],
        [{ time: 0, type: 'choice', choices: [{ text: 'a', branch: 'constructor' }] }, /reserved name "constructor"/],
        [{ time: 0, type: 'param', key: '__proto__', value: 1 }, /reserved name "__proto__"/],
        [{ time: 0, type: 'call', routine: 'prototype' }, /reserved name "prototype"/],
        [{ time: 0, type: 'math', target: 'state.__proto__', var1: 1 }, /reserved name "__proto__"/],
        [{ time: 0, type: 'branch', trueBranch: 'constructor' }, /reserved name "constructor"/],
    ];
    for (const [event, pattern] of cases) {
        const result = validateRoutine([event]);
        assert.equal(result.valid, false, JSON.stringify(event));
        assert.ok(result.errors.some((e) => pattern.test(e)), `${JSON.stringify(event)}: ${result.errors}`);
    }
    for (const name of ['__proto__', 'constructor', 'prototype']) {
        const text = `{"format":"nwroutine","formatVersion":"1.0.0","manifest":{"title":"t","author":"a"},"routine":[],"subRoutines":{"${name}":[]}}`;
        const result = parsePackage(text);
        assert.equal(result.valid, false, name);
        assert.ok(result.errors.some((e) => e.includes(`reserved name "${name}"`)));
    }
});

test('a sub-routine name cannot reach an inherited property', async () => {
    const { expandRoutine } = await import('../src/routine-engine/events.js');
    for (const routine of ['toString', 'valueOf', 'hasOwnProperty']) {
        assert.deepEqual(expandRoutine({ subRoutines: {} }, [{ time: 0, type: 'call', routine }]), [], routine);
    }
});

test('text fields are checked for type and length', () => {
    const invalid = [
        { time: 0, type: 'text', message: 7 },
        { time: 0, type: 'overlay', content: 'x'.repeat(TEXT_FIELD_LIMITS.content + 1) },
        { time: 0, type: 'overlay', content: 'ok', buttonText: ['a'] },
        { time: 0, type: 'choice', choices: 'yes' },
        { time: 0, type: 'choice', choices: [{ text: 'x'.repeat(MAX_CHOICE_TEXT + 1) }] },
        { time: 0, type: 'choice', choices: Array.from({ length: MAX_CHOICES + 1 }, () => ({ text: 'a' })) },
    ];
    for (const event of invalid) assert.equal(validateRoutine([event]).valid, false, JSON.stringify(event).slice(0, 80));
    assert.equal(validateRoutine([{ time: 0, type: 'text', message: null }, { time: 0, type: 'text', message: '' }]).valid, true);
});

test('the UI ignores reserved names even from an unvalidated routine', (t) => {
    const { player, visualOverlay } = playHostile(t);
    player.emitEvent({ type: 'param', key: '__proto__', value: 1 });
    player.emitEvent({ type: 'choice', choices: [{ text: 'a', stateUpdates: JSON.parse('{"__proto__": {"polluted": 1}}'), branch: 'constructor' }] });
    /** @type {any} */ (visualOverlay).childNodes[1].childNodes[0].onclick();
    assert.equal(/** @type {any} */ ({}).value, undefined);
    assert.equal(/** @type {any} */ (player.state).polluted, undefined);
    assert.equal(Object.getPrototypeOf(player.state), Object.prototype);
});

test('every shipped routine passes the text checks, with no markup', () => {
    const textError = /characters|must be a string|reserved name|choices/;
    const shipped = Object.entries(MINI_ROUTINES);
    for (const file of readdirSync(join(ROOT, 'public', 'routines')).filter((f) => f.endsWith('.json'))) {
        const data = JSON.parse(readFileSync(join(ROOT, 'public', 'routines', file), 'utf8'));
        shipped.push([file, Array.isArray(data) ? data : data.routine]);
    }
    for (const [name, routine] of shipped) {
        const result = validateRoutine(routine, { allowSandboxedTypes: true });
        assert.deepEqual(result.errors.filter((e) => textError.test(e)), [], name);
        assert.deepEqual(result.warnings.filter((w) => /markup/.test(w)), [], name);
    }
});
