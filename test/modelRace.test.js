require('./setup');
const test = require('node:test');
const assert = require('node:assert/strict');
const { raceModels, HEDGE_MS, HEAVY_HEDGE_MS } = require('../src/utils/modelRace');
const { couldBeNoResponse } = require('../src/utils/silence');
const {
    modelChain,
    hedgeModelFor,
    isHeavyQuestion,
    buildCascadeRequest,
    HEDGE_ORDER,
    FAST_HEDGES,
    createCascade,
} = require('../src/utils/vertexCascade');
const { DiscussionMemory } = require('../src/utils/discussionMemory');

const sleep = ms => new Promise(r => setTimeout(r, ms));
const part = text => ({ candidates: [{ content: { parts: [{ text }] } }] });

// plan: model -> list of [delayMs, text | Error] steps
function race(plan, opts = {}) {
    const f = { asked: [], signals: {}, shown: [], closed: [] };
    f.result = raceModels({
        models: modelChain('gemini-helium'),
        hedgeOrder: HEDGE_ORDER,
        buildRequest: (model, signal, o) => ({ request: { model, signal, prompt: 'same', ...o }, cached: false }),
        open: async request => {
            f.asked.push(request.model);
            f.signals[request.model] = request.signal;
            return (async function* () {
                try {
                    for (const [ms, out] of plan[request.model] || []) {
                        await sleep(ms);
                        if (out instanceof Error) throw out;
                        yield part(out);
                    }
                } finally {
                    f.closed.push(request.model);
                }
            })();
        },
        signal: new AbortController().signal,
        isHeld: couldBeNoResponse,
        onText: t => f.shown.push(t),
        hedgeMs: 20,
        retryDelayMs: 1,
        ...opts,
    });
    return f;
}

test('the hedge starts after 2 s by default and is never the primary model', () => {
    assert.equal(HEDGE_MS, 2000);
    assert.equal(hedgeModelFor('gemini-helium'), 'gemini-3.5-flash-lite');
    assert.equal(hedgeModelFor('some-other-model'), 'gemini-3.5-flash-lite');
    assert.equal(hedgeModelFor('gemini-3.5-flash-lite'), 'gemini-3.8-flash');
});

test('a fast primary answers alone', async () => {
    const f = race({ 'gemini-helium': [[2, 'Fast '], [40, 'answer.']] }); // prettier-ignore
    const r = await f.result;
    assert.deepEqual([r.text, r.model, r.raced, r.error], ['Fast answer.', 'gemini-helium', false, null]);
    assert.deepEqual(f.asked, ['gemini-helium']);
});

test('a slow primary loses to the hedge: it is aborted and none of its text gets through', async () => {
    const f = race({ 'gemini-helium': [[60, 'LATE']], 'gemini-4-hydrogen': [[5, 'Hedge '], [50, 'wins.']] }); // prettier-ignore
    const r = await f.result;
    assert.deepEqual([r.text, r.model, r.raced], ['Hedge wins.', 'gemini-4-hydrogen', true]);
    assert.equal(f.signals['gemini-helium'].aborted, true);
    await sleep(40);
    assert.deepEqual(f.shown, ['Hedge ', 'Hedge wins.']);
    assert.ok(f.closed.includes('gemini-helium'), 'the losing stream is closed');
});

test('the primary can still win after the hedge has started; then the hedge is aborted', async () => {
    const f = race({ 'gemini-helium': [[35, 'Primary.']], 'gemini-4-hydrogen': [[80, 'LATE']] });
    const r = await f.result;
    assert.deepEqual([r.text, r.model, r.raced], ['Primary.', 'gemini-helium', true]);
    assert.equal(f.signals['gemini-4-hydrogen'].aborted, true);
});

