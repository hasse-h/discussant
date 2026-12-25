// Meeting chat from the reader's output to a dispatched question, and the reasons logged when nothing is read.
require('./setup');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('node:vm');
const { parseLines, parseReaderOutput, parseClockMinutes, createDeduplicator } = require('../src/utils/chatParser');
const { createChatWatcher, createDiagnosticLimiter, explainScan, defaultRunReader } = require('../src/utils/chatWatcher');

const MOCK_TITLE = 'Whitsun Meet - mock chat test';
const mockHtml = fs.readFileSync(path.join(__dirname, 'fixtures', 'mock-meet.html'), 'utf8');
// What the readers collect from a page: its text nodes in document order.
const textNodes = html =>
    html
        .slice(html.indexOf('<body>'))
        .split(/<[^>]*>/)
        .map(t => t.trim())
        .filter(Boolean);
const clock = t => `${String(new Date(t).getHours()).padStart(2, '0')}:${String(new Date(t).getMinutes()).padStart(2, '0')}`;
const NOON = new Date(2026, 0, 15, 12, 0, 0).getTime();

const scanOf = (lines, { ax = 'ok', ocr = 'not-needed', source = 'ax', title = MOCK_TITLE } = {}) => ({
    trusted: true,
    apps: [{ name: 'Google Chrome', windowCount: 1 }],
    windows: [{ app: 'Google Chrome', title, platform: 'meet', ax, ocr }],
    messages: lines.length ? [{ sender: '', text: '', time: '', platform: 'meet', app: 'Google Chrome', title, source, lines }] : [],
});

// A watcher driven by hand: each scan() feeds one reader result.
function harness(options = {}) {
    const h = { messages: [], problems: [], now: NOON, next: null, reads: 0 };
    h.watcher = createChatWatcher({
        pollIntervalMs: 1e6,
        debounceMs: 0,
        now: () => h.now,
        readOnce: async () => (h.reads++, typeof h.next === 'function' ? h.next() : h.next),
        onMessage: m => h.messages.push(m),
        onDiagnostic: p => h.problems.push(p),
        ...options,
    });
    h.begin = async first => {
        h.next = first;
        h.watcher.start();
        await new Promise(r => setImmediate(r));
    };
    h.scan = async payload => {
        h.next = payload;
        await h.watcher.pollOnce();
    };
    return h;
}

test('parser: the mock Google Meet page gives its three messages with sender and time', () => {
    const messages = parseReaderOutput(scanOf(['Chat messages', ...textNodes(mockHtml)]));
    assert.deepEqual(
        messages.map(m => [m.sender, m.time, m.text]),
        [
            ['Fake Ada', '23:55', 'How do you measure ranking quality?'],
            ['Bob K.', '23:56', 'Note: we meet at 10:30, does that work?'],
            ['You', '23:57', 'Yes, it does.'],
        ]
    );
});

test('parser: panel labels and text without a sender are not messages', () => {
    assert.deepEqual(parseLines(['Meeting details', 'Ada joined', 'In-call messages', 'Chat messages']), []);
    const lines = ['Ada', '10:00', 'Ready?', 'Send a message to everyone', 'Continuous chat is off. Messages will not be saved.'];
    assert.deepEqual(
        parseLines(lines).map(m => m.text),
        ['Ready?']
    );
});

test('parser: sender detection covers initials, Nordic times and OCR lines, not sentences', () => {
    assert.deepEqual(
        parseLines(['Matti M.', '23.55', 'Miksi?']).map(m => [m.sender, m.time]),
        [['Matti M.', '23.55']]
    );
    assert.deepEqual(
        parseLines(['Ada', '10:00 a.m.', 'Hi']).map(m => m.time),
        ['10:00 a.m.']
    );
    const ocr = parseLines(['Fake Ada 23:55', 'Why this metric?', 'Meet at 10:30'], { ocr: true });
    assert.deepEqual(
        ocr.map(m => [m.sender, m.text]),
        [
            ['Fake Ada', 'Why this metric?'],
            ['Fake Ada', 'Meet at 10:30'],
        ]
    );
    assert.equal(parseLines(['Ada', '10:00', 'Friday 10:30']).at(-1).text, 'Friday 10:30', 'outside OCR this is a message');
});

