const test = require('node:test');
const assert = require('node:assert');
const { isNoResponse, couldBeNoResponse, createResponseGate, cleanAnswer, stripNoResponse, NO_RESPONSE_TOKEN } = require('../src/utils/silence');
const { getSystemPrompt, profilePrompts } = require('../src/utils/prompts');

test('sentinel and leaked meta-commentary count as silence', () => {
    assert.ok(isNoResponse('[NO_RESPONSE]'));
    assert.ok(isNoResponse(' **[NO_RESPONSE]** \n'));
    assert.ok(isNoResponse(''));
    assert.ok(isNoResponse('The user is asking Leonidas a question about hard targets. No response needed right now.'));
    assert.ok(!isNoResponse('**Use NDCG (Normalized Discounted Cumulative Gain)** because it rewards rank order.'));
    assert.ok(!isNoResponse('The user is asking for latency, so **p99 under 50 ms** matters.'));
});

test('prefixes of the sentinel are held while streaming', () => {
    for (const p of ['[', '[NO', '[NO_RESP', 'The user']) assert.ok(couldBeNoResponse(p), p);
    assert.ok(!couldBeNoResponse('**Use BM25'));
    assert.ok(!couldBeNoResponse('Yes, because'));
});

test('gate never shows the sentinel and keeps the previous answer', () => {
    const out = [];
    const send = createResponseGate((c, d) => out.push([c, d]));
    send('new-response', 'First answer');
    send('update-response', 'First answer done');
    send('new-response', '[NO');
    send('update-response', '[NO_RESPONSE]');
    send('update-status', 'Listening...');
    assert.deepStrictEqual(out, [
        ['new-response', 'First answer'],
        ['update-response', 'First answer done'],
        ['update-status', 'Listening...'],
    ]);
});

test('gate releases a held real answer as a new response', () => {
    const out = [];
    const send = createResponseGate((c, d) => out.push([c, d]));
    send('new-response', 'The');
    send('update-response', 'The answer is **yes**.');
    send('update-response', 'The answer is **yes**. More.');
    assert.deepStrictEqual(out, [
        ['new-response', 'The answer is **yes**.'],
        ['update-response', 'The answer is **yes**. More.'],
    ]);
});

test('discussant prompt keeps standing rules and the silence contract', () => {
    const p = getSystemPrompt('discussant', '', false, '');
    assert.ok(p.includes(NO_RESPONSE_TOKEN));
    assert.match(p, /justification/i);
    assert.match(p, /alternative/i);
    assert.match(p, /brackets/i);
    assert.match(p, /Example:/);
    assert.match(p, /LaTeX/);
    assert.match(p, /at most 3 flat bullets/);
    assert.match(p, /never .*reasoning|meta-commentary/i);
    assert.match(profilePrompts.discussant.content, /user.*asking the other party/i);
});

// Feeds `text` through a fresh gate as a cumulative stream in chunks of `step` characters and returns what reached the UI.
function stream(text, { step = 1, flush = true, previous = null } = {}) {
    const out = [];
    const gate = createResponseGate((channel, data) => out.push([channel, data]));
    if (previous !== null) {
        gate('new-response', previous);
        out.length = 0;
    }
    for (let i = 0; i < text.length; i += step) gate(i === 0 ? 'new-response' : 'update-response', text.slice(0, i + step));
    if (flush) gate.flush();
    return out;
}

const shown = out => out.filter(([c]) => c === 'new-response' || c === 'update-response').map(([, d]) => d);

test('gate never leaks a silence answer, whatever the chunk size (char-by-char)', () => {
    const silent = [
        '(No response needed)',
        'Nothing to answer; the user is greeting.',
        'The user is asking Leonidas a question. No response needed right now.',
        '[NO_RESPONSE]',
        '**[NO_RESPONSE]**',
        '[No response]',
        '[NO RESPONSE]',
        'NO_RESPONSE',
        '*(No answer is needed)*',
    ];
    for (const text of silent) {
        for (const step of [1, 2, 3, 7]) {
            assert.deepStrictEqual(stream(text, { step }), [], `${JSON.stringify(text)} step ${step}`);
        }
    }
});

test('a silenced stream keeps the previous answer on screen', () => {
    const out = stream('(No response needed)', { previous: 'Earlier answer.' });
    assert.deepStrictEqual(out, []);
});

test('legitimate answers are shown in full under any chunking, including ones starting like meta-commentary', () => {
    const answers = [
        'The answer is 42',
        'No',
        'Nothing',
        'The user is asking for latency, so **p99 under 50 ms** matters.',
        '(Redis) is the safer default because it persists.',
        '**Use NDCG** because it rewards rank order.',
        'No, because the cache would be cold.',
    ];
    for (const text of answers) {
        for (const step of [1, 5]) {
            const out = shown(stream(text, { step }));
            assert.equal(out.at(-1), text, `${JSON.stringify(text)} step ${step}`);
        }
    }
});

test('B5: a short held answer is flushed when the stream ends', () => {
    for (const text of ['The', 'The user', 'No', 'Nothing', 'The user is asking']) {
        assert.deepStrictEqual(shown(stream(text, { step: 1, flush: false })).at(-1) ?? null, text.length > 2 && !couldBeNoResponse(text) ? text : null, text);
        assert.equal(shown(stream(text, { step: 1, flush: true })).at(-1), text, text);
    }
    // a held text that is really a silence signal stays hidden even after the flush
    assert.deepStrictEqual(stream('[NO_RESP', { step: 1 }), []);
});

