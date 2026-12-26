require('./setup');
const test = require('node:test');
const assert = require('node:assert/strict');
const { raceModels } = require('../src/utils/modelRace');
const { couldBeNoResponse } = require('../src/utils/silence');
const { isSmallTalkTurn, DiscussionMemory } = require('../src/utils/discussionMemory');
const {
    createCascade,
    mayNeedNoAnswer,
    sameQuestion,
    shouldAnswer,
    isHeavyQuestion,
    buildCascadeRequest,
    FAST_HEDGES,
} = require('../src/utils/vertexCascade');
const { resolveVertexConfig } = require('../src/utils/vertexAuth');
const { plainLabels, createDiagramRenderer } = require('../src/utils/diagrams');
const { getSystemPrompt } = require('../src/utils/prompts');

const sleep = ms => new Promise(r => setTimeout(r, ms));
const part = text => ({ candidates: [{ content: { parts: [{ text }] } }] });
const [LITE, FLASH] = Object.keys(FAST_HEDGES);
const HELIUM = 'gemini-helium';

const GREETING_1 = 'Hi Hasse, good evening. Thanks for making the time. Can you see and hear us both?';
const GREETING_2 = 'Hi Hasse, nice to meet you. Did you have a good Christmas with the family?';

// plan: model -> list of [delayMs, text | Error] steps; a model without a plan never answers.
async function* play(steps = [[2000, 'NEVER']]) {
    for (const [ms, out] of steps) {
        await sleep(ms);
        if (out instanceof Error) throw out;
        yield part(out);
    }
}

function race(plan, opts = {}) {
    const f = { asked: [], shown: [], attempts: [], silences: 0 };
    f.result = raceModels({
        models: [HELIUM],
        fastModels: [LITE, FLASH],
        attempts: f.attempts,
        buildRequest: (model, signal) => ({ request: { model, signal }, cached: false }),
        open: async ({ model }) => {
            f.asked.push(model);
            return play(plan[model]);
        },
        signal: new AbortController().signal,
        isHeld: couldBeNoResponse,
        onText: t => f.shown.push(t),
        onHedgeSilence: () => f.silences++,
        hedgeMs: 10,
        retryDelayMs: 1,
        ...opts,
    });
    return f;
}

function cascade(plan, { settings = {}, ...deps } = {}) {
    const f = { requests: [], sent: [], saved: [], events: [] };
    f.c = createCascade({
        memory: new DiscussionMemory(),
        send: (ch, d) => f.sent.push([ch, d]),
        saveTurn: (q, a) => f.saved.push([q, a]),
        saveInterrupted: (q, a) => f.saved.push([q, a, 'interrupted']),
        logEvent: (type, data) => f.events.push([type, data]),
        getSettings: () => ({ cascadeModel: HELIUM, thinkingLevel: 'MINIMAL', hedgeMs: 10, heavyHedgeMs: 10, speculateMs: 40, ...settings }),
        getSystemPrompt: () => 'SYS',
        getClient: () => ({
            models: {
                generateContentStream: async req => {
                    f.requests.push({ model: req.model, at: Date.now(), req });
                    return play(plan[req.model]);
                },
            },
        }),
        ...deps,
    });
    f.shown = () => f.sent.filter(([ch]) => /-response$/.test(ch)).map(([, d]) => d);
    f.status = () => f.sent.filter(([ch]) => ch === 'update-status').at(-1)?.[1];
    f.latency = () => f.events.filter(([t]) => t === 'answer.latency').map(([, d]) => d);
    return f;
}

// ---- 1: small talk ----