test('parser: clock times', () => {
    assert.equal(parseClockMinutes('23:55'), 1435);
    assert.equal(parseClockMinutes('12:05 AM'), 5);
    assert.equal(parseClockMinutes('1.30 p.m.'), 810);
    assert.equal(parseClockMinutes('Yesterday 10:00'), null);
    assert.equal(parseClockMinutes(''), null);
});

test('deduplicator: memory is bounded, and a message still on screen is never forgotten', () => {
    const d = createDeduplicator({ maxEntries: 50 });
    const visible = { sender: 'Ada', text: 'Still on screen?', time: '10:00' };
    assert.equal(d.filterNew([visible]).length, 1);
    for (let i = 0; i < 500; i++) assert.equal(d.filterNew([visible, { sender: 'Bob', text: `message ${i}`, time: '10:01' }]).length, 1);
    assert.equal(d.size(), 50);
    assert.equal(d.filterNew([{ sender: 'Ada', text: 'Still on screen', time: '10:00' }]).length, 0, 'OCR lost the question mark');
});

test('watcher: messages sent to the mock page during a session are dispatched, own messages are not', async () => {
    const h = harness();
    await h.begin(scanOf(['In-call messages'])); // empty chat
    await h.scan(scanOf(textNodes(mockHtml)));
    assert.deepEqual(
        h.messages.map(m => m.sender),
        ['Fake Ada', 'Bob K.']
    );
    await h.scan(scanOf(textNodes(mockHtml)));
    assert.equal(h.messages.length, 2, 'each message once');
    h.watcher.stop();
});

test('watcher: when the page becomes readable late, only messages sent since the start are answered', async () => {
    const h = harness();
    await h.begin(scanOf([], { ax: 'no-web-area' })); // Chromium accessibility was still off
    h.now = NOON + 90000;
    await h.scan(scanOf(['Ada', clock(NOON - 20 * 60000), 'Old question?', 'Bob', clock(NOON + 60000), 'New question?']));
    assert.deepEqual(
        h.messages.map(m => m.text),
        ['New question?']
    );
    await h.scan(scanOf(['Ada', clock(NOON - 20 * 60000), 'Old question?', 'Bob', clock(NOON + 60000), 'New question?']));
    assert.equal(h.messages.length, 1);
    h.watcher.stop();
});

test('watcher: opening the chat panel does not answer everything written before the session', async () => {
    const h = harness();
    await h.begin(scanOf(['Meeting details']));
    const old = [1, 2, 3, 4, 5].flatMap(i => ['Ada', clock(NOON - (60 - i) * 60000), `Old question ${i}?`]);
    await h.scan(scanOf([...old, 'Bob', clock(NOON), 'New question?']));
    assert.deepEqual(
        h.messages.map(m => m.text),
        ['New question?']
    );
    h.watcher.stop();
});

test('watcher: a scan that ends after stop() is ignored, also when the watcher was started again', async () => {
    let finish;
    const h = harness();
    await h.begin(scanOf(['In-call messages']));
    const late = h.scan(() => new Promise(resolve => (finish = resolve)));
    h.watcher.stop();
    await h.begin(scanOf(['In-call messages']));
    finish(scanOf(['Ada', '12:00', 'Late?']));
    await late;
    assert.deepEqual(h.messages, []);
    await h.scan(scanOf(['Bob', '12:00', 'On time?']));
    assert.deepEqual(
        h.messages.map(m => m.text),
        ['On time?'],
        'the new run is not blocked by the old scan'
    );
    h.watcher.stop();
});

