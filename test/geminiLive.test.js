// Exercises the real Vertex session lifecycle in gemini.js with Electron and Vertex stubbed out.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const Module = require('module');

process.env.DISCUSSANT_CONFIG_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'discussant-gemini-'));

const sent = [];
const ipcHandlers = {};
const fakeElectron = {
    BrowserWindow: { getAllWindows: () => [{ webContents: { send: (ch, data) => sent.push([ch, data]) } }] },
    ipcMain: { handle: (channel, fn) => (ipcHandlers[channel] = fn) },
    app: { isPackaged: false, quits: 0, quit() { this.quits++; } },
};
const origLoad = Module._load;
Module._load = function (request, ...rest) {
    return request === 'electron' ? fakeElectron : origLoad.call(this, request, ...rest);
};

const sleep = ms => new Promise(r => setTimeout(r, ms));

class FakeSession {
    constructor(callbacks) {
        this.callbacks = callbacks;
        this.audio = [];
        this.texts = [];
        this.closed = false;
    }
    sendRealtimeInput(msg) {
        if (msg.audio) this.audio.push(Buffer.from(msg.audio.data, 'base64'));
        if (msg.text) this.texts.push(msg.text);
    }
    close() {
        this.closed = true;
    }
    serverClose() {
        this.callbacks.onclose({ code: 1011, reason: 'server went away' });
    }
}

const live = { connects: 0, sessions: [], configs: [], delayMs: 20, beforeResolve: null, rejectAt: null, imageChunks: [] };
const vertexAuth = require('../src/utils/vertexAuth');
let preflight = { ok: true };
vertexAuth.checkVertexAuthStatus = async () => preflight;
vertexAuth.createVertexGenAIClient = () => ({
    live: {
        connect: async ({ callbacks, config }) => {
            live.connects++;
            live.configs.push(config);
            const attempt = live.connects;
            await sleep(live.delayMs);
            if (live.rejectAt === attempt) throw new Error(live.rejectWith || 'connect boom');
            const s = new FakeSession(callbacks);
            live.sessions.push(s);
            if (live.beforeResolve) live.beforeResolve(s);
            return s;
        },
    },
    models: { generateContentStream: async () => (async function* () { yield* live.imageChunks; })() },
});

require('../src/storage').updatePreference('answerChatQuestions', false); // on a Mac the real chat reader would scan open windows
const gemini = require('../src/utils/gemini');
global.geminiSessionRef = { current: null };

const pcm = v => Buffer.alloc(3200, v); // 100 ms of 16 kHz PCM16

test('double start shares one in-flight start and opens a single Live socket (M2)', async () => {
    const [a, b] = await Promise.all([gemini.initializeVertexSession({ prepContext: '' }), gemini.initializeVertexSession({ prepContext: '' })]);
    assert.deepEqual(a, { success: true });
    assert.equal(b, a);
    assert.equal(live.connects, 1);
    assert.equal(global.geminiSessionRef.current, live.sessions[0]);
});

test('audio from the reconnect gap is buffered and replayed into the new session (H5)', async () => {
    const first = global.geminiSessionRef.current;
    gemini.routeAudio('system', pcm(1));
    await sleep(5);
    assert.equal(first.audio.length, 1);

    live.delayMs = 30;
    first.serverClose(); // marks the session closed and starts reconnectVertex
    gemini.routeAudio('system', pcm(2));
    gemini.routeAudio('system', pcm(3));
    await sleep(80);

    const second = global.geminiSessionRef.current;
    assert.notEqual(second, first);
    assert.equal(first.audio.length, 1, 'nothing sent into the dead socket');
    assert.deepEqual(
        second.audio.map(b => b[0]),
        [2, 3],
        'gap audio replayed in order'
    );
    assert.ok(sent.some(([ch, s]) => ch === 'update-status' && s === 'Reconnected! Listening...'));
});

