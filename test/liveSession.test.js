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
