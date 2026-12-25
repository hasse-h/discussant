const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { PowerState, LOCK_CHECK_MS } = require('../src/utils/powerState');
const { HelperSupervisor, AudioMonitor } = require('../src/utils/audioHealth');

const settle = async () => {
    for (let i = 0; i < 5; i++) await Promise.resolve();
};

function setup({ keepAwake = true } = {}) {
    const monitor = Object.assign(new EventEmitter(), { idle: 'active', getSystemIdleState: () => monitor.idle });
    const f = { monitor, keepAwake, events: [], blockers: new Set(), started: 0 };
    f.power = new PowerState({
        getPowerMonitor: () => monitor,
        getPowerSaveBlocker: () => ({ start: () => (f.blockers.add(++f.started), f.started), stop: id => f.blockers.delete(id) }),
        keepDisplayAwake: () => f.keepAwake,
        onPause: reason => f.events.push(reason),
        onResume: () => f.events.push('resume'),
    });
    f.emit = (event, idle) => {
        if (idle) monitor.idle = idle;
        monitor.emit(event);
    };
    return f;
}

test('lock, sleep, wake and unlock pause once and resume once', t => {
    t.mock.timers.enable({ apis: ['setInterval'] });
    const f = setup();
    f.power.start();
    f.emit('lock-screen', 'locked');
    f.emit('suspend');
    f.emit('resume'); // awake again, but still on the lock screen
    assert.equal(f.power.isPaused(), true);
    f.emit('unlock-screen', 'active');
    assert.deepEqual(f.events, ['Paused, screen locked', 'Paused, computer asleep', 'Paused, screen locked', 'resume']);

    f.events.length = 0;
    f.emit('suspend');
    f.emit('resume'); // no password needed
    assert.deepEqual(f.events, ['Paused, computer asleep', 'resume']);
    f.power.stop();
});

test('a missed unlock event does not leave the session paused; a session can start on a locked screen', t => {
    t.mock.timers.enable({ apis: ['setInterval'] });
    const f = setup();
    f.monitor.idle = 'locked';
    f.power.start();
    assert.deepEqual(f.events, ['Paused, screen locked']);
    t.mock.timers.tick(LOCK_CHECK_MS);
    assert.equal(f.power.isPaused(), true);
    f.monitor.idle = 'active';
    t.mock.timers.tick(LOCK_CHECK_MS);
    assert.deepEqual(f.events, ['Paused, screen locked', 'resume']);
    f.power.stop();
});

test('fast user switching pauses and resumes', () => {
    const f = setup();
    f.power.start();
    f.emit('user-did-resign-active');
    f.emit('user-did-become-active');
    assert.deepEqual(f.events, ['Paused, screen locked', 'resume']);
    f.power.stop();
});

test('stop() removes every listener and releases the display; start() twice stacks nothing', () => {
    const f = setup();
    f.power.start();
    const count = () => f.monitor.eventNames().reduce((n, e) => n + f.monitor.listenerCount(e), 0);
    const listeners = count();
    f.power.start();
    assert.equal(count(), listeners);
    assert.equal(f.blockers.size, 1);
    f.power.stop();
    f.power.stop();
    assert.equal(count(), 0);
    assert.equal(f.blockers.size, 0);
    assert.equal(f.power.isPaused(), false);
});

test('the display setting applies during a session only', () => {
    const f = setup({ keepAwake: false });
    f.power.start();
    assert.equal(f.started, 0);
    f.keepAwake = true;
    f.power.applyDisplaySetting();
    f.power.applyDisplaySetting();
    assert.equal(f.blockers.size, 1);
    f.keepAwake = false;
    f.power.applyDisplaySetting();
    assert.equal(f.blockers.size, 0);
    f.power.stop();
    f.keepAwake = true;
    f.power.applyDisplaySetting();
    assert.equal(f.blockers.size, 0, 'no session');
});

function supervisor(t, results) {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const f = { launches: 0, downs: [] };
    f.s = new HelperSupervisor({ launch: async () => (f.launches++, results.shift() ?? false), onDown: d => f.downs.push(d.delayMs), now: () => 0 });
    f.advance = async ms => {
        t.mock.timers.tick(ms);
        await settle();
    };
    return f;
}

test('supervisor: no launches while paused, then backoff from the short delay after resume()', async t => {
    const f = supervisor(t, [true, false, false, true]);
    await f.s.start();
    f.s.pause();
    f.s.down('exited');
    f.s.down('exited again');
    await f.advance(600000);
    assert.equal(f.launches, 1);
    assert.deepEqual(f.downs, [null], 'reported once');

    f.s.resume();
    await f.advance(500); // fails
    await f.advance(1000); // fails
    await f.advance(2000); // runs
    assert.equal(f.launches, 4);
    assert.deepEqual(f.downs, [null, 1000, 2000]);
});

test('supervisor: a pause during a pending restart keeps it for later; a healthy helper is left alone', async t => {
    const f = supervisor(t, [true, true]);
    await f.s.start();
    f.s.pause();
    f.s.resume();
    await f.advance(60000);
    assert.equal(f.launches, 1);

    f.s.down('exited');
    f.s.pause();
    await f.advance(60000);
    assert.equal(f.launches, 1);
    f.s.resume();
    await f.advance(500);
    assert.equal(f.launches, 2);
});

test('supervisor: stop() while paused means resume() restarts nothing', async t => {
    const f = supervisor(t, [true]);
    await f.s.start();
    f.s.pause();
    f.s.down('exited');
    f.s.stop();
    f.s.resume();
    await f.advance(60000);
    assert.equal(f.launches, 1);
});

test('supervisor: a launch that fails after stop() and start() does not disturb the new run', async () => {
    const pending = [];
    const s = new HelperSupervisor({ launch: () => new Promise(resolve => pending.push(resolve)), now: () => 0 });
    const first = s.start();
    s.stop();
    const second = s.start();
    pending[1](true);
    assert.equal(await second, true);
    pending[0](false);
    assert.equal(await first, false);
    assert.equal(s.wanted, true, 'the running helper is still supervised');
    assert.equal(s.timer, null);
});

test('monitor: "paused" replaces "lost" and never reports a stale helper; after resume() a silent helper is found quickly', () => {
    let clock = 0;
    let stale = 0;
    const sent = [];
    const m = new AudioMonitor({ send: s => sent.push(s), onStale: () => stale++, now: () => clock });
    m.pause('Paused, screen locked');
    clock = 3600000;
    m.tick();
    assert.deepEqual(sent.at(-1), { state: 'paused', level: 0, reason: 'Paused, screen locked' });
    assert.equal(stale, 0);

    m.resume();
    clock += 1000;
    m.tick();
    assert.equal(sent.at(-1).state, 'lost');
    assert.equal(stale, 0, 'a moment to deliver the first chunk');
    clock += 2000;
    m.tick();
    assert.equal(stale, 1);
    m.chunk(0.1);
    m.tick();
    assert.equal(sent.at(-1).state, 'ok');
});