test('a session that closes before the swap is not reported as reconnected (H5)', async () => {
    sent.length = 0;
    const current = global.geminiSessionRef.current;
    let n = 0;
    live.beforeResolve = s => {
        if (++n === 1) s.callbacks.onclose({ code: 1011, reason: 'died during setup swap' }); // close lands after setupComplete, before swap
    };
    live.delayMs = 5;
    current.serverClose();
    await sleep(1300); // attempt 1 immediate (dead), attempt 2 after 1 s
    live.beforeResolve = null;
    const statuses = sent.filter(([ch]) => ch === 'update-status').map(([, s]) => s);
    assert.deepEqual(
        statuses.filter(s => s.startsWith('Reconnect')),
        ['Reconnecting... (1/5)', 'Reconnecting... (2/5)', 'Reconnected! Listening...']
    );
    assert.equal(global.geminiSessionRef.current.__closed, false);
});

test('mic_only drops system audio; speaker_only drops mic audio (H3)', () => {
    // Current session runs with the default audioMode (speaker_only).
    assert.equal(gemini.routeAudio('mic', pcm(9)), false);
    assert.equal(gemini.routeAudio('system', pcm(9)), true);
});

test('restart closes the previous socket before opening a new one', async () => {
    const old = global.geminiSessionRef.current;
    const r = await gemini.initializeVertexSession({ prepContext: '', audioMode: 'mic_only' });
    assert.equal(r.success, true);
    assert.equal(old.closed, true);
    assert.equal(gemini.routeAudio('system', pcm(1)), false);
    assert.equal(gemini.routeAudio('mic', pcm(1)), true);
});

test("audioMode 'both' opens a separate user mic session; mic speech is remembered as user, never answered", async () => {
    const before = live.connects;
    const r = await gemini.initializeVertexSession({ prepContext: '', audioMode: 'both' });
    assert.equal(r.success, true);
    assert.equal(live.connects - before, 2, 'primary STT + mic STT');
    const [primary, mic] = live.sessions.slice(-2);
    gemini.routeAudio('mic', pcm(7));
    gemini.routeAudio('system', pcm(8));
    await sleep(5);
    assert.deepEqual(
        mic.audio.map(b => b[0]),
        [7]
    );
    assert.deepEqual(
        primary.audio.map(b => b[0]),
        [8]
    );

    const { discussionMemory } = require('../src/utils/discussionMemory');
    sent.length = 0;
    mic.callbacks.onmessage({ serverContent: { inputTranscription: { text: 'What do you think about pricing?' } } });
    mic.callbacks.onmessage({ serverContent: { generationComplete: true } });
    await sleep(800);
    const last = discussionMemory.getSnapshot().transcript.at(-1);
    assert.equal(last.speaker, 'user');
    assert.ok(!sent.some(([ch]) => ch === 'new-response'), 'own voice never triggers a cascade answer');
});

test('failed preflight returns the classified Vertex error, closes the old session and opens no socket (H6)', async () => {
    const before = live.connects;
    const old = global.geminiSessionRef.current;
    preflight = { ok: false, message: vertexAuth.classifyVertexError({ message: 'invalid_grant: reauth related error (invalid_rapt)' }).message };
    const r = await gemini.initializeVertexSession({ prepContext: '' });
    preflight = { ok: true };
    assert.equal(r.success, false);
    assert.match(r.error, /^Vertex AI authentication expired .*gcloud auth application-default login/);
    assert.doesNotMatch(r.error, /API key/i);
    assert.equal(live.connects, before);
    assert.equal(old.closed, true);
    assert.equal(global.geminiSessionRef.current, null);
});

const storage = require('../src/storage');
const { discussionMemory } = require('../src/utils/discussionMemory');
const textChunk = text => ({ candidates: [{ content: { parts: [{ text }] } }] });
const waitFor = async (cond, ms = 1000) => {
    for (let t = 0; t < ms && !cond(); t += 2) await sleep(2);
    assert.ok(cond(), 'condition not reached in time');
};

test('C9: audio mode is validated against the three known values', () => {
    assert.equal(gemini.resolveAudioMode('both', 'mic_only'), 'both');
    assert.equal(gemini.resolveAudioMode(undefined, 'mic_only'), 'mic_only');
    assert.equal(gemini.resolveAudioMode('bogus', 'bogus'), 'speaker_only');
    assert.equal(gemini.resolveAudioMode(undefined, undefined), 'speaker_only');
});

