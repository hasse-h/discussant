require('./setup');
const test = require('node:test');
const assert = require('node:assert/strict');
const { createCascade, TurnBatcher } = require('../src/utils/vertexCascade');
const { DiscussionMemory, isMidSentence } = require('../src/utils/discussionMemory');

const sleep = ms => new Promise(r => setTimeout(r, ms));

function setup() {
    const f = { prompts: [], outcomes: [] };
    f.c = createCascade({
        memory: new DiscussionMemory(),
        send() {},
        saveTurn() {},
        logEvent: (type, data) => type === 'answer.latency' && f.outcomes.push(data.outcome),
        getSettings: () => ({ cascadeModel: 'gemini-helium', thinkingLevel: 'MINIMAL', speculateMs: 0 }),
        getSystemPrompt: () => 'SYS',
        getClient: () => ({
            models: {
                generateContentStream: async req => {
                    f.prompts.push(req.contents[0].parts[0].text);
                    return (async function* () {
                        yield { text: 'Say this.' };
                    })();
                },
            },
        }),
    });
    f.hear = async text => {
        f.c.batcher.push(text);
        f.c.batcher.flush();
        await sleep(5);
    };
    f.asked = () => f.prompts.map(p => /<latest_utterance>(.*?)<\//.exec(p)[1]);
    return f;
}

test('a lowercase start marks a sentence whose beginning is missing; reactions and small talk are not fragments', () => {
    for (const t of ["through a ranking project you've led.", 'and correct for selection bias', 'of your current role'])
        assert.ok(isMidSentence(t), t);
    for (const t of [
        'Through a ranking project.',
        'thanks a lot for that',
        'yeah that works for me',
        'sounds good',
        'have a great day everyone',
        'to me',
        '',
        'can you hear me okay?',
    ])
        assert.ok(!isMidSentence(t), t);
});

test('the clipped question of round 3 is answered, not skipped', async () => {
    const f = setup();
    await f.hear("through a ranking project you've led.");
    assert.deepEqual(f.outcomes, ['answered']);
    assert.match(f.prompts[0], /beginning of this was not heard/);
});

test('a fragment is joined to a turn that was cut, not to one that was finished', async () => {
    const f = setup();
    await f.hear('Talk me through the');
    await f.hear("ranking project you've led.");
    assert.equal(f.asked().at(-1), "Talk me through the ranking project you've led.");
    assert.doesNotMatch(f.prompts.at(-1), /beginning of this was not heard/);

    const g = setup();
    await g.hear('Nice to meet you.');
    await g.hear("through a ranking project you've led.");
    assert.deepEqual(g.asked(), ["through a ranking project you've led."]);
});

test('small talk is still skipped without asking the model', async () => {
    const f = setup();
    for (const t of ['Thanks, bye for now.', 'thanks a lot, bye', 'Sounds good.', 'okay, got it', 'Nice to meet you.', 'Can you hear us okay?'])
        await f.hear(t);
    assert.deepEqual(f.prompts, []);
    assert.ok(f.outcomes.every(o => o === 'skipped') && f.outcomes.length === 6);
});

test('TurnBatcher: carried interim words are shown, replaced by the new transcript, or kept when nothing comes', () => {
    const turns = [];
    const b = new TurnBatcher(t => turns.push(t));
    b.push('First,');
    b.carry('which met');
    assert.equal(b.live(), 'First, which met');
    b.push('which metrics would you use?');
    b.carry('and second');
    b.flush();
    assert.deepEqual(turns, ['First, which metrics would you use?', 'and second']);
    b.cancel();
});
