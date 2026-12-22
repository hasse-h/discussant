const test = require('node:test');
const assert = require('node:assert/strict');
const { matchesAccelerator, findShortcutAction, parseAccelerator } = require('../src/utils/shortcuts');

const key = (k, mods = {}, code = '') => ({ type: 'keyDown', key: k, code, control: false, meta: false, alt: false, shift: false, ...mods });

test('matches modifiers exactly', () => {
    assert.ok(matchesAccelerator(key('Enter', { meta: true }), 'Cmd+Enter', 'darwin'));
    assert.ok(!matchesAccelerator(key('Enter', { meta: true, shift: true }), 'Cmd+Enter', 'darwin'));
    assert.ok(!matchesAccelerator(key('Enter'), 'Cmd+Enter', 'darwin'));
    assert.ok(matchesAccelerator(key('Enter', { control: true }), 'CmdOrCtrl+Enter', 'linux'));
});

test('maps arrow names and falls back to physical key code for letters', () => {
    assert.ok(matchesAccelerator(key('ArrowUp', { meta: true, shift: true }), 'Cmd+Shift+Up', 'darwin'));
    assert.ok(matchesAccelerator(key('E', { meta: true, shift: true }, 'KeyE'), 'Cmd+Shift+E', 'darwin'));
    assert.ok(matchesAccelerator(key('´', { alt: true }, 'KeyE'), 'Alt+E', 'darwin'));
    assert.ok(matchesAccelerator(key('[', { meta: true }), 'Cmd+[', 'darwin'));
});

test('rejects malformed accelerators', () => {
    for (const bad of ['', 'Cmd+', 'Cmd+A+B', null, 42, 'x'.repeat(65)]) assert.equal(parseAccelerator(bad), null);
});

test('findShortcutAction only reacts to keyDown', () => {
    const binds = { nextStep: 'Cmd+Enter', emergencyErase: 'Cmd+Shift+E' };
    assert.equal(findShortcutAction(key('Enter', { meta: true }), binds, 'darwin'), 'nextStep');
    assert.equal(findShortcutAction({ ...key('Enter', { meta: true }), type: 'keyUp' }, binds, 'darwin'), null);
    assert.equal(findShortcutAction(key('e', { meta: true, shift: true }, 'KeyE'), binds, 'darwin'), 'emergencyErase');
    assert.equal(findShortcutAction(key('a'), binds, 'darwin'), null);
});