test('small talk turns are recognised as a whole; one real clause makes it a normal turn', () => {
    for (const t of [
        GREETING_1,
        GREETING_2,
        'Hi Hasse, nice to meet you. Did you have a good Christmas with family?',
        'So how was your weekend?',
        'Good morning everyone. How was the trip?',
        "That's all from us today, Hasse. Thanks for your time, and we'll be in touch soon.",
    ]) {
        assert.ok(isSmallTalkTurn(t), t);
        assert.ok(!shouldAnswer(t), t);
    }
    for (const t of [
        'Hi Hasse, nice to meet you. Tell me about your current role.',
        "Thanks. Talk me through a ranking project you've led.",
        'Hi Hasse, how would you design a ranker?',
        'Great. Let me know how you would approach the ranking problem here.',
        'Can you see and hear the difference between the two samples?',
        'How was the trip recommendation model evaluated?',
        'Did you have a break in service during the holidays?',
        "I'm not sure that scales.",
        '',
    ])
        assert.ok(!isSmallTalkTurn(t), t);
});

test('the two greetings of round 4 are skipped at once: no request, no answer, no lasting Thinking', async () => {
    const f = cascade({ [LITE]: [[1, 'Yes, thank you, it was very peaceful.']] });
    for (const q of [GREETING_1, GREETING_2]) {
        f.c.batcher.hear(q);
        await sleep(60);
        f.c.batcher.push(q);
        assert.equal(f.status(), 'Skipped');
    }
    await sleep(40);
    assert.deepEqual([f.requests, f.shown()], [[], []]);
    assert.deepEqual(f.saved, [[GREETING_1, ''], [GREETING_2, '']]); // prettier-ignore
    assert.ok(!f.sent.some(([, d]) => d === 'Thinking…'));
});

test('which turns only the chosen model may answer', () => {
    for (const q of ['Did you grow up in Helsinki?', 'Do you have kids?', 'Okay, so are you a skier?']) assert.ok(mayNeedNoAnswer(q), q);
    assert.ok(mayNeedNoAnswer('My headphones just disconnected.', { decide: true }));
    assert.ok(mayNeedNoAnswer('through a project', { fragment: true }));
    assert.ok(mayNeedNoAnswer('Sounds good, thanks a lot!', { source: 'chat' }));
    for (const q of ['What is a transformer?', 'Have you used Kafka?', 'Do you have experience with PyTorch?', 'Tell me about your current role.'])
        assert.ok(!mayNeedNoAnswer(q), q);
    assert.ok(!mayNeedNoAnswer('Do you have kids?', { force: true }));
    assert.ok(!mayNeedNoAnswer('Do you have kids?', { source: 'user' }));
    assert.ok(!mayNeedNoAnswer('How would you detect bias?', { source: 'chat' }));
});

test('small talk nobody recognised: the text of the backup is not shown, the silence of the chosen model wins', async () => {
    const f = cascade({ [HELIUM]: [[60, '[NO_RESPONSE]']], [LITE]: [[1, 'Yes, in Kallio.']] });
    await f.c.answer('Did you grow up in Helsinki?');
    assert.deepEqual(f.requests.map(r => r.model), [HELIUM, LITE]); // prettier-ignore
    assert.deepEqual(f.shown(), []);
    assert.equal(f.latency()[0].outcome, 'skipped');
    assert.equal(f.status(), 'Skipped');
});

test('a turn that may need no answer: the chosen model still answers; the backup steps in when it fails', async t => {
    t.mock.method(console, 'warn', () => {});
    const slow = race({ [HELIUM]: [[50, 'Primary.']], [LITE]: [[1, 'Backup.']] }, { primaryDecides: true });
    assert.equal((await slow.result).text, 'Primary.');
    assert.deepEqual(slow.shown, ['Primary.']);
    const failed = race({ [HELIUM]: [[40, new Error('got status: 404')]], [LITE]: [[1, 'Backup.']] }, { primaryDecides: true });
    const r = await failed.result;
    assert.deepEqual([r.text, r.model, r.error, failed.shown], ['Backup.', LITE, null, ['Backup.']]);
});

