require('./setup');
const test = require('node:test');
const assert = require('node:assert/strict');
const { looksComplete, createCascade } = require('../src/utils/vertexCascade');
const { DiscussionMemory } = require('../src/utils/discussionMemory');

const sleep = ms => new Promise(r => setTimeout(r, ms));
const part = text => ({ candidates: [{ content: { parts: [{ text }] } }] });
const questionOf = req => /<(?:latest_utterance|chat_message)>(.*?)<\//.exec(req.contents[0].parts[0].text)[1];

function setup({ answerMs = 5, fail = () => null, ...extra } = {}) {
    const f = { requests: [], sent: [], saved: [], events: [], memory: new DiscussionMemory() };
    f.c = createCascade({
        memory: f.memory,
        send: (ch, d) => f.sent.push([ch, d]),
        saveTurn: (q, a, meta) => f.saved.push([q, a, meta]),
        saveInterrupted: (q, a) => f.saved.push([q, a, 'interrupted']),
        logEvent: (type, data) => f.events.push([type, data]),
        getSettings: () => ({ cascadeModel: 'gemini-helium', thinkingLevel: 'MINIMAL', speculateMs: 20 }),
        getSystemPrompt: () => 'SYS',
        getClient: () => ({
            models: {
                generateContentStream: async req => {
                    f.requests.push(req);
                    const error = fail(f.requests.length);
                    if (error) throw error;
                    return (async function* () {
                        await sleep(answerMs);
                        yield part(`Answer to ${questionOf(req)}`);
                    })();
                },
            },
        }),
        ...extra,
    });
    f.shown = () => f.sent.filter(([ch]) => /-response$/.test(ch)).map(([, d]) => d);
    f.statuses = () => f.sent.filter(([ch]) => ch === 'update-status').map(([, d]) => d);
    f.asked = () => f.requests.map(questionOf);
    return f;
}

test('only a complete question or request gets a head start', () => {
    for (const t of ['What is a transformer?', 'Great. Tell me about your current role.', 'How would you handle late events here'])
        assert.ok(looksComplete(t), t);
    for (const t of [
        'What is',
        'How would you',
        'How would you judge the quality of the',
        'What would you do if,',
        'Thanks, that sounds good.',
        'Can you hear us okay?',
        'What about...',
        '',
    ])
        assert.ok(!looksComplete(t), t);
});

test('the request starts in the pause; nothing is shown or saved until the turn ends, then the answer is there at once', async () => {
    const f = setup();
    f.c.batcher.hear('What is a');
    await sleep(30);
    assert.equal(f.requests.length, 0);
    f.c.batcher.hear('What is a transformer?');
    f.c.batcher.hear('What is a transformer?'); // the recogniser repeats itself
    await sleep(50);
    assert.deepEqual(f.asked(), ['What is a transformer?']);
    assert.deepEqual(f.statuses(), ['Thinking…']);
    assert.deepEqual([f.shown(), f.saved, f.memory.getTurnCount()], [[], [], 0]);

    f.c.batcher.push('what is a Transformer?'); // the final transcript differs only in case
    assert.deepEqual(f.shown(), ['Answer to What is a transformer?']);
    await sleep(5);
    assert.equal(f.requests.length, 1);
    assert.equal(f.saved.length, 1);
    assert.equal(f.saved[0][0], 'what is a Transformer?');
    assert.equal(f.saved[0][2].latency.speculative, true);
    assert.deepEqual(f.memory.getSnapshot().transcript.map(e => e.speaker), ['other_party', 'assistant']); // prettier-ignore
    assert.equal(f.statuses().at(-1), 'Listening...');
});

test('the speaker goes on: the head start is aborted without a trace and the whole question is answered', async () => {
    const f = setup({ answerMs: 10 });
    f.c.batcher.hear('How would you test it?');
    await sleep(45);
    assert.equal(f.requests.length, 1);
    f.c.batcher.hear('How would you test it? And how would you roll it out?');
    assert.equal(f.requests[0].config.abortSignal.aborted, true);
    assert.equal(f.statuses().at(-1), 'Listening...');
    assert.equal(f.events.at(-1)[0], 'answer.speculation_cancelled');
    f.c.batcher.push('How would you test it? And how would you roll it out?');
    await sleep(30);
    assert.deepEqual(f.shown(), ['Answer to How would you test it? And how would you roll it out?']);
    assert.deepEqual(f.saved.map(([q]) => q), ['How would you test it? And how would you roll it out?']); // prettier-ignore
    assert.ok(!f.statuses().some(s => /error|No answer/i.test(s)));
});

