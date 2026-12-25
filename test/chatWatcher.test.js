const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const { parseLines, parseReaderOutput, isSelfSender, createDeduplicator } = require('../src/utils/chatParser');
const { createChatWatcher } = require('../src/utils/chatWatcher');
const { createCascade, buildCascadeRequest } = require('../src/utils/vertexCascade');
const { NO_RESPONSE_TOKEN } = require('../src/utils/silence');
const { DiscussionMemory } = require('../src/utils/discussionMemory');

test('chatParser: parses Google Meet and Microsoft Teams AX items and grouped/multi-line raw text', () => {
    const meetLines = ['Alice', '10:15 AM', 'Can we ship this on Friday?', 'Bob • 10:16 AM', 'Sounds good!'];
    const parsedMeet = parseLines(meetLines, { platform: 'meet', app: 'Google Chrome' });
    assert.equal(parsedMeet.length, 2);
    assert.deepEqual(parsedMeet[0], {
        sender: 'Alice',
        text: 'Can we ship this on Friday?',
        time: '10:15 AM',
        platform: 'meet',
        app: 'Google Chrome',
    });
    assert.deepEqual(parsedMeet[1], {
        sender: 'Bob',
        text: 'Sounds good!',
        time: '10:16 AM',
        platform: 'meet',
        app: 'Google Chrome',
    });

    const teamsPayload = {
        trusted: true,
        windows: [{ app: 'Microsoft Teams', title: 'Standup', platform: 'teams' }],
        messages: [
            { sender: 'Carol', text: 'What is the latency budget?', time: '14:02', platform: 'teams', app: 'Microsoft Teams' },
            { sender: '', text: '', time: '', platform: 'teams', app: 'Microsoft Teams', lines: ['Dave', '14:03', 'Line one', 'Line two'] },
        ],
    };
    const parsedTeams = parseReaderOutput(teamsPayload);
    assert.equal(parsedTeams.length, 3);
    assert.equal(parsedTeams[0].sender, 'Carol');
    assert.equal(parsedTeams[1].sender, 'Dave');
    assert.equal(parsedTeams[1].text, 'Line one');
    assert.equal(parsedTeams[2].sender, 'Dave');
    assert.equal(parsedTeams[2].text, 'Line two');
});

test('chatParser: deduplicates messages and filters self-sent messages', () => {
    assert.equal(isSelfSender('You'), true);
    assert.equal(isSelfSender('me'), true);
    assert.equal(isSelfSender('Hasse Hallström'), true);
    assert.equal(isSelfSender('Alice'), false);
    assert.equal(isSelfSender('CustomSelf', ['CustomSelf']), true);

    const dedup = createDeduplicator();
    const msgs = [
        { sender: 'You', text: 'I will check', time: '10:00', platform: 'meet', app: 'Chrome' },
        { sender: 'Alice', text: 'Are we ready?', time: '10:01', platform: 'meet', app: 'Chrome' },
        { sender: 'Alice', text: 'Are we ready?', time: '10:01', platform: 'meet', app: 'Chrome' },
        { sender: 'Alice', text: 'Are we ready?', time: '', platform: 'meet', app: 'Chrome' },
    ];
    const fresh = dedup.filterNew(msgs, { now: 1000 });
    assert.equal(fresh.length, 1);
    assert.equal(fresh[0].sender, 'Alice');
});

test('chatWatcher: seeds pre-session baseline messages and dispatches only new external messages', async () => {
    let pollCount = 0;
    const dispatched = [];
    const statuses = [];

    const watcher = createChatWatcher({
        pollIntervalMs: 5000,
        debounceMs: 0,
        readOnce: async () => {
            pollCount++;
            if (pollCount === 1) {
                return {
                    trusted: true,
                    windows: [{ app: 'Google Chrome', title: 'Meet - abc', platform: 'meet' }],
                    messages: [{ sender: 'Alice', text: 'Old message before session', time: '09:59', platform: 'meet', app: 'Google Chrome' }],
                };
            }
            return {
                trusted: true,
                windows: [{ app: 'Google Chrome', title: 'Meet - abc', platform: 'meet' }],
                messages: [
                    { sender: 'Alice', text: 'Old message before session', time: '09:59', platform: 'meet', app: 'Google Chrome' },
                    { sender: 'You', text: 'My own message', time: '10:00', platform: 'meet', app: 'Google Chrome' },
                    { sender: 'Bob', text: 'What is our SLA?', time: '10:01', platform: 'meet', app: 'Google Chrome' },
                ],
            };
        },
        onMessage: msg => dispatched.push(msg),
        onAccessibilityStatus: s => statuses.push(s),
    });

    watcher.start();
    await new Promise(r => setTimeout(r, 20));
    assert.equal(dispatched.length, 0);
    assert.deepEqual(statuses, [{ trusted: true }]);

    await watcher.pollOnce();
    watcher.stop();

    assert.equal(dispatched.length, 1);
    assert.equal(dispatched[0].sender, 'Bob');
    assert.equal(dispatched[0].text, 'What is our SLA?');
});