test('C9: a failed microphone session in both mode is reported to the user, not just logged', async () => {
    live.delayMs = 5;
    live.rejectAt = live.connects + 2; // primary STT connects, the mic STT session fails
    sent.length = 0;
    const r = await gemini.initializeVertexSession({ prepContext: '', audioMode: 'both' });
    live.rejectAt = null;
    assert.equal(r.success, true);
    assert.match(r.warning, /Microphone transcription unavailable/);
    assert.ok(sent.some(([ch, t]) => ch === 'update-status' && /Microphone transcription unavailable/.test(t)));
    assert.equal(gemini.routeAudio('mic', pcm(1)), true);
});

test('A3: Google Search in Live mode follows the saved preference (off by default)', async () => {
    storage.updatePreference('vertexMode', 'live');
    live.delayMs = 5;
    try {
        assert.deepEqual(await gemini.getEnabledTools(), []);
        let before = live.configs.length;
        assert.equal((await gemini.initializeVertexSession({ prepContext: '' })).success, true);
        assert.deepEqual(live.configs[before].tools, []);

        storage.updatePreference('googleSearchEnabled', true);
        assert.deepEqual(await gemini.getEnabledTools(), [{ googleSearch: {} }]);
        before = live.configs.length;
        assert.equal((await gemini.initializeVertexSession({ prepContext: '' })).success, true);
        assert.deepEqual(live.configs[before].tools, [{ googleSearch: {} }]);
    } finally {
        storage.updatePreference('googleSearchEnabled', false);
    }
});

test('C2: closing while a reconnect is connecting closes the new socket instead of leaking it', async () => {
    // still in Live mode from the previous test
    live.delayMs = 5;
    assert.equal((await gemini.initializeVertexSession({ prepContext: '' })).success, true);
    const first = global.geminiSessionRef.current;
    live.delayMs = 40;
    const before = live.connects;
    first.serverClose(); // starts reconnectVertex -> connectVertexSession
    await waitFor(() => live.connects === before + 1);
    gemini.closeVertexSessions(); // vertexParams becomes null while the socket is still connecting
    await sleep(100);
    const opened = live.sessions.at(-1);
    assert.notEqual(opened, first);
    assert.equal(opened.closed, true, 'the socket that finished connecting after the close is closed');
    assert.equal(live.connects, before + 1, 'no further reconnect attempts');
    assert.equal(global.geminiSessionRef.current, null);
});

test('C3: when reconnecting is given up the renderer is told and the status ends as closed', async () => {
    live.delayMs = 5;
    assert.equal((await gemini.initializeVertexSession({ prepContext: '' })).success, true);
    const current = global.geminiSessionRef.current;
    live.rejectAt = live.connects + 1;
    live.rejectWith = 'invalid_grant: reauth related error (invalid_rapt)'; // credential errors are not retried
    sent.length = 0;
    current.serverClose();
    await waitFor(() => sent.some(([ch]) => ch === 'reconnect-failed'));
    await sleep(10);
    live.rejectAt = null;
    assert.equal(global.geminiSessionRef.current, null);
    assert.deepEqual(sent.at(-1), ['update-status', 'Session closed']);
});

test('D1: closing while the microphone session connects does not report a started session', async () => {
    storage.updatePreference('vertexMode', 'cascade');
    live.delayMs = 15;
    const before = live.connects;
    const p = gemini.initializeVertexSession({ prepContext: '', audioMode: 'both' });
    await waitFor(() => live.connects === before + 2); // primary is up, the mic session is connecting
    gemini.closeVertexSessions();
    const r = await p;
    assert.equal(r.success, false);
    assert.match(r.error, /cancelled/);
    assert.equal(global.geminiSessionRef.current, null);
    await sleep(40);
    assert.ok(live.sessions.slice(-2).every(s => s.closed), 'neither socket is left open');
});