test('held text does not win; a completed [NO_RESPONSE] does', async () => {
    const f = race({ 'gemini-helium': [[2, '[NO_'], [80, 'x']], 'gemini-4-hydrogen': [[2, '[NO_RESPONSE]']] }); // prettier-ignore
    const r = await f.result;
    assert.deepEqual([r.text, r.model], ['[NO_RESPONSE]', 'gemini-4-hydrogen']);
    assert.deepEqual(f.shown, []);
});

test('no model is asked twice, and when all fail the error comes out', async t => {
    t.mock.method(console, 'warn', () => {});
    const bad = () => new Error('got status: 404');
    const f = race({ 'gemini-helium': [[30, bad()]], 'gemini-4-hydrogen': [[20, bad()]], 'gemini-4-neon': [[1, bad()]] });
    const r = await f.result;
    assert.match(r.error.message, /404/);
    assert.equal(r.text, '');
    assert.deepEqual([...f.asked].sort(), ['gemini-4-hydrogen', 'gemini-4-neon', 'gemini-helium']);
});

test('a hedge that fails leaves the primary running', async t => {
    t.mock.method(console, 'warn', () => {});
    const f = race({
        'gemini-helium': [[60, 'Slow but right.']],
        'gemini-4-hydrogen': [[1, new Error('got status: 404')]],
        'gemini-4-neon': [[1, new Error('got status: 404')]],
    });
    assert.equal((await f.result).text, 'Slow but right.');
});

test('the whole race ends at the answer timeout, and at once when the run is aborted', async () => {
    const hang = [[500, 'x']];
    const plan = { 'gemini-helium': hang, 'gemini-4-hydrogen': hang, 'gemini-4-neon': hang };
    const late = race(plan, { answerTimeoutMs: 40 });
    assert.equal((await late.result).error.stalled, true);
    assert.ok(Object.values(late.signals).every(s => s.aborted));

    const controller = new AbortController();
    const cut = race(plan, { signal: controller.signal });
    controller.abort();
    assert.ok((await cut.result).error);
    await sleep(30);
    assert.deepEqual(cut.asked, ['gemini-helium'], 'no hedge starts afterwards');
});

test('a refused context cache is retried without it on the same model', async () => {
    const seen = [];
    const rejected = [];
    const r = await raceModels({
        models: ['m'],
        buildRequest: (model, signal, { useCache }) => ({ request: { useCache }, cached: useCache }),
        open: async ({ useCache }) => {
            seen.push(useCache);
            if (useCache) throw Object.assign(new Error('CachedContent not found (or permission denied)'), { status: 403 });
            return (async function* () {
                yield part('Fine.');
            })();
        },
        signal: new AbortController().signal,
        isHeld: () => false,
        onText() {},
        onCacheRejected: model => rejected.push(model),
    });
    assert.deepEqual([r.text, r.cached, seen, rejected], ['Fine.', false, [true, false], ['m']]);
});

test('cascade: both racers get the same prompt; one card is shown; latency is logged and saved', async () => {
    const requests = [];
    const sent = [];
    const events = [];
    const saved = [];
    const c = createCascade({
        memory: new DiscussionMemory(),
        send: (ch, d) => sent.push([ch, d]),
        saveTurn: (q, a, meta) => saved.push(meta),
        logEvent: (type, data) => events.push([type, data]),
        getSettings: () => ({ cascadeModel: 'gemini-helium', thinkingLevel: 'MINIMAL', hedgeMs: 15 }),
        getSystemPrompt: () => 'SYS',
        getClient: () => ({
            models: {
                generateContentStream: async req => {
                    requests.push(req);
                    return (async function* () {
                        await sleep(req.model === 'gemini-helium' ? 60 : 5);
                        yield part(`From ${req.model}`);
                    })();
                },
            },
        }),
    });
    await c.answer('Why Redis?', { speechEndAt: Date.now() - 100 });
    await sleep(60);
    assert.equal(requests.length, 2);
    assert.deepEqual(requests[0].contents, requests[1].contents);
    assert.equal(requests[0].config.systemInstruction, requests[1].config.systemInstruction);
    assert.deepEqual(sent.filter(([ch]) => /response/.test(ch)), [['new-response', 'From gemini-3.5-flash-lite']]); // prettier-ignore
    const { latency } = saved[0];
    assert.deepEqual(
        [latency.model, latency.outcome, latency.raced, latency.hedgeWon, latency.speculative, latency.cached],
        ['gemini-3.5-flash-lite', 'answered', true, true, false, false]
    );
    assert.ok(latency.ttfwMs >= 115 && latency.totalMs >= latency.ttfwMs && latency.requestToFirstTokenMs < latency.ttfwMs, JSON.stringify(latency));
    const [type, data] = events.at(-1);
    assert.equal(type, 'answer.latency');
    for (const k of ['speechEndAt', 'requestSentAt', 'firstTokenAt', 'doneAt']) assert.ok(Number.isFinite(data[k]), k);
});

