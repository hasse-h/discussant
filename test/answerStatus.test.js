require('./setup');
const test = require('node:test');
const assert = require('node:assert/strict');
const { STATUS, SKIPPED_MS, NO_ANSWER_MS, createStatusGate } = require('../src/utils/answerStatus');
const { createCascade } = require('../src/utils/vertexCascade');
const { DiscussionMemory } = require('../src/utils/discussionMemory');

const part = text => ({ candidates: [{ content: { parts: [{ text }] } }] });
const settle = async () => {
    for (let i = 0; i < 50; i++) await Promise.resolve();
    await new Promise(setImmediate);
};

// A cascade behind the real status gate; each request waits until the test feeds it.
function setup(t, extra = {}) {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const statuses = [];
    const events = [];
    const streams = [];
    const gate = createStatusGate((ch, text) => ch === 'update-status' && statuses.push(text));
    const cascade = createCascade({
        memory: new DiscussionMemory(),
        send: gate,
        saveTurn() {},
        getSettings: () => ({ cascadeModel: 'gemini-helium', thinkingLevel: 'MINIMAL', hedgeMs: 0 }),
        getSystemPrompt: () => 'SYS',
        logEvent: (type, data) => events.push([type, data]),
        getClient: () => ({
            models: {
                generateContentStream: async () => {
                    const s = { chunks: [], wake: null };
                    const next = () => new Promise(r => (s.wake = r));
                    s.push = async c => (s.chunks.push(c), s.wake?.(), settle());
                    streams.push(s);
                    return (async function* () {
                        for (;;) {
                            while (!s.chunks.length) await next();
                            const c = s.chunks.shift();
                            if (c === 'end') return;
                            if (c instanceof Error) throw c;
                            yield c;
                        }
                    })();
                },
            },
        }),
        ...extra,
    });
    return { cascade, statuses, events, streams, gate };
}

test('Listening -> Thinking… -> Answering… -> Listening; Answering only once text is visible', async t => {
    const f = setup(t);
    f.cascade.answerInBackground('Why Redis?');
    await settle();
    assert.deepEqual(f.statuses, [STATUS.THINKING]);
    await f.streams[0].push(part('[NO'));
    await f.streams[0].push({ candidates: [{ content: { parts: [{ text: 'hmm', thought: true }] } }] });
    assert.deepEqual(f.statuses, [STATUS.THINKING], 'held text is not an answer yet');
    await f.streams[0].push(part(' is what I would say.'));
    assert.deepEqual(f.statuses, ['Thinking…', 'Answering…']);
    await f.streams[0].push('end');
    assert.deepEqual(f.statuses, ['Thinking…', 'Answering…', 'Listening...']);
    t.mock.timers.tick(10000);
    assert.equal(f.statuses.length, 3);
});

test('Thinking… -> Skipped -> (2 s) -> Listening, also for a turn that may need no answer', async t => {
    const f = setup(t);
    f.cascade.answerInBackground('Did you have a good Christmas?', { decide: true });
    await settle();
    await f.streams[0].push(part('[NO_RESPONSE]'));
    await f.streams[0].push('end');
    assert.deepEqual(f.statuses, ['Thinking…', 'Skipped']);
    t.mock.timers.tick(SKIPPED_MS - 1);
    assert.equal(f.statuses.at(-1), 'Skipped');
    t.mock.timers.tick(1);
    assert.deepEqual(f.statuses, ['Thinking…', 'Skipped', 'Listening...']);
    assert.equal(SKIPPED_MS, 2000);
});

test('small talk settled without the model is shown as Skipped and logged', async t => {
    const f = setup(t);
    f.cascade.batcher.push('Can you hear us okay?');
    assert.deepEqual(f.statuses, ['Skipped']);
    assert.equal(f.streams.length, 0);
    assert.equal(f.events[0][1].outcome, 'skipped');
});

