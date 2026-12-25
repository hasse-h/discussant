require('./setup');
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

const {
    getDefaultKeybinds,
    updateKeybinds,
    toggleWindowVisibility,
    unregisterGlobalShortcuts,
} = require('../src/utils/window');

test('getDefaultKeybinds includes toggleVisibility default for current platform', () => {
    const defaults = getDefaultKeybinds();
    const expected = process.platform === 'darwin' ? 'Cmd+\\' : 'Ctrl+\\';
    assert.equal(defaults.toggleVisibility, expected);
});

test('updateKeybinds registers global toggleVisibility shortcut and unregisters previous on change', () => {
    const registered = new Map();
    const unregistered = [];
    let unregisteredAll = 0;
    const mockGlobalShortcut = {
        register(accel, cb) {
            if (accel === 'Bad+Combo') return false;
            if (accel === 'Throw+Combo') throw new Error('invalid accelerator');
            registered.set(accel, cb);
            return true;
        },
        unregister(accel) {
            unregistered.push(accel);
            registered.delete(accel);
        },
        unregisterAll() {
            unregisteredAll++;
            registered.clear();
        },
    };

    const winState = { visible: true, minimized: false, focused: false, destroyed: false };
    const mockWin = {
        isDestroyed: () => winState.destroyed,
        isVisible: () => winState.visible,
        isMinimized: () => winState.minimized,
        hide: () => {
            winState.visible = false;
        },
        show: () => {
            winState.visible = true;
        },
        restore: () => {
            winState.minimized = false;
        },
        focus: () => {
            winState.focused = true;
        },
    };

    const binds1 = updateKeybinds({ toggleVisibility: 'Cmd+Shift+H', unknownAction: 'Cmd+X', nextStep: 'x'.repeat(100) }, {
        globalShortcut: mockGlobalShortcut,
        mainWindow: mockWin,
    });
    assert.equal(binds1.toggleVisibility, 'Cmd+Shift+H');
    assert.equal('unknownAction' in binds1, false);
    assert.equal(registered.has('Cmd+Shift+H'), true);

    // Triggering the registered shortcut hides visible window, then shows + focuses it again
    registered.get('Cmd+Shift+H')();
    assert.equal(winState.visible, false);
    registered.get('Cmd+Shift+H')();
    assert.equal(winState.visible, true);
    assert.equal(winState.focused, true);

    // Minimized window is restored and shown
    winState.minimized = true;
    assert.equal(toggleWindowVisibility(mockWin), 'shown');
    assert.equal(winState.minimized, false);
    assert.equal(winState.visible, true);

    // Updating keybinds unregisters the previous shortcut and registers the new one
    updateKeybinds({ toggleVisibility: 'Alt+H' }, { globalShortcut: mockGlobalShortcut, mainWindow: mockWin });
    assert.ok(unregistered.includes('Cmd+Shift+H'));
    assert.equal(registered.has('Alt+H'), true);

    // Failed or throwing globalShortcut.register is handled gracefully without throwing
    assert.doesNotThrow(() => updateKeybinds({ toggleVisibility: 'Bad+Combo' }, { globalShortcut: mockGlobalShortcut, mainWindow: mockWin }));
    assert.doesNotThrow(() => updateKeybinds({ toggleVisibility: 'Throw+Combo' }, { globalShortcut: mockGlobalShortcut, mainWindow: mockWin }));

    unregisterGlobalShortcuts(mockGlobalShortcut);
    assert.equal(unregisteredAll, 1);
});

// ---- A1: modifier-less and reserved keys ----

const { isUsableAccelerator, sanitizeKeybinds, acceleratorFromKeyEvent } = require('../src/utils/shortcuts');
const { registerGlobalToggleShortcut, showWindow } = require('../src/utils/window');

test('A1: accelerators need Ctrl/Cmd/Alt and may not use Escape or Tab', () => {
    for (const ok of ['Cmd+\\', 'Ctrl+Enter', 'Alt+H', 'Cmd+Shift+Up', 'CmdOrCtrl+K']) assert.ok(isUsableAccelerator(ok, 'darwin'), ok);
    for (const bad of ['Tab', 'Escape', 'A', 'Space', 'Shift+A', 'Shift+Tab', 'Cmd+Escape', 'Ctrl+Tab', 'F5', '', null]) assert.ok(!isUsableAccelerator(bad, 'darwin'), String(bad));
});

test('A1: a modifier-less bind never matches, so it cannot swallow typing', () => {
    assert.equal(findShortcutAction(key('a'), { nextStep: 'A' }, 'linux'), null);
    assert.equal(findShortcutAction(key('Tab'), { toggleVisibility: 'Tab' }, 'linux'), null);
    assert.equal(findShortcutAction(key('A', { shift: true }, 'KeyA'), { nextStep: 'Shift+A' }, 'linux'), null);
});

test('A1: invalid stored binds fall back to the defaults, valid ones are kept', () => {
    const defaults = { toggleVisibility: 'Ctrl+\\', nextStep: 'Ctrl+Enter', scrollUp: 'Ctrl+Shift+Up' };
    const out = sanitizeKeybinds({ toggleVisibility: 'Escape', nextStep: 'A', scrollUp: 'Alt+J', bogus: 'Ctrl+X' }, defaults, 'linux');
    assert.deepEqual(out, { toggleVisibility: 'Ctrl+\\', nextStep: 'Ctrl+Enter', scrollUp: 'Alt+J' });
    assert.deepEqual(sanitizeKeybinds(null, defaults, 'linux'), defaults);
});

