const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { setupSingleInstance, registerAppLifecycle } = require('../src/utils/appLifecycle');

function fakeApp({ lock = true } = {}) {
    const app = new EventEmitter();
    app.quits = 0;
    app.requestSingleInstanceLock = () => lock;
    app.quit = () => app.quits++;
    return app;
}

function lifecycle(platform, { windows = true } = {}) {
    const app = fakeApp();
    const calls = [];
    registerAppLifecycle(app, {
        platform,
        createMainWindow: () => calls.push('create'),
        hasWindows: () => windows,
        showExistingWindow: () => calls.push('show'),
        stopAudio: () => calls.push('audio'),
        closeSessions: () => calls.push('sessions'),
        unregisterShortcuts: () => calls.push('shortcuts'),
    });
    return { app, calls };
}

test('C4: macOS window-all-closed and before-quit close the Vertex sessions and stop audio', () => {
    const { app, calls } = lifecycle('darwin');
    app.emit('window-all-closed');
    assert.deepEqual(calls, ['audio', 'sessions']);
    assert.equal(app.quits, 0, 'the app stays alive on macOS');
    calls.length = 0;
    app.emit('before-quit');
    assert.deepEqual(calls, ['audio', 'sessions']);
    app.emit('will-quit');
    assert.equal(calls.at(-1), 'shortcuts');
});

test('C4: other platforms also quit when the last window closes', () => {
    const { app, calls } = lifecycle('linux');
    app.emit('window-all-closed');
    assert.deepEqual(calls, ['audio', 'sessions']);
    assert.equal(app.quits, 1);
});

test('A2: activate re-shows a hidden window and only creates one when none exists', () => {
    const open = lifecycle('darwin', { windows: true });
    open.app.emit('activate');
    assert.deepEqual(open.calls, ['show']);
    const none = lifecycle('darwin', { windows: false });
    none.app.emit('activate');
    assert.deepEqual(none.calls, ['create']);
});

test('A9: the first instance keeps running and shows its window on a second launch', () => {
    const app = fakeApp({ lock: true });
    const shown = [];
    assert.equal(setupSingleInstance(app, () => shown.push('show')), true);
    assert.equal(app.quits, 0);
    app.emit('second-instance', {}, [], '/tmp');
    assert.deepEqual(shown, ['show']);
});

test('A9: a second instance quits immediately and starts nothing', () => {
    const app = fakeApp({ lock: false });
    assert.equal(setupSingleInstance(app, () => assert.fail('must not show')), false);
    assert.equal(app.quits, 1);
    assert.equal(app.listenerCount('second-instance'), 0);
});
