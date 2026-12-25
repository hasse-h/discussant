const { test, beforeEach, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'storage-test-'));
const dir = path.join(tmp, 'config');
process.env.DISCUSSANT_CONFIG_DIR = dir;
const storage = require('../src/storage');

const file = name => path.join(dir, name);
const readJson = name => JSON.parse(fs.readFileSync(file(name), 'utf8'));

beforeEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
    storage.initializeStorage();
});
after(() => fs.rmSync(tmp, { recursive: true, force: true }));

test('getConfigDir honours the override', () => {
    assert.equal(storage.getConfigDir(), dir);
});

test('session functions reject non-numeric ids', () => {
    for (const bad of ['../credentials', '..\\x', '12/../../evil', '', 'abc', '1.5']) {
        assert.throws(() => storage.saveSession(bad, {}), /Invalid sessionId/, bad);
        assert.throws(() => storage.getSession(bad), /Invalid sessionId/, bad);
        assert.throws(() => storage.deleteSession(bad), /Invalid sessionId/, bad);
    }
    assert.ok(fs.existsSync(file('credentials.json')));
    storage.saveSession('1700000000000', { conversationHistory: [{ q: 'hi' }] });
    assert.equal(storage.getSession(1700000000000).conversationHistory.length, 1);
    assert.equal(storage.deleteSession('1700000000000'), true);
});

test('writes are atomic and leave no temp files', () => {
    storage.setPreferences({ fontSize: 'large' });
    storage.setApiKey('k1');
    storage.saveSession('42', { conversationHistory: [] });
    assert.equal(readJson('preferences.json').fontSize, 'large');
    assert.equal(readJson('credentials.json').apiKey, 'k1');
    const all = [...fs.readdirSync(dir), ...fs.readdirSync(path.join(dir, 'history'))];
    assert.deepEqual(
        all.filter(f => f.endsWith('.tmp')),
        []
    );
});

test('credentials file is mode 0600, including a pre-existing file', { skip: process.platform === 'win32' }, () => {
    storage.setApiKey('secret');
    assert.equal(fs.statSync(file('credentials.json')).mode & 0o777, 0o600);
    fs.chmodSync(file('credentials.json'), 0o644);
    storage.initializeStorage();
    assert.equal(fs.statSync(file('credentials.json')).mode & 0o777, 0o600);
});

test('corrupt config is backed up and reset alone; credentials and history survive', () => {
    storage.setApiKey('keep-me');
    storage.saveSession('100', { conversationHistory: [{ a: 1 }] });
    fs.writeFileSync(file('config.json'), '{broken');

    storage.initializeStorage();

    const backups = fs.readdirSync(dir).filter(f => /^config\.json\.corrupt\.\d+\.bak$/.test(f));
    assert.equal(backups.length, 1);
    assert.equal(fs.readFileSync(file(backups[0]), 'utf8'), '{broken');
    assert.equal(readJson('config.json').configVersion, 1);
    assert.equal(storage.getApiKey(), 'keep-me');
    assert.equal(storage.getSession('100').conversationHistory.length, 1);
});

test('version mismatch migrates instead of wiping', () => {
    storage.setApiKey('keep-me');
    storage.setPreferences({ fontSize: 'large' });
    storage.saveSession('200', { conversationHistory: [] });
    fs.mkdirSync(path.join(dir, 'logs'));
    fs.writeFileSync(path.join(dir, 'logs', '200.json'), '[]');
    fs.writeFileSync(file('prep-materials.json'), '{"files":[],"notes":"n"}');
    fs.writeFileSync(file('config.json'), JSON.stringify({ configVersion: 0, layout: 'compact' }));

    storage.initializeStorage();

    assert.deepEqual(readJson('config.json'), { ...readJson('config.json'), configVersion: 1, layout: 'compact' });
    assert.ok('geminiLiveModel' in readJson('config.json'), 'new defaults merged in');
    assert.equal(storage.getApiKey(), 'keep-me');
    assert.equal(storage.getPreferences().fontSize, 'large');
    assert.ok(storage.getSession('200'));
    assert.ok(fs.existsSync(path.join(dir, 'logs', '200.json')));
    assert.ok(fs.existsSync(file('prep-materials.json')));
});