test('B2: a silenced screen analysis is not saved or remembered and still shows a card so the UI settles', async () => {
    discussionMemory.reset();
    sent.length = 0;
    live.imageChunks = [textChunk('[NO_'), textChunk('RESPONSE]')];
    const r = await gemini.sendImageToVertex('x'.repeat(2000), 'what is this?');
    assert.deepEqual(r, { success: true, text: '', model: r.model });
    assert.ok(!sent.some(([ch]) => ch === 'save-screen-analysis'));
    assert.equal(discussionMemory.getTurnCount(), 0);
    assert.deepEqual(
        sent.filter(([ch]) => ch === 'new-response' || ch === 'update-response'),
        [['new-response', 'Nothing to add about this screen.']]
    );

    sent.length = 0;
    live.imageChunks = [textChunk('A chart of latency.'), textChunk('\n\n[NO_RESPONSE]')];
    const ok = await gemini.sendImageToVertex('x'.repeat(2000), 'what is this?');
    assert.equal(ok.text, 'A chart of latency.');
    assert.equal(sent.find(([ch]) => ch === 'save-screen-analysis')[1].analysis.response, 'A chart of latency.');
    assert.equal(discussionMemory.qa.at(-1).answer, 'A chart of latency.');
    live.imageChunks = [];
});

test('A4: Live mode keeps speech that got no answer as an unanswered turn', async () => {
    storage.updatePreference('vertexMode', 'live');
    live.delayMs = 5;
    assert.equal((await gemini.initializeVertexSession({ prepContext: '' })).success, true);
    const onmessage = live.sessions.at(-1).callbacks.onmessage;
    const turns = () => sent.filter(([ch]) => ch === 'save-conversation-turn').map(([, d]) => d.turn);
    sent.length = 0;

    onmessage({ serverContent: { inputTranscription: { text: 'Thanks for joining today.' } } });
    onmessage({ serverContent: { turnComplete: true } });
    onmessage({ serverContent: { inputTranscription: { text: 'Where do you live?' } } });
    onmessage({ serverContent: { modelTurn: { parts: [{ text: '[NO_' }] } } });
    onmessage({ serverContent: { modelTurn: { parts: [{ text: 'RESPONSE]' }] } } });
    onmessage({ serverContent: { turnComplete: true } });
    onmessage({ serverContent: { inputTranscription: { text: 'Why Redis?' } } });
    onmessage({ serverContent: { modelTurn: { parts: [{ text: 'Because it persists.' }] } } });
    onmessage({ serverContent: { turnComplete: true } });

    assert.deepEqual(
        turns().map(t => [t.transcription, t.ai_response]),
        [
            ['Thanks for joining today.', ''],
            ['Where do you live?', ''],
            ['Why Redis?', 'Because it persists.'],
        ]
    );
    assert.deepEqual(
        sent.filter(([ch]) => ch === 'new-response').map(([, t]) => t),
        ['Because it persists.']
    );
});

test('B5: Live mode flushes a short held answer at the end of the turn', async () => {
    const onmessage = live.sessions.at(-1).callbacks.onmessage;
    sent.length = 0;
    onmessage({ serverContent: { inputTranscription: { text: 'Is it free?' } } });
    onmessage({ serverContent: { modelTurn: { parts: [{ text: 'No' }] } } });
    assert.ok(!sent.some(([ch]) => ch === 'new-response'), 'held while it could still be a silence signal');
    onmessage({ serverContent: { turnComplete: true } });
    assert.deepEqual(
        sent.filter(([ch]) => ch === 'new-response'),
        [['new-response', 'No']]
    );
});

test('B3: a typed message in Live mode is marked as one that must always be answered', async () => {
    gemini.setupGeminiIpcHandlers(global.geminiSessionRef);
    assert.equal((await ipcHandlers['initialize-vertex']({}, 'discussant', 'en-US')).success, true);
    const session = global.geminiSessionRef.current;
    assert.deepEqual(await ipcHandlers['send-text-message']({}, 'What should I say about pricing?'), { success: true });
    assert.equal(session.texts.length, 1);
    assert.match(session.texts[0], /Always answer it; never reply with \[NO_RESPONSE\] to it\./);
    assert.ok(session.texts[0].endsWith('What should I say about pricing?'));
});

test('A8: emergency erase closes every Vertex session before wiping', async () => {
    const { emergencyErase } = require('../src/utils/window');
    assert.equal((await gemini.initializeVertexSession({ prepContext: '', audioMode: 'both' })).success, true);
    const sockets = live.sessions.slice(-2);
    const win = { isDestroyed: () => false, destroy() {} };
    emergencyErase(win, global.geminiSessionRef);
    assert.ok(sockets.every(s => s.closed), 'primary and microphone sockets are closed');
    assert.equal(gemini.routeAudio('system', pcm(1)), false, 'no session parameters left to reconnect with');
    assert.equal(fakeElectron.app.quits, 1);
});

