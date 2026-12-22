const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { DiscussionMemory, isQuestion } = require('../src/utils/discussionMemory');
const { detectGcloudDefaults, resolveVertexConfig, checkVertexAuthStatus, createVertexGenAIClient } = require('../src/utils/vertexAuth');
const { getSystemPrompt } = require('../src/utils/prompts');

test('records transcript, questions and Q&A', () => {
    const m = new DiscussionMemory();
    m.addOtherPartyUtterance('Hello everyone');
    assert.strictEqual(m.lastQuestion, null);
    m.addOtherPartyUtterance('What is your pricing model?');
    m.addAssistantAnswer('', 'Per seat, **€20/month**. Volume discounts above 100 seats.');
    m.addOtherPartyUtterance('   ');
    assert.strictEqual(m.getTurnCount(), 3);
    assert.deepStrictEqual(
        m.getRecentQA(5).map(q => q.question),
        ['What is your pricing model?']
    );
    const snap = m.getSnapshot();
    assert.deepStrictEqual(
        snap.transcript.map(e => e.speaker),
        ['other_party', 'other_party', 'assistant']
    );
    snap.transcript.length = 0; // snapshot is a copy
    assert.strictEqual(m.getTurnCount(), 3);
    m.reset();
    assert.strictEqual(m.getTurnCount(), 0);
    assert.strictEqual(m.buildReconnectContext(), '');
});

test('question detection', () => {
    assert.ok(isQuestion('how does it scale'));
    assert.ok(isQuestion('You said 99.9%?'));
    assert.ok(!isQuestion('Thanks, that makes sense.'));
});

test('reconnect context keeps recent turns verbatim, summarizes earlier ones, and stays in budget', () => {
    const m = new DiscussionMemory();
    for (let i = 0; i < 300; i++) {
        m.addOtherPartyUtterance(`Question number ${i}: what about topic ${i}? ` + 'detail '.repeat(30));
        m.addAssistantAnswer(null, `Answer ${i} is short. ` + 'support '.repeat(40));
    }
    const ctx = m.buildReconnectContext({ maxChars: 12000 });
    assert.ok(ctx.length <= 12000 + 600, `context too long: ${ctx.length}`);
    assert.match(ctx, /Answer 299 is short\. support/); // latest turn verbatim
    assert.match(ctx, /Summary of earlier discussion/);
    assert.match(ctx, /earlier points omitted/);
    assert.ok(m.getStatus().summaryLength > 0);
    assert.strictEqual(m.getStatus().lastQuestion.startsWith('Question number 299'), true);
});

test('single huge turn is clipped, not dropped', () => {
    const m = new DiscussionMemory();
    m.addOtherPartyUtterance('x'.repeat(50000));
    const ctx = m.buildReconnectContext({ maxChars: 4000 });
    assert.ok(ctx.length < 5000);
    assert.match(ctx, /Other party/);
});

test('detectGcloudDefaults reads gcloud config and ADC without exposing secrets', t => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gcloud-'));
    fs.mkdirSync(path.join(dir, 'configurations'));
    fs.writeFileSync(path.join(dir, 'active_config'), 'work\n');
    fs.writeFileSync(
        path.join(dir, 'configurations', 'config_work'),
        '[core]\nproject = my-proj\naccount = a@b.c\n\n[compute]\nregion = europe-north1\n'
    );
    fs.writeFileSync(
        path.join(dir, 'application_default_credentials.json'),
        JSON.stringify({ type: 'authorized_user', client_secret: 'SECRET', refresh_token: 'RTOKEN' })
    );
    const saved = { ...process.env };
    t.after(() => {
        process.env = saved;
        fs.rmSync(dir, { recursive: true, force: true });
    });
    for (const k of [
        'GOOGLE_APPLICATION_CREDENTIALS',
        'GOOGLE_CLOUD_PROJECT',
        'CLOUDSDK_CORE_PROJECT',
        'GOOGLE_CLOUD_LOCATION',
        'CLOUDSDK_COMPUTE_REGION',
    ])
        delete process.env[k];
    process.env.CLOUDSDK_CONFIG = dir;

    const d = detectGcloudDefaults();
    assert.strictEqual(d.configName, 'work');
    assert.strictEqual(d.project, 'my-proj');
    assert.strictEqual(d.region, 'europe-north1');
    assert.strictEqual(d.adcAvailable, true);
    assert.strictEqual(d.adcType, 'authorized_user');
    assert.ok(!JSON.stringify(d).includes('SECRET') && !JSON.stringify(d).includes('RTOKEN'));

    const cfg = resolveVertexConfig({ vertexProject: '' });
    assert.strictEqual(cfg.project, 'my-proj'); // auto-filled
    assert.strictEqual(cfg.location, 'global');
    assert.strictEqual(cfg.model, 'gemini-3.8-live');
    assert.strictEqual(cfg.authMode, 'adc');

    fs.rmSync(path.join(dir, 'application_default_credentials.json'));
    assert.strictEqual(detectGcloudDefaults().adcAvailable, false);
});

test('checkVertexAuthStatus validates modes before any network call', async () => {
    const sa = path.join(os.tmpdir(), `not-sa-${process.pid}.json`);
    fs.writeFileSync(sa, JSON.stringify({ type: 'authorized_user' }));
    try {
        let r = await checkVertexAuthStatus({ vertexProject: 'p', vertexAuthMode: 'service_account', vertexServiceAccountPath: sa });
        assert.strictEqual(r.ok, false);
        assert.match(r.message, /not a service account/);
        r = await checkVertexAuthStatus({ vertexProject: 'p', vertexAuthMode: 'service_account', vertexServiceAccountPath: '/nope.json' });
        assert.match(r.message, /Cannot read/);
        r = await checkVertexAuthStatus({ vertexProject: 'p', vertexAuthMode: 'access_token' });
        assert.match(r.message, /requires a token/);
        r = await checkVertexAuthStatus({ vertexProject: 'p', vertexAuthMode: 'bogus' });
        assert.match(r.message, /Unknown Vertex auth mode/);
        assert.ok(!('accessToken' in r));
    } finally {
        fs.rmSync(sa);
    }
});

test('createVertexGenAIClient builds a vertex client for access_token mode', () => {
    const client = createVertexGenAIClient({
        vertexProject: 'p',
        vertexLocation: 'eu',
        vertexAuthMode: 'access_token',
        vertexAccessToken: 'ya29.fake',
    });
    assert.strictEqual(client.vertexai, true);
    assert.ok(client.live);
});

test('discussant prompt is default and includes prep materials', () => {
    const p = getSystemPrompt('unknown-profile', 'ctx', false, 'PREP FACT 42');
    assert.match(p, /Discussant/);
    assert.match(p, /PREP FACT 42/);
    assert.ok(!getSystemPrompt('discussant', '', false).includes('preparatory materials\n-----'));
});