test('saveSession writes readable Markdown in history-md, derives title, and exposes full-text searchText', () => {
    const id1 = '1734880000000';
    storage.saveSession(id1, {
        profile: 'interview',
        model: 'gemini-helium',
        prepFiles: ['zalando_search_brief.md'],
        conversationHistory: [
            {
                timestamp: 1734880005000,
                transcription: 'Why use InfoNCE loss instead of triplet loss for retrieval?',
                ai_response: 'InfoNCE compares against **all in-batch negatives** at once, giving smoother gradients.',
            },
        ],
    });

    const mdPath = storage.getSessionMarkdownPath(id1, 1734880000000);
    assert.ok(fs.existsSync(mdPath), 'Markdown file should exist in history-md');
    const md = fs.readFileSync(mdPath, 'utf8');
    assert.match(md, /^# zalando search brief/m);
    assert.match(md, /\*\*Profile:\*\* interview/);
    assert.match(md, /\*\*Model:\*\* gemini-helium/);
    assert.match(md, /\*\*Prep Files:\*\* zalando_search_brief\.md/);
    assert.match(md, /Why use InfoNCE loss instead of triplet loss/);
    assert.match(md, /\*\*Answer:\*\*/);
    assert.match(md, /all in-batch negatives/);

    // No leftover .tmp files in history-md
    assert.deepEqual(
        fs.readdirSync(storage.getHistoryMarkdownDir()).filter(f => f.endsWith('.tmp')),
        []
    );

    // Title falls back to first question when no explicit title or prepFiles
    const id2 = '1734880100000';
    storage.saveSession(id2, {
        profile: 'discussant',
        conversationHistory: [
            {
                timestamp: 1734880105000,
                transcription: 'How does reciprocal rank fusion combine lexical and semantic scores?',
                ai_response: 'RRF sums $1 / (k + r_i)$ across rankers so score calibration is unnecessary.',
            },
        ],
    });

    // Explicit title takes highest precedence
    const id3 = '1734880200000';
    storage.saveSession(id3, {
        title: 'Zalando Final Loop',
        prepFiles: ['ignored_for_title.md'],
        conversationHistory: [],
    });

    const sessions = storage.getAllSessions();
    const s1 = sessions.find(s => s.sessionId === id1);
    const s2 = sessions.find(s => s.sessionId === id2);
    const s3 = sessions.find(s => s.sessionId === id3);

    assert.equal(s1.title, 'zalando search brief');
    assert.equal(s1.model, 'gemini-helium');
    assert.deepEqual(s1.prepFiles, ['zalando_search_brief.md']);
    assert.equal(typeof s1.durationMs, 'number');
    assert.ok(s1.searchText.includes('infonce'));
    assert.ok(s1.searchText.includes('in-batch negatives'));

    assert.match(s2.title, /^How does reciprocal rank fusion combine lexical/);
    assert.ok(s2.searchText.includes('score calibration'));

    assert.equal(s3.title, 'Zalando Final Loop');

    // deleteSession cleans up matching .md file
    assert.equal(storage.deleteSession(id1), true);
    assert.equal(fs.existsSync(mdPath), false);

    // deleteAllSessions cleans up remaining .md files too
    assert.equal(storage.deleteAllSessions(), true);
    assert.deepEqual(fs.readdirSync(storage.getHistoryMarkdownDir()).filter(f => f.endsWith('.md')), []);
});

test('F3: interrupted answers are labelled in the history Markdown', () => {
    const id = '1734880300000';
    storage.saveSession(id, {
        conversationHistory: [
            { timestamp: 1734880301000, transcription: 'Which queue?', ai_response: 'Use Kafka because', interrupted: true },
            { timestamp: 1734880302000, transcription: 'Why?', ai_response: 'It keeps order.' },
        ],
    });
    const md = fs.readFileSync(storage.getSessionMarkdownPath(id, 1734880300000), 'utf8');
    assert.match(md, /\*\*Answer \(interrupted\):\*\*\n\nUse Kafka because/);
    assert.match(md, /\*\*Answer:\*\*\n\nIt keeps order\./);
    assert.equal(storage.getSession(id).conversationHistory[0].interrupted, true);
});