test('chatWatcher: handles missing Accessibility permission gracefully without crashing', async () => {
    const statuses = [];
    const dispatched = [];

    const watcher = createChatWatcher({
        pollIntervalMs: 5000,
        debounceMs: 0,
        readOnce: async () => ({ trusted: false, windows: [], messages: [] }),
        onMessage: msg => dispatched.push(msg),
        onAccessibilityStatus: s => statuses.push(s),
    });

    watcher.start();
    await new Promise(r => setTimeout(r, 20));
    watcher.stop();

    assert.deepEqual(statuses, [{ trusted: false }]);
    assert.equal(dispatched.length, 0);
});

test('vertexCascade: chat messages are framed with sender and [NO_RESPONSE] filters small talk', async () => {
    const req = buildCascadeRequest({
        model: 'gemini-helium',
        thinkingLevel: 'MINIMAL',
        systemPrompt: 'sys',
        transcript: '',
        question: 'Thanks!',
        source: 'chat',
        sender: 'Alice',
    });
    const promptText = req.contents[0].parts[0].text;
    assert.match(promptText, /Alice typed in the meeting chat/);
    assert.match(promptText, /<chat_message>Thanks!<\/chat_message>/);
    assert.ok(promptText.includes(NO_RESPONSE_TOKEN));

    const saved = [];
    const sent = [];
    const memory = new DiscussionMemory();
    const cascade = createCascade({
        getClient: () => ({
            models: {
                async generateContentStream() {
                    return (async function* () {
                        yield { candidates: [{ content: { parts: [{ text: NO_RESPONSE_TOKEN }] } }] };
                    })();
                },
            },
        }),
        getSettings: () => ({ cascadeModel: 'gemini-helium', thinkingLevel: 'MINIMAL' }),
        getSystemPrompt: () => 'sys',
        memory,
        send: (ch, data) => sent.push([ch, data]),
        saveTurn: (q, a, meta) => saved.push({ q, a, meta }),
        retryDelayMs: 1,
    });

    const res = await cascade.answer('Sounds good!', { source: 'chat', sender: 'Alice' });
    assert.equal(res.success, true);
    assert.equal(saved.length, 0);
});

test('vertexCascade: spoken and chat questions queue without clobbering each other', async () => {
    const saved = [];
    const memory = new DiscussionMemory();
    let callIdx = 0;

    const cascade = createCascade({
        getClient: () => ({
            models: {
                async generateContentStream() {
                    const idx = ++callIdx;
                    return (async function* () {
                        await new Promise(r => setTimeout(r, 20));
                        yield { candidates: [{ content: { parts: [{ text: `Answer ${idx}` }] } }] };
                    })();
                },
            },
        }),
        getSettings: () => ({ cascadeModel: 'gemini-helium', thinkingLevel: 'MINIMAL' }),
        getSystemPrompt: () => 'sys',
        memory,
        send: () => {},
        saveTurn: (q, a, meta) => saved.push({ q, a, meta }),
        retryDelayMs: 1,
    });

    const p1 = cascade.answer('Spoken question?', { source: 'other_party' });
    const p2 = cascade.answer('Chat question?', { source: 'chat', sender: 'Alice' });
    const [r1, r2] = await Promise.all([p1, p2]);

    assert.equal(r1.success, true);
    assert.equal(r2.success, true);
    assert.equal(saved.length, 2);
    assert.equal(saved[0].q, 'Spoken question?');
    assert.equal(saved[0].meta.source, 'other_party');
    assert.equal(saved[1].q, 'Chat question?');
    assert.equal(saved[1].meta.source, 'chat');
    assert.equal(saved[1].meta.sender, 'Alice');
});

test('storage: answerChatQuestions preference persists and history-md logs source and sender', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'discussant-chat-test-'));
    const prevDir = process.env.DISCUSSANT_CONFIG_DIR;
    process.env.DISCUSSANT_CONFIG_DIR = tmpDir;

    try {
        delete require.cache[require.resolve('../src/storage')];
        const storage = require('../src/storage');

        const prefs = storage.getPreferences();
        assert.equal(prefs.answerChatQuestions, true);

        storage.updatePreference('answerChatQuestions', false);
        assert.equal(storage.getPreferences().answerChatQuestions, false);

        const sessionId = String(Date.now());
        storage.saveSession(sessionId, {
            profile: 'discussant',
            conversationHistory: [
                {
                    timestamp: Date.now(),
                    transcription: 'What is the ETA?',
                    ai_response: 'Friday afternoon.',
                    source: 'chat',
                    sender: 'Alice',
                },
                {
                    timestamp: Date.now(),
                    transcription: 'Any blockers?',
                    ai_response: 'None.',
                    source: 'audio',
                },
            ],
        });

        const loaded = storage.getSession(sessionId);
        assert.equal(loaded.conversationHistory[0].source, 'chat');
        assert.equal(loaded.conversationHistory[0].sender, 'Alice');
        assert.equal(loaded.conversationHistory[1].source, 'audio');

        const mdFiles = fs.readdirSync(path.join(tmpDir, 'history-md'));
        assert.equal(mdFiles.length, 1);
        const md = fs.readFileSync(path.join(tmpDir, 'history-md', mdFiles[0]), 'utf8');
        assert.match(md, /### Chat · Alice \[chat\]/);
        assert.match(md, /### Audio \[audio\]/);
    } finally {
        if (prevDir === undefined) delete process.env.DISCUSSANT_CONFIG_DIR;
        else process.env.DISCUSSANT_CONFIG_DIR = prevDir;
        fs.rmSync(tmpDir, { recursive: true, force: true });
    }
});

