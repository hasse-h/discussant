// Loaded before every test file (npm test), or by a test itself: tests never see the settings of the machine they run on.
// A test that needs its own folder can still set DISCUSSANT_CONFIG_DIR afterwards.
const fs = require('fs');
const os = require('os');
const path = require('path');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'whitsun-test-'));
process.env.DISCUSSANT_CONFIG_DIR = path.join(dir, 'config');
process.env.DISCUSSANT_PREP_DIR = path.join(dir, 'prep');
process.on('exit', () => fs.rmSync(dir, { recursive: true, force: true }));