test('the speed benefit stays: a backup wins a real question', async () => {
    const f = cascade({ [LITE]: [[1, 'A neural network.']] });
    await f.c.answer('What is a transformer?');
    assert.deepEqual(f.shown(), ['A neural network.']);
    assert.equal(f.latency()[0].hedgeWon, true);
});

test('the prompt of a heard question carries the silence rule for every model', () => {
    const ask = o => buildCascadeRequest({ model: LITE, question: 'Did you sleep well?', systemPrompt: '', ...o }).contents[0].parts[0].text;
    assert.match(ask({ hedge: true }), /small talk.*output exactly \[NO_RESPONSE\]/);
    assert.equal(ask({ hedge: true }), ask({ hedge: false }));
    assert.doesNotMatch(ask({ force: true }), /only a greeting/);
});

test('status: silence from the backup ends Thinking while a stalled chosen model is still running', async () => {
    const f = cascade({ [HELIUM]: [[150, '[NO_RESPONSE]']], [LITE]: [[1, '[NO_RESPONSE]']] });
    const done = f.c.answer('My headphones just disconnected again, sorry about that.', { decide: true });
    assert.equal(f.status(), 'Thinking…');
    await sleep(60);
    assert.equal(f.status(), 'Listening...');
    const before = f.sent.filter(([ch]) => ch === 'update-status').length;
    await done;
    assert.equal(f.sent.filter(([ch]) => ch === 'update-status').length, before, 'no late "Skipped"');
});

test('status: with no verdict at all Thinking ends by itself, and a late real answer still shows', async () => {
    const f = cascade({ [HELIUM]: [[120, 'Late but real.']], [LITE]: [[1, 'Held.']] }, { quietMs: 40 });
    const done = f.c.answer('Our last ranking launch went badly for everybody involved here.', { decide: true });
    await sleep(80);
    assert.equal(f.status(), 'Listening...');
    assert.deepEqual(f.shown(), []);
    await done;
    assert.deepEqual(f.shown(), ['Late but real.']);
});

test('status: a clear question keeps Thinking however long it takes; a superseded one leaves nothing behind', async () => {
    const f = cascade({ [HELIUM]: [[90, 'Answer.']] }, { quietMs: 10, settings: { hedgeMs: 0 } });
    const first = f.c.answer('What is a transformer?');
    await sleep(50);
    assert.equal(f.status(), 'Thinking…');
    await Promise.all([first, f.c.answer('What is attention?')]);
    assert.equal(f.status(), 'Listening...');
});

test('the log of a run that is cut short says that a backup was asked and what it did', async () => {
    const f = cascade({ [LITE]: [[1, '[NO_RESPONSE]']] });
    f.c.answer('What is a transformer?');
    await sleep(50);
    f.c.stop();
    const [entry] = f.latency();
    assert.equal(entry.raced, true);
    assert.equal(entry.superseded, true);
    const lite = entry.attempts.find(a => a.model === LITE);
    assert.equal(lite.silent, true);
    assert.ok(lite.firstTokenMs >= lite.startedMs && lite.endedMs >= lite.firstTokenMs);
});

// ---- 2: slow turns ----

test('a slow or silent backup is joined by one more small model, once', async () => {
    const slow = race({ [FLASH]: [[1, 'Third lane.']] }, { escalateMs: 20 });
    const r = await slow.result;
    assert.deepEqual([r.text, r.model, r.hedgeWon], ['Third lane.', FLASH, true]);
    assert.deepEqual(slow.asked, [HELIUM, LITE, FLASH]);

    const silent = race({ [LITE]: [[1, '[NO_RESPONSE]']], [FLASH]: [[1, 'Third lane.']] }, { escalateMs: 5000 });
    assert.equal((await silent.result).text, 'Third lane.');
    assert.equal(silent.silences, 1);

    const quick = race({ [LITE]: [[5, 'Quick.']] }, { escalateMs: 20 });
    await quick.result;
    await sleep(40);
    assert.deepEqual(quick.asked, [HELIUM, LITE]);
});

