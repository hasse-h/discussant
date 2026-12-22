const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'transport-test-'));
process.env.DISCUSSANT_CONFIG_DIR = tmp;
const logger = require('../src/utils/transportLogger');

after(() => fs.rmSync(tmp, { recursive: true, force: true }));

test('redacts bearer and access tokens', () => {
    const raw = JSON.stringify({
        headers: { Authorization: 'Bearer abc.def-123' },
        url: 'https://x/y?access_token=ya29.secretTOKEN&alt=sse',
        accessToken: 'tok123',
        nested: 'token ya29.A0ARrdaM-xyz here',
        key: 'AIzaSyA1234567890abcdefghijklmnopqrstu',
    });
    const out = logger.redactSecrets(raw);
    for (const secret of ['abc.def-123', 'secretTOKEN', 'tok123', 'A0ARrdaM', 'AIzaSy']) assert.ok(!out.includes(secret), `${secret} leaked: ${out}`);
    assert.match(out, /alt=sse/);
    assert.equal(logger.redactSecrets('plain transcript text'), 'plain transcript text');
});

test('writes redacted events and rotates past the size cap', async () => {
    logger.startTransportLog('123');
    logger.logTransportEvent('request', { auth: 'Bearer leaked-token', pad: 'p'.repeat(1000) });
    logger.logTransportEvent('big', { text: 'a'.repeat(logger.MAX_LOG_BYTES - 300) });
    logger.logTransportEvent('after', { n: 1 });
    await logger.closeTransportLog();

    const logPath = path.join(tmp, 'logs', '123.json');
    const rotated = JSON.parse(fs.readFileSync(`${logPath}.1`, 'utf8'));
    const current = JSON.parse(fs.readFileSync(logPath, 'utf8'));
    assert.deepEqual(
        rotated.map(e => e.type),
        ['session.started', 'request']
    );
    assert.deepEqual(
        current.map(e => e.type),
        ['big', 'after', 'session.closed']
    );
    assert.ok(!fs.readFileSync(`${logPath}.1`, 'utf8').includes('leaked-token'));
});
