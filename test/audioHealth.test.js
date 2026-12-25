const test = require('node:test');
const assert = require('node:assert/strict');
const { HelperSupervisor, AudioMonitor, meterLevel } = require('../src/utils/audioHealth');

const settle = async () => {
    for (let i = 0; i < 5; i++) await Promise.resolve();
};

test('F1: a dead audio helper is restarted with backoff until it runs again', async t => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    let clock = 0;
    const launches = [];
    const downs = [];
    const results = [true, false, false, true, true];
    const s = new HelperSupervisor({
        launch: async () => (launches.push(clock), results.shift()),
        onDown: d => downs.push(d.delayMs),
        now: () => clock,
    });
    const advance = async ms => {
        clock += ms;
        t.mock.timers.tick(ms);
        await settle();
    };
    assert.equal(await s.start(), true);

    s.down('exited');
    s.down('exited twice'); // reported once while a restart is pending
    await advance(500); // fails
    await advance(1000); // fails
    await advance(2000); // runs
    assert.deepEqual(downs, [500, 1000, 2000]);
    assert.deepEqual(launches, [0, 500, 1500, 3500]);

    clock += 60000; // stable for a while: the next loss starts from the short delay again
    s.down('exited');
    assert.equal(downs.at(-1), 500);
});

test('F1: the restart delay is capped, and stop() ends restarting', async t => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const downs = [];
    let launches = 0;
    const s = new HelperSupervisor({ launch: async () => ++launches === 1, onDown: d => downs.push(d.delayMs), now: () => 0 });
    await s.start();
    s.down('exited');
    for (let i = 0; i < 6; i++) {
        t.mock.timers.tick(10000);
        await settle();
    }
    assert.equal(downs.at(-1), 10000);
    const before = launches;
    s.stop();
    t.mock.timers.tick(60000);
    await settle();
    s.down('late exit');
    t.mock.timers.tick(60000);
    await settle();
    assert.equal(launches, before);
});

test('F1: a helper that never starts is reported to the caller and not retried', async () => {
    const s = new HelperSupervisor({
        launch: async () => {
            throw new Error('ENOENT');
        },
    });
    assert.equal(await s.start(), false);
    s.down('exited');
    assert.equal(s.timer, null);
});

test('F1: the monitor reports level, "lost" on a helper exit or missing chunks, and recovery', () => {
    let clock = 0;
    const sent = [];
    let stale = 0;
    const m = new AudioMonitor({ send: s => sent.push(s), onStale: () => stale++, now: () => clock });
    m.chunk(0.1);
    m.chunk(0.01);
    m.tick();
    assert.equal(sent.at(-1).state, 'ok');
    assert.equal(sent.at(-1).level, meterLevel(0.1), 'the loudest chunk since the last report');

    m.chunk(0); // digital silence is still audio arriving
    m.tick();
    assert.deepEqual(sent.at(-1), { state: 'ok', level: 0, reason: '' });

    clock += 3000;
    m.tick();
    assert.equal(sent.at(-1).state, 'lost');
    clock += 7000;
    m.tick();
    m.tick();
    assert.equal(stale, 1, 'one restart request per outage');

    m.down('Audio helper stopped');
    m.tick();
    assert.deepEqual(sent.at(-1), { state: 'lost', level: 0, reason: 'Audio helper stopped' });
    m.chunk(0.2);
    m.tick();
    assert.equal(sent.at(-1).state, 'ok');
});

test('F1: meterLevel maps RMS to a visible 0..1 decibel scale', () => {
    assert.equal(meterLevel(0), 0);
    assert.equal(meterLevel(1), 1);
    assert.ok(meterLevel(0.01) > 0.3 && meterLevel(0.01) < 0.35);
    assert.equal(meterLevel(0.0001), 0);
});