test('diagram and project questions get the early backup', () => {
    for (const q of [
        'Can you sketch the architecture of a search system?',
        "Thanks. Talk me through a ranking project you've led.",
        'Draw it for us.',
    ])
        assert.ok(isHeavyQuestion(q), q);
    assert.ok(!isHeavyQuestion('Great. Tell me about your current role.'));
});

test('corrected endings and articles are the same question; other or added words are not', () => {
    const same = [
        ["Here's a maths one for an estimator on logged clicks, write it down.", "Here's a math one: For an estimator on log clicks, write it down."],
        ['A good Christmas with family?', 'A good Christmas with the family?'],
    ];
    for (const [a, b] of same) assert.ok(sameQuestion(a, b), b);
    const different = [
        ['What is a transformer?', 'What is a transducer?'],
        ['How would you test it?', 'How would you test it? And how would you roll it out?'],
        ['Would you use precision here?', 'Would you use recall here?'],
        ['Can you do it?', 'Can you not do it?'],
        ['Is it in use?', 'Is it on use?'],
    ];
    for (const [a, b] of different) assert.ok(!sameQuestion(a, b), b);
});

test('the head start survives a corrected final transcript; the final words are saved', async () => {
    const f = cascade({ [HELIUM]: [[60, 'Variance.']] }, { settings: { hedgeMs: 0 } });
    f.c.batcher.hear('Explain the variance on logged clicks.');
    await sleep(60);
    f.c.batcher.push('Explain the variance on log clicks.');
    f.c.batcher.flush();
    await sleep(60);
    assert.equal(f.requests.length, 1);
    assert.ok(!f.events.some(([t]) => t === 'answer.speculation_cancelled'));
    assert.deepEqual(f.saved, [['Explain the variance on log clicks.', 'Variance.']]);
});

test('silence that passed before the words arrived counts; final words need no wait at all', async () => {
    const late = cascade({ [HELIUM]: [[5, 'A.']] }, { settings: { speculateMs: 400 }, getSpeechEnd: lastWordsAt => lastWordsAt - 1000 });
    late.c.batcher.hear('Why did you choose Redis?');
    await sleep(30);
    assert.equal(late.requests.length, 1);
    late.c.stop();

    const final = cascade({ [HELIUM]: [[5, 'A.']] }, { settings: { speculateMs: 400 } });
    final.c.batcher.hear('Can you sketch the architecture? Draw it as a');
    final.c.batcher.push('Can you sketch the architecture? Draw it as a diagram.');
    assert.equal(final.requests.length, 1, 'requested with the final transcript');
    assert.deepEqual(final.shown(), []);
    await sleep(20);
    assert.deepEqual([final.shown(), final.saved], [[], []], 'the turn is still open');
    final.c.batcher.hear('And tell me why.'); // the speaker goes on after all
    assert.equal(final.requests[0].req.config.abortSignal.aborted, true);
    final.c.stop();
});

// ---- 3: maths and diagrams ----

const MATHS = 'Derive the variance of the IPS estimator.';

test('maths: the chosen model gets until the target; its answer wins over an earlier one of the backup', async () => {
    const f = cascade({ [HELIUM]: [[70, 'Careful.']], [LITE]: [[1, 'Hasty.']] }, { settings: { mathsTargetMs: 300 } });
    await f.c.answer(MATHS);
    assert.deepEqual(f.shown(), ['Careful.']);
    assert.equal(f.latency()[0].hedgeWon, false);
});