test('a new turn cancels the Skipped timer', async t => {
    const f = setup(t);
    f.cascade.answerInBackground('small talk?');
    await settle();
    await f.streams[0].push(part('[NO_RESPONSE]'));
    await f.streams[0].push('end');
    t.mock.timers.tick(1500);
    f.cascade.answerInBackground('Why Kafka?');
    await settle();
    t.mock.timers.tick(5000);
    assert.deepEqual(f.statuses, ['Thinking…', 'Skipped', 'Thinking…']);
    f.cascade.stop();
});

test('a skipped remark does not hide that another question is being answered', async t => {
    const f = setup(t);
    f.cascade.answerInBackground('Why Redis?');
    await settle();
    await f.streams[0].push(part('Because it '));
    f.cascade.answerInBackground('a remark that asks nothing', { decide: true });
    await settle();
    await f.streams[1].push(part('[NO_RESPONSE]'));
    await f.streams[1].push('end');
    assert.equal(f.statuses.at(-1), 'Answering…');
    assert.ok(!f.statuses.includes('Skipped'));
    f.cascade.stop();
});

test('Thinking… -> No answer (timeout) -> Listening, logged as a timeout', async t => {
    const f = setup(t, { answerTimeoutMs: 9000 });
    f.cascade.answerInBackground('Why Redis?');
    await settle();
    t.mock.timers.tick(9000);
    await settle();
    assert.deepEqual(f.statuses, ['Thinking…', 'No answer (timeout)']);
    t.mock.timers.tick(NO_ANSWER_MS);
    assert.deepEqual(f.statuses, ['Thinking…', 'No answer (timeout)', 'Listening...']);
    const [type, data] = f.events.at(-1);
    assert.equal(type, 'answer.latency');
    assert.equal(data.outcome, 'timeout');
    assert.match(data.error, /stopped responding/);
});

test('an error keeps its reason, is logged, and gives way to Listening', async t => {
    const f = setup(t);
    f.cascade.answerInBackground('Why Redis?');
    await settle();
    await f.streams[0].push(new Error('UNAUTHENTICATED'));
    assert.deepEqual(f.statuses, ['Thinking…', 'Answer error: UNAUTHENTICATED']);
    assert.equal(f.events.at(-1)[1].outcome, 'error');
    t.mock.timers.tick(NO_ANSWER_MS);
    assert.equal(f.statuses.at(-1), 'Listening...');
});

test('gate: another status or the end of the session cancels the pending return to Listening', t => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const sent = [];
    const gate = createStatusGate((ch, d) => sent.push([ch, d]));
    gate('update-status', 'Skipped');
    gate('new-response', 'x'); // other channels do not matter
    gate('update-status', 'Reconnecting... (1/5)');
    t.mock.timers.tick(10000);
    assert.equal(sent.at(-1)[1], 'Reconnecting... (1/5)');
    gate('update-status', 'No answer (timeout)');
    gate.cancel();
    t.mock.timers.tick(10000);
    assert.equal(sent.at(-1)[1], 'No answer (timeout)');
});

test('gate: a connection notice neither ends "Skipped" early nor stops its timer', t => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const sent = [];
    const gate = createStatusGate((ch, d) => sent.push(d));
    gate('update-status', 'Skipped');
    t.mock.timers.tick(500);
    gate('update-status', 'Reconnecting... (1/5)');
    gate('update-status', 'Reconnected! Listening...');
    t.mock.timers.tick(SKIPPED_MS - 501);
    assert.equal(sent.at(-1), 'Reconnected! Listening...');
    t.mock.timers.tick(1);
    assert.deepEqual(sent, ['Skipped', 'Reconnecting... (1/5)', 'Reconnected! Listening...', 'Listening...']);
    gate('update-status', 'Thinking…');
    gate('update-status', 'Reconnected! Listening...');
    t.mock.timers.tick(10000);
    assert.equal(sent.length, 6, 'nothing ends "Thinking…" but the turn itself');
});
