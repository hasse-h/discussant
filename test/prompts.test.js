const test = require('node:test');
const assert = require('node:assert/strict');
const { getSystemPrompt, WORKED_ANSWER } = require('../src/utils/prompts');

const words = text => text.replace(/[*]/g, '').trim().split(/\s+/).length;

test('F5: the prompt states every length limit', () => {
    const p = getSystemPrompt('discussant', '', false, '');
    assert.match(p, /bold headline\*\* of at most 20 words/);
    assert.match(p, /at most 3 flat bullets \(-\), each at most 25 words, with no sub-bullets/);
    assert.match(p, /at most 30 words starting with "\*\*Example:\*\*/);
    assert.match(p, /Formulas and LaTeX only when the question asks for maths/);
    assert.match(p, /3 new acronyms per answer/);
    assert.match(p, /European\/Nordic English as Hasse/);
    assert.ok(p.includes(WORKED_ANSWER));
});

test('F5: the worked example keeps the limits it demonstrates', () => {
    const [top, middle, bottom, ...rest] = WORKED_ANSWER.split('\n\n---\n\n');
    assert.equal(rest.length, 0);
    assert.match(top, /^\*\*.+\*\*$/);
    assert.ok(words(top) <= 20, `headline ${words(top)} words`);
    const bullets = middle.split('\n');
    assert.ok(bullets.length <= 3);
    for (const b of bullets) {
        assert.match(b, /^- .*because/);
        assert.ok(words(b.slice(2)) <= 25, `${words(b.slice(2))} words: ${b}`);
    }
    assert.match(bottom, /^\*\*Example:\*\* /);
    assert.ok(words(bottom) <= 30, `example ${words(bottom)} words`);
});

test('F8: the Job Interview profile uses the same three sections, voice and silence rules', () => {
    const p = getSystemPrompt('interview', '', false, '');
    assert.match(p, /three sections separated by horizontal dividers/);
    assert.match(p, /\*\*Example:\*\*/);
    assert.match(p, /European\/Nordic English/);
    assert.match(p, /\[NO_RESPONSE\]/);
    assert.doesNotMatch(p, /1-3 sentences max|passionate about/);
});

test('F4/F8: both profiles carry the maths check, My facts and suggestion rules', () => {
    for (const profile of ['discussant', 'interview']) {
        const p = getSystemPrompt(profile, '', false, '');
        assert.match(p, /before you state a formula, check it/);
        assert.match(p, /Every number in the example must follow from the formula/);
        assert.match(p, /<my_facts>/);
        assert.match(p, /"suggested, possibly not spoken" are your own earlier suggestions/);
    }
});
