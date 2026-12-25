// Tests must not read or write the settings of the machine they run on.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

const root = path.join(__dirname, '..');

test('npm test loads test/setup.js before every test file', () => {
    assert.match(require('../package.json').scripts.test, /^node --require \.\/test\/setup\.js --test /);
});

test('with test/setup.js, storage and prep materials use a temporary folder that is removed afterwards', () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'whitsun-home-'));
    try {
        const script = `
            const storage = require('./src/storage');
            storage.initializeStorage();
            storage.updatePreference('fontSize', 33);
            console.log(JSON.stringify([storage.getConfigDir(), require('./src/utils/prepMaterials').getPrepDir()]));`;
        const env = { ...process.env, HOME: home, DISCUSSANT_CONFIG_DIR: path.join(home, 'real') };
        const out = execFileSync(process.execPath, ['--require', './test/setup.js', '-e', script], { cwd: root, env, encoding: 'utf8' });
        for (const dir of JSON.parse(out.trim().split('\n').at(-1))) {
            assert.ok(dir.startsWith(path.join(os.tmpdir(), 'whitsun-test-')), dir);
            assert.equal(fs.existsSync(path.dirname(dir)), false, 'cleaned up');
        }
        assert.deepEqual(fs.readdirSync(home), []);
    } finally {
        fs.rmSync(home, { recursive: true, force: true });
    }
});

test('a test file that loads storage is isolated when it is run on its own, too', () => {
    const own = /require\('\.\/setup'\)|process\.env\.DISCUSSANT_CONFIG_DIR = /;
    const loadsStorage = /src\/(?:storage|index|utils\/(?:gemini|window|transportLogger|prepMaterials|myFactsStore))'|src', 'components'/;
    for (const file of fs.readdirSync(__dirname).filter(f => f.endsWith('.test.js') && !['isolation.test.js', 'appName.test.js'].includes(f))) {
        const source = fs.readFileSync(path.join(__dirname, file), 'utf8');
        if (loadsStorage.test(source)) assert.match(source, own, file);
    }
});
