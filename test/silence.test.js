const test = require('node:test');
const assert = require('node:assert');
const { isNoResponse, couldBeNoResponse, createResponseGate, NO_RESPONSE_TOKEN } = require('../src/utils/silence');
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
    assert.match(p, /2-4/);
    assert.match(p, /never .*reasoning|meta-commentary/i);
    assert.match(profilePrompts.discussant.content, /user.*asking the other party/i);
});
