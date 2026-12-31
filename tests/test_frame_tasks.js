// The UI scheduler (src/frame-tasks.js) and its DOM writes (src/ui/dom-write.js).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FrameTasks } from '../src/frame-tasks.js';
import { setStyle, setText, setValue } from '../src/ui/dom-write.js';

test('tasks run in the order added, at their own rate, until disposed', () => {
    const tasks = new FrameTasks();
    /** @type {string[]} */
    const ran = [];
    tasks.add('every', () => ran.push('every'));
    const slow = tasks.add('slow', () => ran.push('slow'), { hz: 10 });

    for (let timestamp = 0; timestamp <= 200; timestamp += 20) tasks.tick(timestamp);
    assert.deepEqual(ran.slice(0, 2), ['every', 'slow']);
    assert.equal(ran.filter((name) => name === 'every').length, 11);
    assert.equal(ran.filter((name) => name === 'slow').length, 3, 'at 0, 100 and 200 ms');

    slow.dispose();
    ran.length = 0;
    tasks.tick(400);
    assert.deepEqual(ran, ['every']);
});

test('a task name is used once', () => {
    const tasks = new FrameTasks();
    tasks.add('sync', () => {});
    assert.throws(() => tasks.add('sync', () => {}), /sync/);
});

test('one failing task does not stop the ones after it', () => {
    const tasks = new FrameTasks();
    let later = 0;
    tasks.add('broken', () => { throw new Error('boom'); });
    tasks.add('later', () => later++);
    assert.throws(() => tasks.tick(0), /boom/);
    assert.equal(later, 1);
});

test('the DOM is written only when the value, or the element, changed', () => {
    let writes = 0;
    let stored = '';
    const element = /** @type {any} */ ({
        get textContent() { return stored; },
        set textContent(value) { stored = value; writes++; },
    });
    setText(element, 'a');
    setText(element, 'a');
    assert.equal(writes, 1);
    stored = 'changed by someone else';
    setText(element, 'a');
    assert.equal(stored, 'a');
    assert.equal(writes, 2);

    // A range input clamps what it is given; the clamped value is not rewritten.
    let value = '0';
    let rangeWrites = 0;
    const range = /** @type {any} */ ({
        get value() { return value; },
        set value(next) { value = String(Math.min(10, Number(next))); rangeWrites++; },
    });
    setValue(range, 25);
    setValue(range, 25);
    assert.equal(rangeWrites, 1);

    const styled = /** @type {any} */ ({ style: { width: '' } });
    setStyle(styled, 'width', '10%');
    assert.equal(styled.style.width, '10%');
    setText(null, 'nothing to write to');
});
