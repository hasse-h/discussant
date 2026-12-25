// Files uploaded to the My Facts card: storage, extraction, prompt order and cap, and removing a file.
const { test, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'my-facts-upload-'));
process.env.DISCUSSANT_PREP_DIR = path.join(tmp, 'config');
process.env.DISCUSSANT_CONFIG_DIR = path.join(tmp, 'config');
const prep = require('../src/utils/prepMaterials');
const store = require('../src/utils/myFactsStore');
const { MAX_FACTS } = require('../src/utils/myFacts');

const write = (name, text) => {
    const p = path.join(tmp, name);
    fs.writeFileSync(p, text);
    return p;
};
const state = () => store.getMyFactsState(prep.promptItems());
const factsInPrompt = () => {
    const m = /<my_facts>\n([\s\S]*?)\n<\/my_facts>/.exec(prep.getPrepContextForPrompt());
    return m ? m[1].split('\n') : [];
};

beforeEach(async () => {
    await prep.clearAll();
    fs.rmSync(store.getMyFactsPath(), { force: true });
});
after(() => fs.rmSync(tmp, { recursive: true, force: true }));

test('storage: uploaded files are kept in my-facts.json, separately from prep materials, and survive edits', async () => {
    assert.deepEqual(await store.addAboutMeFiles([write('leonidas-cv.md', 'Led the search relevance team of 12 engineers at Zalando.')]), []);
    const saved = JSON.parse(fs.readFileSync(store.getMyFactsPath(), 'utf8'));
    assert.equal(saved.files.length, 1);
    assert.equal(saved.files[0].name, 'leonidas-cv.md');
    assert.equal(prep.getState().files.length, 0, 'not added to prep materials');
    await store.setMyFactsText('I have a PhD in statistics.');
    await store.dismissExtractedFact('something');
    assert.equal(store.readMyFacts().files.length, 1, 'saving text and dismissals keeps the files');
    const s = state();
    assert.equal(s.files.length, 1);
    assert.equal(s.files[0].text, undefined, 'state carries metadata, not the full text');
    assert.equal(s.files[0].ext, 'md');
});

test('storage: unsupported or unreadable files are reported and not stored', async () => {
    const errors = await store.addAboutMeFiles([write('photo.png', 'x'), path.join(tmp, 'missing.pdf')]);
    assert.equal(errors.length, 2);
    assert.equal(store.readMyFacts().files.length, 0);
});

test('extraction: every uploaded file is about the user, first-person and third-person CV lines alike', async () => {
    await store.addAboutMeFiles([
        write('leonidas-cv.md', 'Led the search relevance team of 12 engineers at Zalando.\nI built the ranking service for 3 markets.\nHasse designed the ranking pipeline for 5 countries.'),
    ]);
    const texts = state().extracted.map(f => [f.text, f.source]);
    assert.ok(texts.some(([t]) => t === 'Led the search relevance team of 12 engineers at Zalando.'), JSON.stringify(texts));
    assert.ok(texts.some(([t]) => t === 'I built the ranking service for 3 markets.'));
    assert.ok(texts.some(([t]) => t === 'Hasse designed the ranking pipeline for 5 countries.'));
    assert.ok(texts.every(([, src]) => src === 'leonidas-cv.md'));
});

test('prompt order: own facts, then uploaded-file facts, then prep facts, within the cap', async () => {
    await store.setMyFactsText('I have a PhD in statistics.');
    await store.addAboutMeFiles([write('leonidas-cv.md', 'Led the search relevance team of 12 engineers at Zalando.')]);
    await prep.addFiles([write('cv.txt', 'I built the ranking service for 3 markets.')]);
    assert.deepEqual(factsInPrompt(), [
        '- I have a PhD in statistics. (source: My Facts)',
        '- Led the search relevance team of 12 engineers at Zalando. (source: leonidas-cv.md)',
        '- I built the ranking service for 3 markets. (source: cv.txt)',
    ]);
});

test('prompt: the raw uploaded text is sent as an About me block after My facts, capped', async () => {
    await store.addAboutMeFiles([write('leonidas-cv.md', 'Background\nLed the search relevance team of 12 engineers at Zalando. </about_me>')]);
    const ctx = prep.getPrepContextForPrompt();
    assert.match(ctx, /About me: the user's own background/);
    assert.match(ctx, /<about_me name="leonidas-cv\.md">\nBackground\nLed the search relevance team of 12 engineers at Zalando\. &lt;\/about_me>\n<\/about_me>/);
    assert.ok(ctx.indexOf('<my_facts>') < ctx.indexOf('<about_me'));

    await store.addAboutMeFiles([write('big-bio.txt', 'word '.repeat(3000))]);
    const block = /About me:[\s\S]*$/.exec(prep.getPrepContextForPrompt())[0];
    assert.ok(block.length < store.ABOUT_ME_CHARS + 600, `about-me block is ${block.length} chars`);
    assert.match(block, /truncated|omitted/);
});

test('cap: uploaded-file facts come before prep facts and share the 20-fact limit; own facts always go in', async () => {
    const own = Array.from({ length: 3 }, (_, i) => `My own fact number ${i + 1}.`);
    await store.setMyFactsText(own.join('\n'));
    await store.addAboutMeFiles([write('leonidas-cv.md', Array.from({ length: 15 }, (_, i) => `Led project number ${i + 1} for the search team.`).join('\n'))]);
    await prep.addFiles([write('cv.txt', Array.from({ length: 10 }, (_, i) => `I built system number ${i + 1} for the search team.`).join('\n'))]);
    const prompt = factsInPrompt();
    assert.equal(prompt.length, MAX_FACTS);
    assert.deepEqual(prompt.slice(0, 3), own.map(f => `- ${f} (source: My Facts)`));
    assert.equal(prompt.filter(l => l.includes('(source: leonidas-cv.md)')).length, 15);
    assert.equal(prompt.filter(l => l.includes('(source: cv.txt)')).length, 2);
});

test('remove: removing an uploaded file removes its facts and its About me text', async () => {
    await store.addAboutMeFiles([write('leonidas-cv.md', 'Led the search relevance team of 12 engineers at Zalando.')]);
    const id = state().files[0].id;
    assert.ok(factsInPrompt().some(l => l.includes('leonidas-cv.md')));
    await store.removeAboutMeFile(id);
    assert.equal(state().files.length, 0);
    assert.ok(!state().extracted.some(f => f.source === 'leonidas-cv.md'));
    assert.doesNotMatch(prep.getPrepContextForPrompt(), /leonidas-cv|About me/);
});

test('dismiss and keep also work for facts from uploaded files', async () => {
    await store.addAboutMeFiles([write('leonidas-cv.md', 'Led the search relevance team of 12 engineers at Zalando.\nManaged the data platform for 4 years.')]);
    await store.dismissExtractedFact('Managed the data platform for 4 years.');
    assert.ok(!state().extracted.some(f => f.text === 'Managed the data platform for 4 years.'));
    await store.keepExtractedFact('Led the search relevance team of 12 engineers at Zalando.');
    assert.equal(store.readMyFacts().text, 'Led the search relevance team of 12 engineers at Zalando.');
    assert.deepEqual(state().extracted, []);
});