test('A1: updateKeybinds never registers a bare key as a global shortcut', () => {
    const registered = [];
    const api = { register: accel => (registered.push(accel), true), unregister() {}, unregisterAll() {} };
    for (const bad of ['Escape', 'Tab', 'A', 'Shift+A']) {
        registered.length = 0;
        const binds = updateKeybinds({ toggleVisibility: bad }, { globalShortcut: api });
        assert.equal(binds.toggleVisibility, getDefaultKeybinds().toggleVisibility, bad);
        assert.deepEqual(registered, [getDefaultKeybinds().toggleVisibility], bad);
    }
    assert.equal(registerGlobalToggleShortcut('Escape', null, api), false);
    unregisterGlobalShortcuts(api);
});

test('A1: the key recorder ignores bare keys, cancels on Escape/Tab and records Ctrl/Cmd/Alt combos', () => {
    const ev = (k, mods = {}, code = '') => ({ key: k, code, ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, ...mods });
    assert.deepEqual(acceleratorFromKeyEvent(ev('a', {}, 'KeyA')), { ignore: true });
    assert.deepEqual(acceleratorFromKeyEvent(ev('A', { shiftKey: true }, 'KeyA')), { ignore: true });
    assert.deepEqual(acceleratorFromKeyEvent(ev('Control', { ctrlKey: true })), { ignore: true });
    assert.deepEqual(acceleratorFromKeyEvent(ev('Tab', {}, 'Tab')), { cancel: true });
    assert.deepEqual(acceleratorFromKeyEvent(ev('Escape', { ctrlKey: true }, 'Escape')), { cancel: true });
    assert.deepEqual(acceleratorFromKeyEvent(ev('\\', { metaKey: true }, 'Backslash')), { accelerator: 'Cmd+\\' });
    assert.deepEqual(acceleratorFromKeyEvent(ev('ArrowUp', { ctrlKey: true, shiftKey: true }, 'ArrowUp')), { accelerator: 'Ctrl+Shift+Up' });
    assert.deepEqual(acceleratorFromKeyEvent(ev('´', { altKey: true }, 'KeyE')), { accelerator: 'Alt+E' });
    for (const e of [ev('Enter', { ctrlKey: true }, 'Enter'), ev('h', { altKey: true }, 'KeyH')]) {
        assert.ok(isUsableAccelerator(acceleratorFromKeyEvent(e).accelerator, 'linux'));
    }
});

// ---- A2: a hidden window must stay recoverable ----

function fakeWindow(state = {}) {
    const w = { visible: true, minimized: false, focused: false, destroyed: false, calls: [], ...state };
    return Object.assign(w, {
        isDestroyed: () => w.destroyed,
        isVisible: () => w.visible,
        isMinimized: () => w.minimized,
        hide: () => ((w.visible = false), w.calls.push('hide')),
        minimize: () => ((w.minimized = true), w.calls.push('minimize')),
        show: () => ((w.visible = true), w.calls.push('show')),
        restore: () => ((w.minimized = false), w.calls.push('restore')),
        focus: () => ((w.focused = true), w.calls.push('focus')),
    });
}

test('A2: without a registered global shortcut the toggle minimizes instead of hiding', () => {
    const w = fakeWindow();
    assert.equal(toggleWindowVisibility(w, { recoverable: false }), 'minimized');
    assert.deepEqual(w.calls, ['minimize']);
    assert.equal(toggleWindowVisibility(w, { recoverable: false }), 'shown');
    assert.equal(w.minimized, false);
    const h = fakeWindow();
    assert.equal(toggleWindowVisibility(h), 'hidden');
});

test('A2: showWindow brings a hidden, minimized window back and ignores destroyed ones', () => {
    const w = fakeWindow({ visible: false, minimized: true });
    assert.equal(showWindow(w), true);
    assert.deepEqual(w.calls, ['restore', 'show', 'focus']);
    assert.equal(showWindow(fakeWindow({ destroyed: true })), false);
    assert.equal(showWindow(null), false);
});

// ---- F6: "Answer last heard" ----

test('F6: "Answer last heard" is a global shortcut on a free combination, next to the hide shortcut', () => {
    const defaults = getDefaultKeybinds();
    assert.equal(defaults.answerLastHeard, process.platform === 'darwin' ? 'Cmd+Shift+Enter' : 'Ctrl+Shift+Enter');
    assert.equal(new Set(Object.values(defaults)).size, Object.keys(defaults).length, 'no two actions share a combination');

    const registered = new Map();
    const api = {
        register: (accel, cb) => !registered.has(accel) && Boolean(registered.set(accel, cb)),
        unregister: accel => registered.delete(accel),
        unregisterAll: () => registered.clear(),
    };
    let pressed = 0;
    const options = { globalShortcut: api, onAnswerLastHeard: () => pressed++ };
    updateKeybinds(null, options);
    assert.deepEqual([...registered.keys()].sort(), [defaults.toggleVisibility, defaults.answerLastHeard].sort());
    registered.get(defaults.answerLastHeard)();
    assert.equal(pressed, 1);

    // the two shortcuts can trade places
    updateKeybinds({ toggleVisibility: defaults.answerLastHeard, answerLastHeard: defaults.toggleVisibility }, options);
    assert.equal(registered.size, 2);
    registered.get(defaults.toggleVisibility)();
    assert.equal(pressed, 2);

    updateKeybinds({ answerLastHeard: 'A' }, options);
    assert.ok(registered.has(defaults.answerLastHeard), 'a bare key falls back to the default');
    unregisterGlobalShortcuts(api);
    assert.equal(registered.size, 0);
});
