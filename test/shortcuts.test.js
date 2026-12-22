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
