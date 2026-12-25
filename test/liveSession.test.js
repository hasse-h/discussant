const test = require('node:test');
const assert = require('node:assert/strict');
const { singleFlight, connectWithTimeout, reconnectDelay, LiveWatchdog } = require('../src/utils/liveSession');

const sleep = ms => new Promise(r => setTimeout(r, ms));

test('singleFlight: concurrent starts share one call; later calls run again (M2)', async () => {
    let calls = 0;
    const start = singleFlight(async () => {
        calls++;
        await sleep(10);
        return { n: calls };
    });
    const [a, b] = await Promise.all([start(), start()]);
    assert.equal(calls, 1);
    assert.equal(a, b);
    assert.equal(start.isRunning(), false);
    await start();
    assert.equal(calls, 2);
});

test('singleFlight releases the guard after a failure', async () => {
    let calls = 0;
    const start = singleFlight(async () => {
        calls++;
        throw new Error('boom');
    });
    await assert.rejects(start(), /boom/);
    await assert.rejects(start(), /boom/);
    assert.equal(calls, 2);
});

test('connectWithTimeout rejects a hung setup and closes the session if it arrives late (H5)', async () => {
    const session = {
        closed: false,
        close() {
            this.closed = true;
        },
    };
    const late = sleep(40).then(() => session);
    await assert.rejects(connectWithTimeout(late, 10), /did not complete/);
    await sleep(50);
    assert.equal(session.closed, true);
    const ok = { close() {} };
    assert.equal(await connectWithTimeout(Promise.resolve(ok), 100), ok);
});

test('reconnect: first retry immediate, then exponential backoff (H5)', () => {
    assert.deepEqual(
        [1, 2, 3, 4, 5, 6].map(a => reconnectDelay(a)),
        [0, 1000, 2000, 4000, 8000, 8000]
    );
});

test('watchdog fires only when speech streams and the server stays silent (H5)', () => {
    let t = 0;
    const stalls = [];
    const w = new LiveWatchdog({ onStall: ms => stalls.push(ms), stallMs: 40000, voicedWindowMs: 5000, now: () => t });
    t = 60000;
    assert.equal(w.check(), false, 'silence on both sides is fine');
    w.serverMessage();
    t = 90000;
    w.voicedAudio();
    assert.equal(w.check(), false, 'server spoke 30 s ago');
    t = 101000;
    w.voicedAudio();
    assert.equal(w.check(), true);
    assert.equal(stalls.length, 1);
    assert.equal(w.check(), false, 'one report per stall window');
});

const { PauseReconnect, parseTimeLeftMs } = require('../src/utils/liveSession');

test('F1: the watchdog fires after a question that is followed by silence, within about 12 s', () => {
    let t = 0;
    const stalls = [];
    const w = new LiveWatchdog({ onStall: ms => stalls.push(ms), now: () => t });
    t = 1000;
    w.voicedAudio(); // one question, then everybody waits for an answer
    t = 11000;
    assert.equal(w.check(), false);
    t = 12500;
    assert.equal(w.check(), true);
    assert.equal(stalls.length, 1);
});

test('F1: the watchdog gives the server time to react to the first words after a long silence', () => {
    let t = 0;
    const w = new LiveWatchdog({ onStall() {}, now: () => t });
    t = 300000;
    assert.equal(w.check(), false, 'mutual silence is never a stall');
    w.voicedAudio();
    t += 2000;
    assert.equal(w.check(), false);
    w.serverMessage();
    t += 60000;
    assert.equal(w.check(), false, 'the server heard it');
});

test('F1: sound the server never reacts to (hold music) backs off instead of reconnecting forever', () => {
    let t = 0;
    const stalls = [];
    const w = new LiveWatchdog({ onStall: () => (stalls.push(t), w.reset()), now: () => t });
    for (; t < 200000; t += 1000) {
        w.voicedAudio();
        w.check();
    }
    assert.ok(stalls.length <= 4, `${stalls.length} reconnects in 200 s`);
    w.serverMessage(false); // setup of the new session is not proof that it hears anything
    assert.ok(w.backoff > 1);
    w.serverMessage();
    assert.equal(w.backoff, 1);
});

test('F7: GoAway time left is parsed, with a safe default', () => {
    assert.equal(parseTimeLeftMs('9.5s'), 9500);
    assert.equal(parseTimeLeftMs('60s'), 60000);
    for (const bad of [undefined, '', 'soon', 12]) assert.equal(parseTimeLeftMs(bad), 5000);
});

test('F7: a scheduled reconnect waits for a speech pause, or for the deadline when nobody pauses', t => {
    t.mock.timers.enable({ apis: ['setInterval'] });
    let clock = 0;
    let paused = false;
    let reconnects = 0;
    const p = new PauseReconnect({ isPaused: () => paused, reconnect: () => reconnects++, now: () => clock });
    const advance = ms => {
        for (let i = 0; i < ms; i += 100) {
            clock += 100;
            t.mock.timers.tick(100);
        }
    };
    p.schedule(20000);
    p.schedule(20000); // a repeated GoAway does not start a second one
    advance(5000);
    assert.equal(reconnects, 0, 'still speaking');
    paused = true;
    advance(100);
    advance(30000);
    assert.equal(reconnects, 1);

    paused = false;
    p.schedule(10000);
    advance(6900);
    assert.equal(reconnects, 1);
    advance(200);
    assert.equal(reconnects, 2, '3 s before the server closes');

    p.schedule(10000);
    p.cancel();
    advance(20000);
    assert.equal(reconnects, 2);
});