test('watcher: stop() aborts the running reader; no scans while the screen is locked', async () => {
    let signal;
    let paused = false;
    const h = harness({ readOnce: s => ((signal = s), new Promise(() => {})), isPaused: () => paused });
    await h.begin(null);
    assert.equal(signal.aborted, false);
    h.watcher.stop();
    assert.equal(signal.aborted, true);

    paused = true;
    const locked = harness({ isPaused: () => paused });
    await locked.begin(scanOf([]));
    assert.equal(locked.reads, 0);
    paused = false;
    await locked.scan(scanOf(['In-call messages']));
    assert.equal(locked.reads, 1);
    locked.watcher.stop();
});

test('watcher: a failing message handler is logged and does not stop the rest', async t => {
    const logged = t.mock.method(console, 'error', () => {});
    const seen = [];
    const h = harness({
        onMessage: m => {
            seen.push(m.text);
            if (seen.length === 1) throw new Error('boom');
        },
    });
    await h.begin(scanOf(['In-call messages']));
    await h.scan(scanOf(['Ada', '12:00', 'One?', 'Bob', '12:00', 'Two?']));
    assert.deepEqual(seen, ['One?', 'Two?']);
    assert.equal(logged.mock.callCount(), 1);
    h.watcher.stop();
});

test('diagnostics: every way to read nothing has its own reason, without window titles or chat text', () => {
    const reason = (payload, count = 0) => explainScan(payload, count)?.reason;
    assert.equal(reason(null), 'reader-failed');
    assert.equal(reason({ error: { code: 'reader-timeout', message: 'x' } }), 'reader-timeout');
    assert.equal(reason({ trusted: false }), 'no-accessibility-permission');
    const none = explainScan({ trusted: true, apps: [{ name: 'Google Chrome', windowCount: 2 }], windows: [] }, 0);
    assert.equal(none.reason, 'no-meeting-window');
    assert.match(none.message, /Google Chrome \(2 windows\)/);
    assert.equal(reason(scanOf([], { ax: 'no-web-area', ocr: 'no-permission' })), 'no-screen-recording-permission');
    assert.equal(reason(scanOf([], { ax: 'empty', ocr: 'empty' })), 'window-empty');
    const closed = explainScan(scanOf(['Secret text']), 0);
    assert.equal(closed.reason, 'no-chat-messages');
    assert.doesNotMatch(closed.message, /Secret|mock chat/);
    assert.equal(explainScan(scanOf(['x']), 1), null);
});

test('diagnostics: an unchanged problem is repeated at most once a minute, and recovery is reported once', () => {
    let now = 0;
    const out = [];
    const d = createDiagnosticLimiter(p => out.push(p.reason), { now: () => now });
    const a = { reason: 'a', message: '' };
    const b = { reason: 'b', message: '' };
    for (let i = 0; i < 59; i++, now += 1000) d.note(i % 2 ? b : a);
    assert.deepEqual(out, ['a', 'b'], 'alternating problems do not flood the log');
    now = 60000;
    d.note(a);
    d.note(null);
    d.note(null);
    d.note(a);
    assert.deepEqual(out, ['a', 'b', 'a', 'ok', 'a']);
});

test('watcher: reader failures reach the diagnostics', async () => {
    const h = harness();
    await h.begin({ error: { code: 'reader-timeout', message: 'no result' } });
    await h.scan(() => Promise.reject(new Error('spawn failed')));
    assert.deepEqual(
        h.problems.map(p => p.reason),
        ['reader-timeout', 'scan-failed']
    );
    h.watcher.stop();
});

