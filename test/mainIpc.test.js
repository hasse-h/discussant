// The real src/index.js and src/preload.js with Electron stubbed out.
require('./setup');
const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const Module = require('module');

const handlers = {};
const ipcRenderer = Object.assign(new EventEmitter(), { invoke: async () => {}, send() {} });
let api = null;
let ready = null;
const electron = {
    app: Object.assign(new EventEmitter(), {
        setName() {},
        quit() {},
        isReady: () => true,
        requestSingleInstanceLock: () => true,
        whenReady: () => ({ then: fn => (ready = fn) }),
    }),
    BrowserWindow: { getAllWindows: () => [] },
    ipcMain: { handle: (channel, fn) => (handlers[channel] = fn), on() {} },
    contextBridge: { exposeInMainWorld: (name, value) => (api = value) },
    ipcRenderer,
    webUtils: {},
    desktopCapturer: { getSources: async () => [] },
};
const origLoad = Module._load;
Module._load = function (request, ...rest) {
    if (request === 'electron') return electron;
    if (request === 'electron-squirrel-startup') return false;
    if (request === './utils/window') return { createWindow: () => ({}), updateKeybinds() {}, unregisterGlobalShortcuts() {}, showWindow() {} };
    return origLoad.call(this, request, ...rest);
};

test('a failed write is reported to the renderer as a failure', async t => {
    t.mock.method(console, 'error', () => {});
    const storage = require('../src/storage');
    require('../src/index');
    await ready();
    for (const [channel, fn, args] of [
        ['storage:save-session', 'saveSession', ['1', {}]],
        ['storage:update-preference', 'updatePreference', ['fontSize', 20]],
        ['storage:set-keybinds', 'setKeybinds', [null]],
    ]) {
        const write = t.mock.method(storage, fn, () => false);
        const result = await handlers[channel]({}, ...args);
        assert.equal(result.success, false, channel);
        assert.match(result.error, /Could not write/);
        write.mock.mockImplementation(() => true);
        assert.equal((await handlers[channel]({}, ...args)).success, true, channel);
    }
});

test('preload: unsubscribing forgets the listener, so closed views are not kept alive', t => {
    require('../src/preload');
    const listener = () => {};
    const off = api.on('update-status', listener);
    assert.equal(ipcRenderer.listenerCount('update-status'), 1);
    off();
    assert.equal(ipcRenderer.listenerCount('update-status'), 0);
    // removeListener only reaches ipcRenderer for a listener the preload still holds.
    const removed = t.mock.method(ipcRenderer, 'removeListener');
    api.removeListener('update-status', listener);
    assert.equal(removed.mock.callCount(), 0);
});