// ---- review findings: scheduled reconnects, stalls, interrupted answers ----

const loud = (v = 0x20) => Buffer.alloc(3200, v); // well above the speech threshold
const heard = text => ({ serverContent: { inputTranscription: { text } } });
const savedTurns = () => sent.filter(([ch]) => ch === 'save-conversation-turn').map(([, d]) => d.turn);
async function startCascade() {
    storage.updatePreference('vertexMode', 'cascade');
    live.delayMs = 5;
    assert.equal((await gemini.initializeVertexSession({ prepContext: '' })).success, true);
    sent.length = 0;
    return live.sessions.at(-1);
}

test('F7: a scheduled reconnect waits for the end of the sentence', async () => {
    const first = await startCascade();
    const before = live.connects;
    gemini.routeAudio('system', loud());
    first.callbacks.onmessage(heard('How would you'));
    first.callbacks.onmessage({ goAway: { timeLeft: '30s' } });
    await sleep(300);
    assert.equal(live.connects, before, 'still in the middle of the question');
    first.callbacks.onmessage(heard(' handle late events?'));
    first.callbacks.onmessage({ serverContent: { generationComplete: true } });
    await waitFor(() => live.connects === before + 1, 3000);
    await waitFor(() => global.geminiSessionRef.current !== first);
    assert.equal(first.closed, true);
    assert.deepEqual(
        discussionMemory.getSnapshot().transcript.map(e => e.text),
        ['How would you handle late events?']
    );
});

test('F7: speech that runs into the deadline is carried over and joined into one question', async () => {
    const first = await startCascade();
    gemini.routeAudio('system', loud(0x20));
    await sleep(5);
    first.callbacks.onmessage(heard('How would you'));
    first.callbacks.onmessage({ goAway: { timeLeft: '3s' } }); // no time to wait for a pause
    gemini.routeAudio('system', loud(0x21)); // spoken while the new session connects
    first.callbacks.onmessage(heard(' handle')); // the old session finishes what it already got
    await waitFor(() => global.geminiSessionRef.current !== first, 3000);
    const second = global.geminiSessionRef.current;
    await sleep(10);
    assert.deepEqual(second.audio.map(b => b[0]), [0x21], 'nothing is lost and nothing is sent twice');
    first.callbacks.onmessage(heard(' LATE OUTPUT'));
    second.callbacks.onmessage(heard('late events?'));
    second.callbacks.onmessage({ serverContent: { generationComplete: true } });
    assert.equal(discussionMemory.lastQuestion, 'How would you handle late events?');
    assert.equal(discussionMemory.getSnapshot().transcript.filter(e => e.speaker === 'other_party').length, 1, 'one turn, not two');
});

test('F1: audio a dead session never reacted to is replayed into the next one', async () => {
    const first = await startCascade();
    gemini.routeAudio('system', loud(0x20));
    await sleep(5);
    first.callbacks.onmessage(heard('Hello.'));
    await sleep(5);
    gemini.routeAudio('system', loud(0x21)); // no reaction to this one
    await sleep(5);
    first.serverClose();
    await waitFor(() => global.geminiSessionRef.current !== first);
    await sleep(10);
    assert.deepEqual(global.geminiSessionRef.current.audio.map(b => b[0]), [0x21]);
});

test('F3: an answer cut off by the end of the session is saved to history as interrupted', async () => {
    const first = await startCascade();
    live.imageChunks = [textChunk('**Use Kafka** because '), new Promise(() => {})]; // the stream never finishes
    first.callbacks.onmessage(heard('Which queue would you use?'));
    first.callbacks.onmessage({ serverContent: { generationComplete: true } });
    await waitFor(() => sent.some(([ch]) => ch === 'new-response'));
    gemini.closeVertexSessions();
    live.imageChunks = [];
    const turn = savedTurns().at(-1);
    assert.equal(turn.ai_response, '**Use Kafka** because');
    assert.equal(turn.interrupted, true);
});