test('text shown before it turned into a silence signal is discarded again and never extended', () => {
    const text = `The user is asking about ${'x'.repeat(260)}. No response needed.`;
    const out = stream(text, { step: 1 });
    assert.ok(out.some(([c]) => c === 'new-response'), 'released once past the hold limit');
    const discards = out.filter(([c]) => c === 'discard-response');
    assert.equal(discards.length, 1);
    assert.equal(out.at(-1)[0], 'discard-response', 'nothing is shown after the discard');
});

test('B4: the sentinel silences only when it leads; after or inside real text it is stripped or ignored', () => {
    assert.ok(!isNoResponse('Use Redis because X.\n\n[NO_RESPONSE]'));
    assert.ok(!isNoResponse('The token [NO_RESPONSE] means silence'));
    assert.ok(isNoResponse('[NO_RESPONSE]\n\nextra'));
    assert.equal(stripNoResponse('Use Redis because X.\n\n[NO_RESPONSE]'), 'Use Redis because X.');
    assert.equal(stripNoResponse('Use Redis **[NO_RESPONSE]**'), 'Use Redis');
    assert.equal(cleanAnswer('Use Redis because X.\n\n[NO_RESPONSE]'), 'Use Redis because X.');
    assert.equal(cleanAnswer('[NO_RESPONSE]'), '');
    assert.equal(cleanAnswer('[NO_RESP'), '', 'a cut-off sentinel is not an answer');
    assert.equal(cleanAnswer('The token [NO_RESPONSE] means silence'), 'The token [NO_RESPONSE] means silence');

    const out = shown(stream('Use Redis because X.\n\n[NO_RESPONSE]', { step: 1 }));
    assert.equal(out.at(-1), 'Use Redis because X.', 'a trailing sentinel is never displayed');
});

test('B6: meta heuristics need a silent sentence; sentinel variants are detected', () => {
    assert.ok(!isNoResponse('The interviewer is asking about trade-offs; stay silent on salary until they raise it.'));
    assert.ok(isNoResponse('The user is asking Leonidas a question. I will stay silent.'));
    assert.ok(isNoResponse('Nothing to answer; the user is greeting.'));
    for (const v of ['[No response]', '[NO RESPONSE]', '[no_response]', ' `[NO_RESPONSE]` ']) assert.ok(isNoResponse(v), v);
    assert.ok(!isNoResponse('No response from the server means the retry fires.'));
});

test('partial meta prefixes and tokens are held (single characters included)', () => {
    for (const p of ['(', '*', 'T', 'Not', 'No resp', '(No', 'This is', '[NO RESP', 'NO_RES']) assert.ok(couldBeNoResponse(p), p);
    for (const p of ['Use', 'Yes', 'The a', '(Redis', 'No,', '[Redis']) assert.ok(!couldBeNoResponse(p), p);
});

test('regression: an answer that passes through a silent-looking prefix is shown under any chunking', () => {
    const text = 'The interviewer is asking about trade-offs; stay silent on salary until they raise it.';
    assert.ok(isNoResponse('The interviewer is asking about trade-offs; stay silent'), 'precondition: the prefix looks silent');
    for (const step of [1, 2, 3, 4, 5, 7, 13, 200]) {
        for (const flush of [true, false]) {
            const out = stream(text, { step, flush });
            const s = shown(out);
            if (flush) assert.equal(s.at(-1), text, `step ${step}`);
            assert.equal(out.filter(([c]) => c === 'discard-response').length, 0, `step ${step}`);
            assert.equal(out.filter(([c]) => c === 'new-response').length <= 1, true, `step ${step}`);
        }
    }
});

test('regression: silence signals are never shown at any chunk size, flush included', () => {
    const silent = [
        'The user is asking Leonidas a question. No response needed right now.',
        '(No response needed)',
        'Nothing to answer; the user is greeting.',
        '[NO_RESPONSE]',
    ];
    for (const text of silent) {
        for (let step = 1; step <= text.length + 1; step++) {
            assert.deepStrictEqual(stream(text, { step }), [], `${JSON.stringify(text)} step ${step}`);
        }
    }
});

test('the verdict follows the current text: a discarded card is replaced by a new-response when the text turns real', () => {
    const out = [];
    const gate = createResponseGate((c, d) => out.push([c, d]));
    const base = `The user is asking about ${'x'.repeat(240)}`;
    gate('new-response', base); // past the hold limit, shown
    gate('update-response', `${base}. No response needed.`); // now a silence signal
    assert.deepStrictEqual(out.map(([c]) => c), ['new-response', 'discard-response']);
    // a silence verdict is not sticky once the text no longer says so
    const gate2 = createResponseGate((c, d) => out.push([c, d]));
    out.length = 0;
    gate2('new-response', 'The interviewer is asking about trade-offs; stay silent');
    gate2('update-response', 'The interviewer is asking about trade-offs; stay silent on salary.');
    gate2.flush();
    assert.deepStrictEqual(out, [['new-response', 'The interviewer is asking about trade-offs; stay silent on salary.']]);
});

test('a final text that is a silence signal or cut-off token stays hidden at flush', () => {
    for (const text of ['[NO_RES', '[', 'NO_RESP', '(No response needed)']) {
        assert.deepStrictEqual(stream(text, { step: 1 }), [], text);
    }
});
