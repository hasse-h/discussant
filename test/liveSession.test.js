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

const { SpeechGate } = require('../src/utils/speechGate');

// level(t) -> RMS of the 100 ms chunk at t
function listen(ms, level, { onStall = () => {}, reacts = () => false } = {}) {
    let t = 1000;
    const gate = new SpeechGate({ now: () => t });
    const w = new LiveWatchdog({ onStall: s => (onStall(t, s), w.reset()), isSpeech: since => gate.speechSince(since - 1) > 0, now: () => t });
    let voiced = 0;
    for (; t < ms; t += 100) {
        if (gate.push(level(t), 100)) {
            voiced++;
            w.voicedAudio();
        }
        if (reacts(t)) w.serverMessage();
        if (t % 2000 === 0) w.check();
    }
    return { gate, voiced };
}

test('round 4: hum, noise, beeps and silence are not a stall, however long they last', () => {
    const jitter = t => 0.8 + 0.4 * Math.abs(Math.sin(t));
    for (const [name, level] of [
        ['silence', () => 0],
        ['hum', () => 0.03],
        ['room noise', t => 0.05 * jitter(t)],
        ['a beep every second', t => (t % 1000 < 200 ? 0.2 : 0)],
    ]) {
        const stalls = [];
        listen(400000, level, { onStall: t => stalls.push(t), reacts: t => t % 60000 === 0 });
        assert.deepEqual(stalls, [], name);
    }
});

test('round 4: speech over hum that the server ignores is still a stall, and its start is known', () => {
    const stalls = [];
    const { gate } = listen(60000, t => (t >= 40000 && t < 44000 && t % 500 < 400 ? 0.15 : 0.03), { onStall: t => stalls.push(t) });
    assert.equal(stalls.length, 1);
    assert.ok(stalls[0] > 44000 && stalls[0] <= 54000, String(stalls));
    assert.equal(gate.speechSince(0), 40000);
});

// Loud and soft syllables, 0.05-0.2, never quiet enough to show the background.
const SYLLABLES = [0.12, 0.2, 0.07, 0.15, 0.05, 0.18, 0.1, 0.06, 0.16, 0.09, 0.19, 0.05, 0.13];
const talking = t => SYLLABLES[(t / 100) % SYLLABLES.length];

// Feeds 100 ms chunks for each [ms, level(t)] part; returns the gate and what push() said, per part.
function hear(...parts) {
    let t = 1000;
    const gate = new SpeechGate({ now: () => t });
    const heard = parts.map(([ms, level]) => {
        const start = t;
        const flags = [];
        for (; t < start + ms; t += 100) flags.push(gate.push(level(t), 100));
        return { start, flags };
    });
    return { gate, heard };
}

test('speech gate: unbroken speech is speech from the first chunk after a reset, however long it lasts', () => {
    for (const gain of [0.4, 1, 2]) {
        const { gate, heard } = hear([60000, t => gain * talking(t)]);
        assert.ok(heard[0].flags.every(Boolean), `gain ${gain}`);
        assert.ok(gate.speechSince(59000) > 0, `gain ${gain}`);
    }
    const { gate, heard } = hear([5000, talking]);
    assert.ok(heard[0].flags.every(Boolean));
    assert.equal(gate.speechSince(0), 1000);
});

test('speech gate: unbroken speech after silence or room tone stays speech', () => {
    for (const background of [0, 0.004, 0.015]) {
        const { heard } = hear([5000, () => background], [25000, talking]);
        const { flags } = heard[1];
        assert.ok(flags.every(Boolean), `background ${background}`);
    }
});

test('speech gate: steady hum above the silence level is not speech once it is learned', () => {
    for (const hum of [0.015, 0.03, 0.06, 0.1]) {
        const { gate, heard } = hear([60000, t => hum * (1 + 0.1 * Math.sin(t))]);
        assert.ok(!heard[0].flags.slice(20).some(Boolean), `hum ${hum}`);
        assert.equal(gate.speechSince(0), 0, `hum ${hum}`);
    }
});

test('speech gate: speech over hum is speech, and the hum after it is not', () => {
    const hum = () => 0.02;
    const { gate, heard } = hear([10000, hum], [8000, t => 0.02 + talking(t)], [5000, hum]);
    const [before, speech, after] = heard;
    assert.ok(!before.flags.slice(20).some(Boolean));
    assert.ok(speech.flags.every(Boolean));
    assert.ok(!after.flags.some(Boolean));
    assert.equal(gate.speechSince(0), speech.start);
    assert.equal(gate.speechSince(after.start - 1), 0);
});

test('speech gate: pauses between words do not break detection', () => {
    for (const background of [0, 0.02]) {
        // 300 ms between phrases of 1.2 s, for longer than the background is remembered
        const inPause = t => t % 1500 >= 1200;
        const { heard } = hear([5000, () => background], [40000, t => background + (inPause(t) ? 0 : talking(t))]);
        const { start, flags } = heard[1];
        flags.forEach((speech, i) => inPause(start + i * 100) || assert.ok(speech, `background ${background}, chunk ${i}`));
    }
});
