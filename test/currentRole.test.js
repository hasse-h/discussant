// "What is your current role?" depends on the date: the note next to <my_facts> is worked out from the dated CV roles.
require('./setup');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { parseDateRange, parseRoles, resolveRoles, currentRoleNote } = require('../src/utils/currentRole');
const store = require('../src/utils/myFactsStore');
const prep = require('../src/utils/prepMaterials');

// As mammoth extracts it from Hasse-Hallstrom-CV.docx: one paragraph per line, blank lines between them.
const CV = [
    'Work experience',
    'QuTwo Sweden AB – Member of Technical Staff',
    "28 December 2026 onwards (employment contract signed 2 November 2026). Relocating from Turku to Stockholm; primary place of work is the employer's offices in the Stockholm area.",
    'Main duties: independent technical work and leading technical work related to architecture.',
    'twoday (Finland) – Principal AI Consultant',
    '1 September 2026 – present',
    "Developing the governance part of twoday's AI Playbook.",
    'TODO: confirm end date (the other CV shows twoday as 09/2026 – 12/2026).',
    'Synderesis – Co-founder and Board Member',
    'June 2026 – present',
    'Mehiläinen – AI Scientist, Data Science & AI',
    'October 2023 – August 2026',
    'Education',
    '2015 – The University of Edinburgh, Doctor of Philosophy (PhD), Philosophy.',
    'Open University – Mathematics',
    '10/2026 – present',
].join('\n\n');
const lineOf = (note, label) => note.split('\n').find(l => l.startsWith(`- ${label}`)) || '';
const noteAt = iso => currentRoleNote([CV], new Date(iso));

test('date lines: every format in use, and dates that are not a period', () => {
    const range = (start, end = null) => ({ start, end });
    assert.deepEqual(parseDateRange('28 December 2026 onwards, Stockholm'), range('2026-12-28'));
    assert.deepEqual(parseDateRange('1 September 2026 – present'), range('2026-09-01'));
    assert.deepEqual(parseDateRange('09/2026 – 12/2026'), range('2026-09-01', '2026-12-31'));
    assert.deepEqual(parseDateRange('June 2026 – present'), range('2026-06-01'));
    assert.deepEqual(parseDateRange('Oct 2023 - Feb 2024'), range('2023-10-01', '2024-02-29'));
    assert.deepEqual(parseDateRange('2019–2021'), range('2019-01-01', '2021-12-31'));
    assert.deepEqual(parseDateRange('Since 1.9.2026'), range('2026-09-01'));
    for (const line of [
        '2015 – The University of Edinburgh',
        'December 2026 – Microsoft Certified',
        '2026',
        'Built 09/2026 – 12/2026',
        '31 June 2026 – present',
        '12/2026 – 09/2026',
        '13/2026 – present',
    ])
        assert.equal(parseDateRange(line), null, line);
});

test('26 Dec 2026: twoday is current, QuTwo is upcoming', () => {
    const note = noteAt('2026-12-26T10:00:00Z');
    assert.match(lineOf(note, 'Current role today'), /twoday \(Finland\) – Principal AI Consultant/);
    assert.match(lineOf(note, 'Upcoming role'), /QuTwo Sweden AB – Member of Technical Staff/);
    assert.match(lineOf(note, 'Previous role'), /Mehiläinen/);
    assert.match(lineOf(note, 'Side roles'), /Synderesis/);
});

test('28 Dec 2026 and later: QuTwo in Stockholm is current, twoday is previous although it says "present"', () => {
    for (const day of ['2026-12-28T10:00:00Z', '2027-01-15T10:00:00Z', '2028-06-01T10:00:00Z']) {
        const note = noteAt(day);
        assert.match(lineOf(note, 'Current role today'), /QuTwo Sweden AB – Member of Technical Staff .*Stockholm/, day);
        assert.match(lineOf(note, 'Previous role'), /twoday \(Finland\) – Principal AI Consultant/);
        assert.equal(lineOf(note, 'Upcoming role'), '');
        assert.doesNotMatch(note, /Principal AI Consultant.*present/);
    }
});

test('the day changes at midnight in Helsinki, not in UTC', () => {
    assert.match(lineOf(noteAt('2026-12-27T21:59:59Z'), 'Current'), /twoday/);
    assert.match(lineOf(noteAt('2026-12-27T22:00:00Z'), 'Current'), /QuTwo/);
});

test('side roles never win over a job, education is no role, and an end date in another CV version counts', () => {
    assert.ok(!parseRoles(CV).some(r => /University/.test(r.role)));
    const side = 'Acme – Board Member\n1 December 2026 – present';
    assert.match(resolveRoles([CV, side], '2026-12-26').current.role, /twoday/);
    assert.match(resolveRoles([side], '2026-12-26').current.role, /Acme/, 'the only role there is');
    const roles = resolveRoles(['A – Dev\n05/2020 – present', 'A – Dev\n05/2020 – 06/2021'], '2026-12-26');
    assert.equal(roles.current, null);
    assert.equal(roles.previous.role, 'A – Dev');
});

test('without dated roles nothing is added', () => {
    assert.equal(currentRoleNote(['I built the ranking service in 2024.\nI have a PhD.', '']), '');
    assert.equal(currentRoleNote([]), '');
});

test('prompt: the note follows <my_facts> and is worked out for the day of the question', async t => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'current-role-'));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    await store.setMyFactsText('I have a PhD in philosophy.');
    assert.doesNotMatch(prep.getPrepContextForPrompt(), /Current role/);
    const file = path.join(dir, 'Hasse-Hallstrom-CV.md');
    fs.writeFileSync(file, CV);
    assert.deepEqual(await store.addAboutMeFiles([file]), []);
    const before = prep.getPrepContextForPrompt(new Date('2026-12-26T10:00:00Z'));
    assert.match(before, /<\/my_facts>\n\nCurrent role: today is 2026-12-26\./);
    assert.match(lineOf(before, 'Current role today'), /twoday/);
    assert.match(lineOf(prep.getPrepContextForPrompt(new Date('2026-12-28T10:00:00Z')), 'Current role today'), /QuTwo/);
});