// ---- round 4: a backup that is really faster ----

const FAST = Object.keys(FAST_HEDGES);

test('heavy questions: maths, proofs, several parts and long ones; not everyday questions', () => {
    for (const q of [
        'How would you detect and correct for selection bias in logged ranking data?',
        'Derive the update rule.',
        'Can you prove that this converges?',
        'Write down the objective you would optimise.',
        'I have a two-part question for you.',
        'What is a queue? And when would you use one?',
        `Tell me ${'more '.repeat(30)}about it`,
    ])
        assert.ok(isHeavyQuestion(q), q);
    for (const q of ['What is a transformer?', 'Great. Tell me about your current role.', 'Why did you leave?', ''])
        assert.ok(!isHeavyQuestion(q), q);
});

test('the backup gets the least thinking it accepts, also for maths; the chosen model still thinks', () => {
    const level = (model, hedge, thinkingLevel = 'MINIMAL') =>
        buildCascadeRequest({ model, hedge, thinkingLevel, question: 'Derive the variance.', systemPrompt: '' }).config.thinkingConfig.thinkingLevel;
    assert.equal(level('gemini-helium', false), 'MEDIUM');
    assert.equal(level('gemini-3.5-flash-lite', true, 'HIGH'), 'MINIMAL');
    assert.equal(level('gemini-3.8-flash', true), 'LOW', 'it does not accept MINIMAL');
    assert.equal(level('gemini-4-hydrogen', true, 'HIGH'), 'LOW');
});

test('a backup that is done before the first token of the primary wins with its whole answer', async () => {
    const f = race({ 'gemini-helium': [[80, 'LATE']], [FAST[0]]: [[1, 'All '], [1, 'done.']] }, { fastModels: FAST }); // prettier-ignore
    const r = await f.result;
    assert.deepEqual([r.text, r.model, r.raced, r.hedgeWon], ['All done.', FAST[0], true, true]);
    assert.equal(f.signals['gemini-helium'].aborted, true);
});

test('backups that are not available (404, 403) give way to the next one; the primary keeps running', async t => {
    t.mock.method(console, 'warn', () => {});
    const gone = [];
    const attempts = [];
    const plan = {
        'gemini-helium': [[80, 'Primary.']],
        [FAST[0]]: [[1, new Error('got status: 404')]],
        [FAST[1]]: [[1, new Error('got status: 403 PERMISSION_DENIED')]],
        'gemini-4-hydrogen': [[5, 'Third.']],
    };
    const f = race(plan, { fastModels: FAST, attempts, onFastUnavailable: m => gone.push(m) });
    const r = await f.result;
    assert.deepEqual([r.text, r.hedgeWon, r.error], ['Third.', true, null]);
    assert.deepEqual(gone, FAST);
    assert.deepEqual(attempts.map(a => [a.model, a.hedge, Boolean(a.error)]), [
        ['gemini-helium', false, false], [FAST[0], true, true], [FAST[1], true, true], ['gemini-4-hydrogen', true, false],
    ]); // prettier-ignore

    const all = { ...plan, 'gemini-4-hydrogen': [[1, new Error('got status: 404')]], 'gemini-4-neon': [[1, new Error('got status: 404')]] };
    const alone = await race(all, { fastModels: FAST }).result;
    assert.deepEqual([alone.text, alone.model, alone.hedgeWon], ['Primary.', 'gemini-helium', false]);
});