test('preload: question-meta and chat-accessibility-status are in RECEIVE_CHANNELS, open-accessibility-settings in INVOKE_CHANNELS', () => {
    const Module = require('module');
    const origLoad = Module._load;
    let exposedApi = null;
    const invoked = [];
    const listeners = [];

    Module._load = function (request, parent, isMain) {
        if (request === 'electron') {
            return {
                contextBridge: {
                    exposeInMainWorld: (name, api) => {
                        if (name === 'electronAPI') exposedApi = api;
                    },
                },
                ipcRenderer: {
                    invoke: ch => {
                        invoked.push(ch);
                        return Promise.resolve();
                    },
                    send: () => {},
                    on: ch => listeners.push(ch),
                    removeListener: () => {},
                },
                webUtils: { getPathForFile: () => '' },
            };
        }
        return origLoad.call(this, request, parent, isMain);
    };

    try {
        delete require.cache[require.resolve('../src/preload')];
        require('../src/preload');
    } finally {
        Module._load = origLoad;
        delete require.cache[require.resolve('../src/preload')];
    }

    assert.ok(exposedApi, 'preload should expose electronAPI');
    assert.doesNotThrow(() => exposedApi.on('question-meta', () => {}));
    assert.doesNotThrow(() => exposedApi.on('chat-accessibility-status', () => {}));
    assert.throws(() => exposedApi.invoke('question-meta'), /IPC channel not allowed: question-meta/);
    assert.doesNotThrow(() => exposedApi.invoke('open-accessibility-settings'));
    assert.ok(listeners.includes('question-meta'));
    assert.ok(listeners.includes('chat-accessibility-status'));
    assert.ok(invoked.includes('open-accessibility-settings'));
});

test('vertexCascade: queue still drains after an unexpected error in one queued turn', async () => {
    const saved = [];
    const memory = new DiscussionMemory();
    let callIdx = 0;

    const cascade = createCascade({
        getClient: () => ({
            models: {
                async generateContentStream() {
                    const idx = ++callIdx;
                    return (async function* () {
                        await new Promise(r => setTimeout(r, 15));
                        yield { candidates: [{ content: { parts: [{ text: `Answer ${idx}` }] } }] };
                    })();
                },
            },
        }),
        getSettings: () => ({ cascadeModel: 'gemini-helium', thinkingLevel: 'MINIMAL' }),
        getSystemPrompt: () => 'sys',
        memory,
        send: () => {},
        saveTurn: (q, a, meta) => {
            if (q === 'First question?') throw new Error('Unexpected saveTurn failure');
            saved.push({ q, a, meta });
        },
        retryDelayMs: 1,
    });

    const p1 = cascade.answer('First question?', { source: 'other_party' }).catch(err => ({ threw: err.message }));
    const p2 = cascade.answer('Second question?', { source: 'chat', sender: 'Bob' });
    const [r1, r2] = await Promise.all([p1, p2]);

    assert.equal(r1.threw, 'Unexpected saveTurn failure');
    assert.equal(r2.success, true);
    assert.equal(saved.length, 1);
    assert.equal(saved[0].q, 'Second question?');
    assert.equal(saved[0].meta.source, 'chat');
    assert.equal(saved[0].meta.sender, 'Bob');
});

test('reader paths: dev checkout resolves the built helper and the JXA fallback next to src', () => {
    const { defaultResolveReader } = require('../src/utils/chatWatcher');
    const paths = defaultResolveReader();
    assert.ok(paths.binaryPath.endsWith(path.join('src', 'assets', 'MeetingChatReader')), paths.binaryPath);
    assert.ok(paths.jxaPath.endsWith(path.join('src', 'native', 'meetingChatReader.jxa.js')), paths.jxaPath);
    const packaged = defaultResolveReader({ isPackaged: true, resourcesPath: '/Apps/Whitsun.app/Contents/Resources' });
    assert.strictEqual(packaged.binaryPath, path.join('/Apps/Whitsun.app/Contents/Resources', 'MeetingChatReader'));
});
