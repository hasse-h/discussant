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
