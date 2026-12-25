const test = require('node:test');
const assert = require('node:assert/strict');
const { capHeadline, hasHeadlineLimit, MAX_HEADLINE_WORDS } = require('../src/utils/headline');
const { WORKED_ANSWER, getSystemPrompt } = require('../src/utils/prompts');

const REST = '\n\n---\n\n- A point, because of a reason.\n\n---\n\n**Example:** One line.';
const n = count => Array.from({ length: count }, (_, i) => `word${i + 1}`).join(' ');
const headlineOf = text => /\*\*([^\n]*?)\*\*/.exec(text)[1];
const count = text => text.trim().split(/\s+/).length;

test('a headline of at most 20 words is unchanged', () => {
    for (const answer of [WORKED_ANSWER, `**${n(1)}**${REST}`, `**${n(20)}**${REST}`, 'Plain text', '', `## **${n(20)}**`])
        assert.equal(capHeadline(answer), answer);
    assert.equal(capHeadline(undefined), undefined);
});

test('a headline of 21 words or more is cut to at most 20, and the rest of the answer is untouched', () => {
    for (const words of [21, 22, 40, 200]) {
        const out = capHeadline(`**${n(words)}**${REST}`);
        assert.ok(count(headlineOf(out)) <= MAX_HEADLINE_WORDS);
        assert.ok(out.endsWith(`…**${REST}`), out);
    }
    assert.match(capHeadline(`**${n(21)}** One more sentence.${REST}`), /…\*\* One more sentence\.\n\n---/);
    assert.match(capHeadline(`# **${n(30)}**`), /^# \*\*word1 .*…\*\*$/);
});

test('the cut ends at a clause when it can, never on a dangling word or inside a formula', () => {
    const clause = '**I would use a two-stage ranker with a cheap first pass, because the heavy model is far too slow to score every single item.**';
    assert.equal(capHeadline(clause), '**I would use a two-stage ranker with a cheap first pass…**');
    assert.equal(headlineOf(capHeadline(`**${n(18)} because the ${n(5)}**`)), `${n(18)}…`);
    assert.equal(headlineOf(capHeadline(`**${n(17)} $a + b + c$ ${n(5)}**`)), `${n(17)}…`);
});

test('a short bold opening limits its first sentence only', () => {
    const answer = `**Yes**, ${n(25)}. A second sentence stays.${REST}`;
    const out = capHeadline(answer);
    assert.ok(out.startsWith('**Yes**, word1 '));
    assert.ok(count(out.split('…')[0]) <= 20);
    assert.ok(out.endsWith(`… A second sentence stays.${REST}`));
    assert.equal(capHeadline(`**Yes**, because it fits. ${n(30)}`), `**Yes**, because it fits. ${n(30)}`);
});

test('while streaming, the shortened headline does not change as more text arrives', () => {
    const answer = `**${n(12)}, ${n(20)}**${REST}`;
    const shown = new Set();
    for (let i = 1; i <= answer.length; i++) {
        const out = capHeadline(answer.slice(0, i));
        if (out.includes('…')) shown.add(headlineOf(out));
    }
    assert.equal(shown.size, 1);
});

test('only profiles with a headline are limited, and the prompt tells the model to count', () => {
    assert.ok(hasHeadlineLimit('discussant') && hasHeadlineLimit('interview'));
    assert.ok(!hasHeadlineLimit('sales') && !hasHeadlineLimit('meeting'));
    for (const profile of ['discussant', 'interview']) {
        const p = getSystemPrompt(profile, '', false, '');
        assert.match(p, /Aim for 12 to 16 words and count them before you write/);
        assert.match(p, /at most 20 words \(aim for 12 to 16, count them\)/);
    }
});