test('reader process: output, exit errors, timeouts and bad output are told apart', async () => {
    const run = (err, stdout = '', stderr = '') =>
        defaultRunReader({
            binaryPath: '/reader',
            jxaPath: '/jxa',
            fsImpl: { existsSync: () => true },
            execFileImpl: (cmd, args, opts, done) => done(err, stdout, stderr),
        });
    assert.deepEqual(await run(null, '{"trusted":true}\n'), { trusted: true });
    assert.equal((await run(Object.assign(new Error('x'), { killed: true }))).error.code, 'reader-timeout');
    assert.deepEqual((await run(new Error('exit 1'), '', 'dyld: missing')).error, { code: 'reader-failed', message: 'dyld: missing' });
    assert.equal((await run(null, 'not json')).error.code, 'reader-bad-output');
    const missing = await defaultRunReader({ binaryPath: '/reader', jxaPath: '/jxa', fsImpl: { existsSync: () => false } });
    assert.equal(missing.error.code, 'reader-missing');
});

// ---- The JXA fallback, run in node with a fake System Events ----

const jxaSource = fs.readFileSync(path.join(__dirname, '..', 'src', 'native', 'meetingChatReader.jxa.js'), 'utf8');
const node = (role, { value = '', title = '', description = '', children = [] } = {}) => ({
    role: () => role,
    value: () => value,
    title: () => title,
    name: () => title,
    description: () => description,
    uiElements: () => (typeof children === 'function' ? children() : children),
    attributes: { byName: () => ({ value: () => '' }) },
});

function loadJxa(procs = []) {
    const context = vm.createContext({
        ObjC: { import() {} },
        $: { AXIsProcessTrusted: () => true },
        delay() {},
        Application: () => ({ applicationProcesses: { whose: () => () => procs } }),
    });
    vm.runInContext(jxaSource, context);
    return context;
}

test('JXA reader: meeting windows are recognised by title or address', () => {
    const jxa = loadJxa();
    const platform = (app, id, title, url = '') => jxa.detectPlatform(jxa.appKind(app, id), title, url);
    for (const title of [
        MOCK_TITLE,
        `${MOCK_TITLE} - Google Chrome – Work`,
        'Meet - abc-defg-hij',
        'Meet – Weekly sync',
        'Weekly sync - Google Meet',
        'Meet',
    ])
        assert.equal(platform('Google Chrome', 'com.google.Chrome', title), 'meet', title);
    for (const title of ['Nice to meet you - Blog', 'Meeting notes - Docs', 'Meet Bob – Calendar'])
        assert.equal(platform('Google Chrome', 'com.google.Chrome', title), null, title);
    assert.equal(platform('Brave Browser', 'com.brave.Browser', 'Anything', 'https://meet.google.com/abc'), 'meet');
    assert.equal(platform('Google Meet', 'com.google.Chrome.app.kjgfgldnnfoeklkmfkjfagphfepbbdan', 'Google Meet'), 'meet');
    assert.equal(platform('Microsoft Teams', 'com.microsoft.teams2', 'Standup'), 'teams');
    assert.equal(platform('Archive Utility', 'com.apple.archiveutility', MOCK_TITLE), null, '"arc" is matched as a whole name');
});

test('JXA reader: Chromium accessibility is switched on once, then the page is read; toolbar text does not count', () => {
    const enabled = [];
    let scans = 0;
    const page = node('AXWebArea', { children: textNodes(mockHtml).map(value => node('AXStaticText', { value })) });
    const toolbar = node('AXGroup', { description: 'Bookmarks', children: [node('AXStaticText', { value: 'Bookmarks' })] });
    const win = node('AXWindow', { title: MOCK_TITLE, children: () => (enabled.length && ++scans > 2 ? [toolbar, page] : [toolbar]) });
    const attributes = {
        byName: name => ({
            set value(on) {
                enabled.push([name, on]);
            },
        }),
    };
    const chrome = { name: () => 'Google Chrome', bundleIdentifier: () => 'com.google.Chrome', windows: () => [win], attributes };
    const out = JSON.parse(loadJxa([chrome]).run());
    assert.deepEqual(enabled, [
        ['AXManualAccessibility', true],
        ['AXEnhancedUserInterface', true],
    ]);
    assert.equal(out.windows[0].ax, 'ok');
    assert.equal(parseReaderOutput(out).length, 3);
    assert.ok(!out.messages[0].lines.includes('Bookmarks'));
});