test('silence from the small backup does not silence the chosen model, but stands in when that fails', async t => {
    t.mock.method(console, 'warn', () => {});
    const quiet = { [FAST[0]]: [[1, '[NO_RESPONSE]']] };
    const answered = await race({ ...quiet, 'gemini-helium': [[50, 'A real answer.']] }, { fastModels: FAST }).result;
    assert.deepEqual([answered.text, answered.hedgeWon], ['A real answer.', false]);
    const bad = [[30, new Error('got status: 404')]];
    const failed = await race({ ...quiet, 'gemini-helium': bad, 'gemini-4-hydrogen': bad, 'gemini-4-neon': bad }, { fastModels: FAST }).result;
    assert.deepEqual([failed.text, failed.error, failed.hedgeWon], ['[NO_RESPONSE]', null, true]);
});

function hedgedCascade(settings, respond) {
    const f = { requests: [], events: [], at: Date.now() };
    f.c = createCascade({
        memory: new DiscussionMemory(),
        send() {},
        saveTurn() {},
        logEvent: (type, data) => type === 'answer.latency' && f.events.push(data),
        getSettings: () => ({ cascadeModel: 'gemini-helium', thinkingLevel: 'MINIMAL', ...settings }),
        getSystemPrompt: () => 'SYS',
        getClient: () => ({
            models: {
                generateContentStream: async req => {
                    f.requests.push(req.model);
                    return (async function* () {
                        yield* respond(req.model);
                    })();
                },
            },
        }),
    });
    return f;
}

test('cascade: the backup starts earlier for a heavy question; 0 still turns it off', async () => {
    assert.ok(HEAVY_HEDGE_MS === 1200 && HEAVY_HEDGE_MS < HEDGE_MS);
    async function* respond(model) {
        await sleep(model === 'gemini-helium' ? 60 : 1);
        yield part(`From ${model}`);
    }
    const f = hedgedCascade({ hedgeMs: 500, heavyHedgeMs: 10 }, respond);
    await f.c.answer('Derive the variance of the IPS estimator.');
    await f.c.answer('What is a transformer?');
    assert.deepEqual(f.requests, ['gemini-helium', FAST[0], 'gemini-helium']);
    assert.deepEqual(f.events.map(e => [e.model, e.hedgeWon]), [[FAST[0], true], ['gemini-helium', false]]); // prettier-ignore
    assert.deepEqual(f.events[0].attempts.map(a => [a.model, a.hedge]), [['gemini-helium', false], [FAST[0], true]]); // prettier-ignore

    const off = hedgedCascade({ hedgeMs: 0, heavyHedgeMs: 10 }, respond);
    await off.c.answer('Derive the variance of the IPS estimator.');
    assert.deepEqual(off.requests, ['gemini-helium']);
});

test('cascade: a backup that is not available is asked once per session, and the log says why', async t => {
    t.mock.method(console, 'warn', () => {});
    const f = hedgedCascade({ hedgeMs: 5 }, async function* (model) {
        if (model === FAST[0]) throw new Error('got status: 404 NOT_FOUND');
        await sleep(model === 'gemini-helium' ? 60 : 1);
        yield part(`From ${model}`);
    });
    await f.c.answer('What is a transformer?');
    await f.c.answer('What is attention?');
    assert.deepEqual(f.requests, ['gemini-helium', FAST[0], FAST[1], 'gemini-helium', FAST[1]]);
    assert.match(f.events[0].attempts[1].error, /404/);
});