test('maths: at the target the finished answer of the backup is shown whole; time already gone counts', async () => {
    const f = cascade({ [LITE]: [[1, 'Hasty '], [1, 'answer.']] }, { settings: { mathsTargetMs: 100 } }); // prettier-ignore
    await f.c.answer(MATHS);
    assert.deepEqual(f.shown(), ['Hasty answer.']);
    const { ttfwMs } = f.latency()[0];
    assert.ok(ttfwMs >= 95 && ttfwMs < 250, `${ttfwMs}`);

    const late = cascade({ [HELIUM]: [[120, 'Careful.']], [LITE]: [[1, 'Hasty.']] }, { settings: { mathsTargetMs: 100 } });
    await late.c.answer(MATHS, { speechEndAt: Date.now() - 1000 });
    assert.deepEqual(late.shown(), ['Hasty.']);
});

test('maths: the target is 4.5 s in the app, and other questions do not wait', async () => {
    assert.equal(resolveVertexConfig({ vertexProject: 'p' }).mathsTargetMs, 4500);
    assert.equal(resolveVertexConfig({ vertexProject: 'p', vertexMathsTargetMs: 0 }).mathsTargetMs, 0);
    const f = cascade({ [HELIUM]: [[90, 'Slow.']], [LITE]: [[1, 'Fast.']] }, { settings: { mathsTargetMs: 4500 } });
    await f.c.answer('What is a queue?');
    assert.deepEqual(f.shown(), ['Fast.']);
});

test('diagram labels: LaTeX becomes plain text, everything else stays', () => {
    assert.equal(plainLabels('w["Weight $w_i = 1 / p_i$"]'), 'w["Weight w_i = 1 / p_i"]');
    assert.equal(
        plainLabels('p["Estimate $p_i = P(\\\\text{Examined} \\\\mid \\\\text{rank } i)$"]'),
        'p["Estimate p_i = P(Examined given rank i)"]'
    );
    assert.equal(
        plainLabels('l["Loss $\\\\mathcal{L}_{\\\\text{IPS}} = \\\\frac{1}{N} \\\\sum \\\\frac{c_i \\\\cdot \\\\ell_i}{p_i}$"]'),
        'l["Loss L_IPS = (1 / N) ∑ ((c_i · l_i) / p_i)"]'
    );
    assert.equal(plainLabels('i["\\mathbb{I}[c = 1]"]'), 'i["I[c = 1]"]');
    assert.equal(plainLabels('i["$\\frac{1}{p}$"]'), 'i["1 / p"]');
    for (const s of ['a["$5 to $10"] --> b["$20"]', 'a[$5]-->b[$10]', 'a["one\\ntwo"]', 'flowchart LR\n  a{"Is it ok?"} -->|yes| b', ''])
        assert.equal(plainLabels(s), s);
});

test('diagrams are drawn, repaired and copied with plain labels; the answer is matched by its own source', async () => {
    const drawn = [];
    const fixes = [];
    const r = createDiagramRenderer({
        getMermaid: () => ({
            initialize() {},
            render: async (id, source) => {
                drawn.push(source);
                if (source.includes('BAD')) throw new Error('Parse error');
                return { svg: '<svg/>' };
            },
        }),
        requestFix: async ({ source }) => ({ success: true, source: source.replace('BAD', 'a') + '\nb["$q$"]' }),
        onFixed: (...args) => fixes.push(args),
    });
    assert.deepEqual(await r.render('a["$p_i$"]'), { ok: true, source: 'a["p_i"]', svg: '<svg/>' });
    await r.render('BAD["$p_i$"]');
    assert.deepEqual(fixes, [['BAD["$p_i$"]', 'a["p_i"]\nb["q"]']]);
    assert.ok(!drawn.some(s => s.includes('$')));
});

test('prompt: plain labels, and no diagram for a question about a method', () => {
    const p = getSystemPrompt('discussant', '', false, '');
    assert.match(p, /Labels are plain text: no LaTeX/);
    assert.match(p, /a question about a method, a metric, a formula or a concept/);
    const maths = buildCascadeRequest({ model: LITE, hedge: true, question: MATHS, systemPrompt: '' }).contents[0].parts[0].text;
    assert.match(maths, /squared mean outside the first expectation/);
});