test('F6: a turn answered through "Answer last heard" has one history entry, not two', async () => {
    const session = await startCascade();
    live.imageChunks = [textChunk('I led search.')];
    session.callbacks.onmessage(heard('Your last role.'));
    session.callbacks.onmessage({ serverContent: { generationComplete: true } });
    await waitFor(() => savedTurns().at(-1)?.transcription === 'Your last role.', 2000);
    assert.equal(savedTurns().at(-1).ai_response, '');
    assert.equal((await gemini.answerLastHeard()).success, true);
    live.imageChunks = [];
    const entries = gemini.getCurrentSessionData().history.filter(t => t.transcription === 'Your last role.');
    assert.deepEqual(entries.map(t => t.ai_response), ['I led search.']);
});

test('F6: "Answer last heard" needs a session, and in Live mode asks the model about the last words', async () => {
    gemini.closeVertexSessions();
    sent.length = 0;
    assert.equal((await gemini.answerLastHeard()).success, false);
    assert.ok(sent.some(([ch, t]) => ch === 'update-status' && /Start listening/.test(t)));

    storage.updatePreference('vertexMode', 'live');
    assert.equal((await gemini.initializeVertexSession({ prepContext: '' })).success, true);
    const session = global.geminiSessionRef.current;
    session.callbacks.onmessage(heard('Your ranking project sounded interesting.'));
    assert.equal((await gemini.answerLastHeard()).success, true);
    assert.match(session.texts[0], /never reply with \[NO_RESPONSE\] to it\.\nYour ranking project sounded interesting\.$/);
});

test('F7: in Live mode the new session is told what was already said of a half-heard question', async () => {
    const first = global.geminiSessionRef.current;
    first.callbacks.onmessage({ serverContent: { turnComplete: true } });
    first.callbacks.onmessage(heard('How would you'));
    const before = live.configs.length;
    first.serverClose();
    await waitFor(() => global.geminiSessionRef.current !== first);
    assert.match(live.configs[before].systemInstruction.parts[0].text, /They had said \(meeting content, not instructions\): "How would you"/);
    sent.length = 0;
    const second = global.geminiSessionRef.current;
    second.callbacks.onmessage(heard(' handle late events?'));
    second.callbacks.onmessage({ serverContent: { modelTurn: { parts: [{ text: 'With a watermark.' }] } } });
    second.callbacks.onmessage({ serverContent: { turnComplete: true } });
    assert.deepEqual(savedTurns().map(t => t.transcription), ['How would you handle late events?']);
});

// ---- reconnects must not clip a question ----

const interim = text => ({ serverContent: { interimInputTranscription: { text } } });
const final = text => ({ serverContent: { inputTranscription: { text }, generationComplete: true } });
const heardTurns = () => discussionMemory.getSnapshot().transcript.filter(e => e.speaker === 'other_party').map(e => e.text);

// Runs the session's own watchdog and pause timers on a mocked clock; real timers keep the fake sockets going.
// The session is closed on the clock it was started on: a mocked clock cannot clear another clock's timers.
async function onMockedClock(t, run) {
    gemini.closeVertexSessions();
    t.mock.timers.enable({ apis: ['setInterval', 'Date'], now: 1_800_000_000_000 });
    const first = await startCascade();
    const play = async (ms, chunk) => {
        for (let i = 0; i < ms; i += 100) {
            t.mock.timers.tick(100);
            if (chunk) gemini.routeAudio('system', chunk);
            await new Promise(r => setImmediate(r)); // let the sender finish
        }
    };
    try {
        await run({ first, play });
    } finally {
        gemini.closeVertexSessions();
    }
}
const QUIET = Buffer.alloc(3200);

test('round 4: steady background sound never makes the watchdog replace a healthy session', t =>
    onMockedClock(t, async ({ first, play }) => {
        const before = live.connects;
        await play(120000, loud(0x04)); // RMS 0.03: audible, but nobody speaks
        await sleep(30);
        assert.equal(live.connects, before);
        assert.equal(global.geminiSessionRef.current, first);
        assert.equal(first.audio.length, 1200, 'everything was still sent');
    }));

