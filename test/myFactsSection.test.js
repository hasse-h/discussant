// The "My Facts" section: persistence, prompt order, dismiss and keep, and the size cap.
const { test, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'my-facts-section-'));
process.env.DISCUSSANT_PREP_DIR = path.join(tmp, 'config');
process.env.DISCUSSANT_CONFIG_DIR = path.join(tmp, 'config');
const prep = require('../src/utils/prepMaterials');
const store = require('../src/utils/myFactsStore');
const { MAX_FACTS, MAX_FACTS_CHARS } = require('../src/utils/myFacts');

const write = (name, text) => {
    const p = path.join(tmp, name);
    fs.writeFileSync(p, text);
    return p;
};
const factsInPrompt = () => {
    const m = /<my_facts>\n([\s\S]*?)\n<\/my_facts>/.exec(prep.getPrepContextForPrompt());
    return m ? m[1].split('\n') : [];
};
const state = () => store.getMyFactsState(prep.promptItems());

beforeEach(async () => {
    await prep.clearAll();
    fs.rmSync(store.getMyFactsPath(), { force: true });
});
after(() => fs.rmSync(tmp, { recursive: true, force: true }));

test('persistence: own facts and dismissed facts survive a reload from discussant-config', async () => {
    await store.setMyFactsText('I led the search team at Zalando.\n- I built the ranking service.');
    await store.dismissExtractedFact('I trained the demand model on 2 years of data.');
    const file = store.getMyFactsPath();
    assert.equal(path.basename(path.dirname(file)), 'config');
    const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
    assert.equal(saved.text, 'I led the search team at Zalando.\n- I built the ranking service.');
    assert.deepEqual(saved.dismissed, ['I trained the demand model on 2 years of data.']);
    assert.deepEqual(store.parseOwnFacts(store.readMyFacts().text), ['I led the search team at Zalando.', 'I built the ranking service.']);
});

test('prompt order: hand-written facts come first, then facts extracted from files', async () => {
    await prep.addFiles([write('cv.txt', 'I built the ranking service for 3 markets.')]);
    await store.setMyFactsText('I led the search team at Zalando.\nI have a PhD in statistics.');
    assert.deepEqual(factsInPrompt(), [
        '- I led the search team at Zalando. (source: My Facts)',
        '- I have a PhD in statistics. (source: My Facts)',
        '- I built the ranking service for 3 markets. (source: cv.txt)',
    ]);
    const s = state();
    assert.deepEqual(s.extracted.map(f => [f.text, f.source]), [['I built the ranking service for 3 markets.', 'cv.txt']]);
    assert.equal(s.count, 3);
});

test('prompt: hand-written facts alone still produce the My facts block', async () => {
    await store.setMyFactsText('I led the search team at Zalando.');
    assert.deepEqual(factsInPrompt(), ['- I led the search team at Zalando. (source: My Facts)']);
});

test('dismiss: a dismissed extracted fact leaves the list and the prompt, and stays dismissed', async () => {
    await prep.addFiles([
        write('cv.txt', 'I built the ranking service for 3 markets.\nI led the platform team of 12 engineers.'),
    ]);
    const before = state().extracted.map(f => f.text);
    assert.equal(before.length, 2);
    await store.dismissExtractedFact(before[0]);
    assert.deepEqual(state().extracted.map(f => f.text), [before[1]]);
    assert.ok(!factsInPrompt().some(l => l.includes(before[0])));
    assert.equal(state().dismissedCount, 1);
    // Same fact written differently in another file stays dismissed.
    await prep.addFiles([write('resume.txt', before[0].toUpperCase())]);
    assert.ok(!state().extracted.some(f => f.text.toLowerCase() === before[0].toLowerCase()));
    await store.restoreDismissedFacts();
    assert.equal(state().dismissedCount, 0);
    assert.ok(state().extracted.some(f => f.text === before[0]));
});

test('keep: an extracted fact moves into the own list and is listed once, first', async () => {
    await prep.addFiles([write('cv.txt', 'I built the ranking service for 3 markets.')]);
    await store.setMyFactsText('I have a PhD in statistics.');
    await store.keepExtractedFact('I built the ranking service for 3 markets.');
    assert.equal(store.readMyFacts().text, 'I have a PhD in statistics.\nI built the ranking service for 3 markets.');
    assert.deepEqual(state().extracted, []);
    assert.deepEqual(factsInPrompt(), [
        '- I have a PhD in statistics. (source: My Facts)',
        '- I built the ranking service for 3 markets. (source: My Facts)',
    ]);
    await store.keepExtractedFact('I built the ranking service for 3 markets.');
    assert.equal(store.readMyFacts().text.split('\n').length, 2, 'keeping twice does not duplicate');
});

test('cap: extracted facts stop at the existing limits, hand-written facts are always included', async () => {
    const lines = Array.from({ length: 30 }, (_, i) => `I built system number ${i + 1} for the search team.`);
    await prep.addFiles([write('cv.txt', lines.join('\n'))]);
    const own = Array.from({ length: 5 }, (_, i) => `My own fact number ${i + 1}.`);
    await store.setMyFactsText(own.join('\n'));
    const s = state();
    assert.equal(s.count, MAX_FACTS);
    assert.ok(s.chars <= MAX_FACTS_CHARS);
    assert.equal(s.extracted.filter(f => f.included).length, MAX_FACTS - 5);
    assert.ok(s.extracted.some(f => !f.included), 'extracted facts over the limit are shown as left out');
    const prompt = factsInPrompt();
    assert.equal(prompt.length, MAX_FACTS);
    assert.deepEqual(prompt.slice(0, 5), own.map(f => `- ${f} (source: My Facts)`));

    const many = Array.from({ length: 25 }, (_, i) => `My own fact number ${i + 1}.`);
    await store.setMyFactsText(many.join('\n'));
    const prompt2 = factsInPrompt();
    assert.equal(prompt2.length, 25, 'all hand-written facts are included even past the cap');
    assert.ok(prompt2.every(l => l.includes('(source: My Facts)')));
    assert.equal(state().count, 25);
});

test('IPC: my-facts handlers validate input and return the section state', async () => {
    const handlers = {};
    prep.registerPrepIpcHandlers({ handle: (ch, fn) => (handlers[ch] = fn) }, {});
    assert.equal((await handlers['my-facts:set-text']({}, 42)).success, false);
    assert.equal((await handlers['my-facts:dismiss']({}, null)).success, false);
    const res = await handlers['my-facts:set-text']({}, 'I led the search team.');
    assert.equal(res.success, true);
    assert.equal(res.data.text, 'I led the search team.');
    assert.equal(res.data.maxFacts, MAX_FACTS);
    assert.equal((await handlers['my-facts:get']({})).data.count, 1);
});
