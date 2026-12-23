const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

const root = path.join(__dirname, '..');

// Resolve the default data directories in a child process with the test overrides removed,
// so the real (non-test) paths are checked without touching the user's files.
function defaultDirs(platform) {
    const script = `
        Object.defineProperty(process, 'platform', { value: ${JSON.stringify(platform)} });
        const storage = require(${JSON.stringify(path.join(root, 'src/storage.js'))});
        const prep = require(${JSON.stringify(path.join(root, 'src/utils/prepMaterials.js'))});
        process.stdout.write(JSON.stringify({ config: storage.getConfigDir(), prep: prep.getPrepDir(), autoPrep: prep.getAutoPrepDir() }));
    `;
    const env = { ...process.env };
    delete env.DISCUSSANT_CONFIG_DIR;
    delete env.DISCUSSANT_PREP_DIR;
    return JSON.parse(execFileSync(process.execPath, ['-e', script], { env, encoding: 'utf8' }));
}

test('renaming the app to White Sun keeps the discussant-config data directory', () => {
    const home = os.homedir();
    const expected = {
        darwin: path.join(home, 'Library', 'Application Support', 'discussant-config'),
        win32: path.join(home, 'AppData', 'Roaming', 'discussant-config'),
        linux: path.join(home, '.config', 'discussant-config'),
    };
    for (const platform of ['darwin', 'win32', 'linux']) {
        const dirs = defaultDirs(platform);
        assert.equal(dirs.config, expected[platform], `${platform} config dir`);
        if (platform !== 'linux' || !process.env.XDG_CONFIG_HOME) {
            assert.equal(dirs.prep, expected[platform], `${platform} prep dir`);
        }
        assert.equal(dirs.autoPrep, path.join(dirs.prep, 'auto-prep'), `${platform} auto-prep dir`);
    }
});

test('packaged app and UI use the White Sun name', () => {
    const pkg = require('../package.json');
    const forge = require('../forge.config.js');
    assert.equal(pkg.name, 'discussant', 'npm package name stays internal');
    assert.equal(pkg.productName, 'White Sun');
    assert.equal(forge.packagerConfig.name, 'White Sun');
    assert.equal(forge.packagerConfig.appBundleId, 'com.electron.discussant', 'bundle id unchanged so macOS permissions persist');
    for (const text of Object.values(forge.packagerConfig.extendInfo)) assert.ok(!text.includes('Discussant'), text);

    const read = rel => fs.readFileSync(path.join(root, rel), 'utf8');
    assert.match(read('src/index.js'), /app\.setName\('White Sun'\)/);
    assert.match(read('src/index.html'), /<title>White Sun<\/title>/);
    assert.match(read('src/components/app/CheatingDaddyApp.js'), /<h1>White Sun<\/h1>/);
    assert.match(read('src/components/views/MainView.js'), /page-title">White Sun /);
});