test('a final transcript with other words replaces the head start', async () => {
    const f = setup({ answerMs: 40 });
    f.c.batcher.hear('What is a transformer?');
    await sleep(30);
    f.c.batcher.push('What is a transducer?');
    await sleep(60);
    assert.deepEqual(f.asked(), ['What is a transformer?', 'What is a transducer?']);
    assert.deepEqual(f.shown(), ['Answer to What is a transducer?']);
});

test('a two-part question: each finished part gets its own answer, the second does not cut the first', async () => {
    const f = setup({ answerMs: 30 });
    f.c.batcher.hear('First, which metrics would you use?');
    await sleep(25);
    f.c.batcher.push('First, which metrics would you use?');
    await sleep(50);
    f.c.batcher.hear('And second, how would you test it?');
    await sleep(25);
    f.c.batcher.push('And second, how would you test it?');
    await sleep(50);
    assert.equal(f.requests.length, 2);
    assert.deepEqual(f.saved.map(([q, a]) => [q, a.startsWith('Answer to')]), [['First, which metrics would you use?', true], ['And second, how would you test it?', true]]); // prettier-ignore
});

test('a failed head start is silent; the finished turn asks again', async () => {
    const f = setup({ fail: n => (n === 1 ? new Error('PERMISSION_DENIED') : null) });
    f.c.batcher.hear('Why did you choose Redis?');
    await sleep(35);
    assert.ok(!f.statuses().some(s => /error/i.test(s)));
    f.c.batcher.push('Why did you choose Redis?');
    await sleep(20);
    assert.deepEqual(f.shown(), ['Answer to Why did you choose Redis?']);
});

test('a head start whose prompt cannot be built does not swallow the turn', async () => {
    let broken = true;
    const f = setup({
        getSystemPrompt: () => {
            if (broken) throw new Error('store unreadable');
            return 'SYS';
        },
    });
    f.c.batcher.hear('Why did you choose Redis?');
    await sleep(35);
    broken = false;
    f.c.batcher.push('Why did you choose Redis?');
    await sleep(20);
    assert.equal(f.saved.length, 1);
});

test('no head start while the voice goes on, while chat is being answered, or when it is turned off', async () => {
    let speaking = true;
    const f = setup({ isSpeaking: () => speaking });
    f.c.batcher.hear('Why did you choose Redis?');
    await sleep(60);
    assert.equal(f.requests.length, 0);
    speaking = false;
    await sleep(110);
    assert.equal(f.requests.length, 1);
    f.c.stop();

    const chat = setup({ answerMs: 60 });
    chat.c.answer('Chat?', { source: 'chat' });
    chat.c.batcher.hear('Why did you choose Redis?');
    await sleep(40);
    assert.equal(chat.requests.length, 1);
    chat.c.stop();

    const off = setup({ getSettings: () => ({ cascadeModel: 'gemini-helium', speculateMs: 0 }) });
    off.c.batcher.hear('Why did you choose Redis?');
    await sleep(40);
    assert.equal(off.requests.length, 0);
});

test('the end of the session drops a head start without saving it', async () => {
    const f = setup({ answerMs: 40 });
    f.c.batcher.hear('Why did you choose Redis?');
    await sleep(30);
    f.c.stop();
    await sleep(50);
    assert.equal(f.requests[0].config.abortSignal.aborted, true);
    assert.deepEqual([f.saved, f.shown()], [[], []]);
});

test('"Answer last heard" takes over a head start instead of asking twice', async () => {
    const f = setup({ answerMs: 30 });
    f.c.batcher.hear('Why did you choose Redis?');
    await sleep(25);
    assert.equal((await f.c.answerLastHeard('Why did you choose Redis?')).alreadyAnswering, true);
    await sleep(40);
    assert.equal(f.requests.length, 1);
    assert.equal(f.saved.length, 1);
});
