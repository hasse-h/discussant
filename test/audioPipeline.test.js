const test = require('node:test');
const assert = require('node:assert/strict');
const { convertStereoToMono, resamplePcm16, parsePcmRate, rmsLevel, PcmRingBuffer, AudioSender } = require('../src/utils/audioPipeline');

const pcm16 = samples => {
    const b = Buffer.alloc(samples.length * 2);
    samples.forEach((v, i) => b.writeInt16LE(v, i * 2));
    return b;
};
const read = b => Array.from({ length: b.length / 2 }, (_, i) => b.readInt16LE(i * 2));
const sleep = ms => new Promise(r => setTimeout(r, ms));

test('stereo to mono averages both channels (M3)', () => {
    assert.deepEqual(read(convertStereoToMono(pcm16([100, 300, -200, 0, 32767, 32767, -32768, -32768]))), [200, -100, 32767, -32768]);
    // right-only audio is no longer dropped
    assert.deepEqual(read(convertStereoToMono(pcm16([0, 1000]))), [500]);
});

test('24 kHz -> 16 kHz resampling: length, DC level and chunk continuity (H3)', () => {
    const chunk = pcm16(new Array(2400).fill(1234)); // 100 ms at 24 kHz
    const out = resamplePcm16(chunk, 24000, 16000);
    assert.equal(out.length, 1600 * 2); // 100 ms at 16 kHz
    assert.ok(read(out).every(v => v === 1234));
    // a ramp stays monotonic and in range
    const ramp = read(resamplePcm16(pcm16(Array.from({ length: 240 }, (_, i) => i * 100)), 24000, 16000));
    assert.equal(ramp.length, 160);
    assert.ok(ramp.every((v, i) => i === 0 || v > ramp[i - 1]));
    assert.equal(resamplePcm16(chunk, 16000, 16000), chunk);
});

test('renderer mime types are validated', () => {
    assert.equal(parsePcmRate('audio/pcm;rate=24000'), 24000);
    assert.equal(parsePcmRate('audio/pcm;rate=16000'), 16000);
    assert.equal(parsePcmRate('audio/pcm'), 16000);
    assert.equal(parsePcmRate('audio/pcm;rate=999999'), null);
    assert.equal(parsePcmRate('text/html'), null);
    assert.equal(parsePcmRate(undefined), null);
});

test('rms level separates silence from speech', () => {
    assert.equal(rmsLevel(pcm16(new Array(100).fill(0))), 0);
    assert.ok(rmsLevel(pcm16(new Array(100).fill(8000))) > 0.2);
});

test('PCM ring buffer drops oldest beyond capacity (H5)', () => {
    const ring = new PcmRingBuffer(10);
    for (let i = 1; i <= 5; i++) ring.push(Buffer.alloc(4, i));
    assert.equal(ring.bytes, 8);
    assert.deepEqual(
        ring.drain().map(b => b[0]),
        [4, 5]
    );
    assert.equal(ring.length, 0);
});

test('AudioSender sends one at a time, buffers while disconnected and replays in order after reconnect (H5, M3)', async () => {
    let session = null;
    const got = [];
    const sender = new AudioSender(() => session, { maxBytes: 3 * 4 });
    const chunk = n => Buffer.alloc(4, n);
    sender.push(chunk(1)); // no session yet: buffered
    sender.push(chunk(2));
    assert.equal(sender.pending.length, 2);

    let inFlight = 0;
    let maxInFlight = 0;
    session = {
        sendRealtimeInput: async ({ audio }) => {
            maxInFlight = Math.max(maxInFlight, ++inFlight);
            await sleep(2);
            inFlight--;
            got.push(Buffer.from(audio.data, 'base64')[0]);
            assert.equal(audio.mimeType, 'audio/pcm;rate=16000');
        },
    };
    sender.flush();
    sender.push(chunk(3));
    await sleep(30);
    assert.deepEqual(got, [1, 2, 3]);
    assert.equal(maxInFlight, 1, 'no pile-up of concurrent sends');

    // a failed send keeps the chunk for replay
    session = {
        sendRealtimeInput: async () => {
            throw new Error('socket closed');
        },
    };
    sender.push(chunk(4));
    await sleep(5);
    assert.equal(sender.pending.length, 1);
    // cap: drop oldest while disconnected
    session = null;
    for (let i = 5; i <= 8; i++) sender.push(chunk(i));
    assert.deepEqual(
        sender.pending.chunks.map(b => b[0]),
        [6, 7, 8]
    );
});

test('F1: about 30 s of audio is kept while there is no session', () => {
    const sender = new AudioSender(() => null);
    for (let i = 0; i < 400; i++) sender.push(Buffer.alloc(3200)); // 40 s in 100 ms chunks
    assert.equal(sender.pending.length, 300);
});

test('F1: audio a dead session never reacted to is replayed before the audio waiting behind it', async () => {
    let clock = 0;
    let got = [];
    const session = { sendRealtimeInput: async ({ audio }) => got.push(Buffer.from(audio.data, 'base64')[0]) };
    const sender = new AudioSender(() => session, { now: () => clock });
    for (let i = 1; i <= 4; i++) {
        clock = i * 1000;
        sender.push(Buffer.alloc(4, i));
        await sleep(1);
    }
    assert.deepEqual(got, [1, 2, 3, 4]);
    sender.paused = true;
    sender.requeueSince(3000);
    sender.push(Buffer.alloc(4, 5));
    got = [];
    sender.flush();
    await sleep(5);
    assert.deepEqual(got, [3, 4, 5]);

    sender.requeueSince(0);
    assert.equal(sender.pending.length, 0, 'nothing unheard: nothing replayed');
});

test('AudioSender reports a failing session once, keeps the audio, and reports again after a recovery', async () => {
    let broken = true;
    const errors = [];
    const sent = [];
    const session = {
        sendRealtimeInput: async m => {
            if (broken) throw new Error('socket gone');
            sent.push(m);
        },
    };
    const sender = new AudioSender(() => session, { onError: e => errors.push(e.message) });
    const push = async () => {
        sender.push(Buffer.alloc(2));
        await new Promise(r => setImmediate(r));
    };
    await push();
    await push();
    assert.deepEqual(errors, ['socket gone']);
    broken = false;
    await push();
    assert.equal(sent.length, 3);
    broken = true;
    await push();
    assert.equal(errors.length, 2);
});