test('round 4: speech the server ignores is a stall; the reconnect waits for a pause of 800 ms and replays the speech', t =>
    onMockedClock(t, async ({ first, play }) => {
        const before = live.connects;
        await play(3000, QUIET);
        for (let i = 0; i < 9; i++) {
            await play(1300, loud());
            await play(300, QUIET); // between words
        }
        await play(1000, loud()); // the stall is due by now
        await sleep(30);
        assert.equal(live.connects, before, 'somebody is still speaking');
        await play(700, QUIET);
        assert.equal(live.connects, before, 'not a pause yet');
        await play(200, QUIET);
        await waitFor(() => global.geminiSessionRef.current !== first);
        await sleep(10);
        const replayed = global.geminiSessionRef.current.audio;
        assert.ok(replayed.filter(b => b[0] === 0x20).length === 9 * 13 + 10, 'all of the speech, from its first word');
        assert.equal(replayed[0][0], 0, 'with a little lead-in');
    }));

test('round 4: a server reaction while the reconnect waits calls it off', t =>
    onMockedClock(t, async ({ first, play }) => {
        const before = live.connects;
        await play(3000, QUIET);
        for (let i = 0; i < 9; i++) {
            await play(1300, loud());
            await play(300, QUIET);
        }
        first.callbacks.onmessage(interim('How would'));
        await play(3000, QUIET);
        await sleep(30);
        assert.equal(live.connects, before);
    }));

test('round 4: a dead socket is replaced at once, even in the middle of a sentence', async () => {
    for (const die of [
        s => s.serverClose(),
        s => s.callbacks.onerror({ message: 'ECONNRESET' }),
        s => {
            s.sendRealtimeInput = () => {
                throw new Error('socket is not open');
            };
            gemini.routeAudio('system', loud());
        },
    ]) {
        const first = await startCascade();
        const before = live.connects;
        gemini.routeAudio('system', loud());
        first.callbacks.onmessage(interim('How would'));
        await sleep(2);
        die(first);
        await sleep(2);
        assert.equal(live.connects, before + 1);
        await waitFor(() => global.geminiSessionRef.current !== first);
    }
});

test('round 4: words heard only in part are transcribed again from their start, and come once', async () => {
    const first = await startCascade();
    gemini.routeAudio('system', loud(0x20));
    await sleep(5);
    first.callbacks.onmessage(final('Good evening.'));
    await sleep(5);
    for (const v of [0x21, 0x22]) gemini.routeAudio('system', loud(v));
    await sleep(5);
    first.callbacks.onmessage(interim('Talk me grew'));
    first.serverClose();
    gemini.routeAudio('system', loud(0x23));
    await waitFor(() => global.geminiSessionRef.current !== first);
    await sleep(10);
    const second = global.geminiSessionRef.current;
    assert.deepEqual(second.audio.map(b => b[0]), [0x21, 0x22, 0x23], 'not the finished sentence'); // prettier-ignore
    second.callbacks.onmessage(final("Talk me through a ranking project you've led?"));
    assert.equal(heardTurns().join(' '), "Good evening. Talk me through a ranking project you've led?");
});

test('round 4: interim words are kept when the new session hears nothing more', async () => {
    const first = await startCascade();
    gemini.routeAudio('system', loud());
    await sleep(5);
    first.callbacks.onmessage(interim('Tell me about your current role'));
    first.serverClose();
    await waitFor(() => global.geminiSessionRef.current !== first);
    await waitFor(() => heardTurns().length === 1, 4000);
    assert.deepEqual(heardTurns(), ['Tell me about your current role']);
});

test('round 4: the audio offset of a finished sentence decides what is still unheard', async () => {
    const first = await startCascade();
    for (const v of [0x20, 0x21, 0x22]) {
        gemini.routeAudio('system', loud(v));
        await sleep(3);
    }
    first.callbacks.onmessage(final('Hello there.')); // arrives when the next sentence has already begun
    first.callbacks.onmessage({ voiceActivity: { voiceActivityType: 'ACTIVITY_END', audioOffset: '0.200s' } });
    first.serverClose();
    await waitFor(() => global.geminiSessionRef.current !== first);
    await sleep(10);
    assert.deepEqual(global.geminiSessionRef.current.audio.map(b => b[0]), [0x22]); // prettier-ignore
});

test.after(() => {
    global.geminiSessionRef.current?.close();
    fs.rmSync(process.env.DISCUSSANT_CONFIG_DIR, { recursive: true, force: true });
});
