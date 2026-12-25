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
    assert.match(p, /Whitsun/);
    assert.match(p, /PREP FACT 42/);
    assert.ok(!getSystemPrompt('discussant', '', false).includes('preparatory materials\n-----'));
});

test('F3: short check-ins are small talk, longer questions with the same opening are not', () => {
    for (const t of [
        'Can you hear both of us okay?',
        'Hi Hasse, can you hear us?',
        'So, can you hear me now?',
        'Okay can you see my screen?',
        'Are you still there?',
        'Are you ready to start?',
        'Is my audio okay?',
        'How are you today?',
        'Shall we begin?',
        'Does that make sense?',
        'Is that okay with you?',
        'Give me a second.',
        'Do you need a moment?',
        'Hello?',
    ])
        assert.ok(!isQuestion(t), t);
    for (const t of [
        'Can you hear the difference between the two samples?',
        'Can you see this working at our scale?',
        'Does that make sense from a cost perspective?',
        'Can you hear us okay, and what is your notice period?',
        'Are you comfortable with on-call work?',
        'How are you handling cold start?',
    ])
        assert.ok(isQuestion(t), t);
});

test('F6: short statement-form prompts are recognised', () => {
    for (const t of ['Talk me through your ranking project.', 'Take us through the design.', "I'd love to hear about your team."])
        assert.ok(isQuestion(t), t);
});

test('F8: suggestions are labelled as possibly not spoken in every context the model gets', () => {
    const m = new DiscussionMemory();
    m.addOtherPartyUtterance('What did you build?');
    m.addAssistantAnswer('', 'I built a ranking service.');
    m.addUserUtterance('I built a search index.');
    assert.match(m.buildTranscript(), /\[AI answer: suggested, possibly not spoken\]: I built a ranking service\./);
    assert.match(m.buildTranscript(), /\[User\]: I built a search index\./);
    assert.match(m.buildReconnectContext(), /your own earlier suggestions, not statements by the user/);
    for (let i = 0; i < 35; i++) m.addOtherPartyUtterance('filler '.repeat(40));
    assert.match(m.buildReconnectContext({ maxChars: 12000 }), /- AI answer: suggested, possibly not spoken: I built/, 'also in the summary');
});

test('F6: getLastHeard joins the last run of turns and stops at an answer or a long gap', () => {
    const m = new DiscussionMemory();
    assert.equal(m.getLastHeard(), '');
    m.addOtherPartyUtterance('Old question?');
    m.addAssistantAnswer('', 'Old answer.');
    m.addOtherPartyUtterance('In your last role');
    m.addUserUtterance('Mm.');
    m.addOtherPartyUtterance('there was a ranking project.');
    assert.equal(m.getLastHeard(), 'In your last role there was a ranking project.');
    m.transcript.find(e => e.text === 'In your last role').ts -= 120000;
    assert.equal(m.getLastHeard(), 'there was a ranking project.');
    m.addAssistantAnswer('', 'New answer.');
    assert.equal(m.getLastHeard(), 'there was a ranking project.', 'pressing again answers the same prompt');
});
