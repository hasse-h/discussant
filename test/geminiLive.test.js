// Exercises the real Vertex session lifecycle in gemini.js with Electron and Vertex stubbed out.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const Module = require('module');

process.env.DISCUSSANT_CONFIG_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'discussant-gemini-'));

const sent = [];
const fakeElectron = {
    BrowserWindow: { getAllWindows: () => [{ webContents: { send: (ch, data) => sent.push([ch, data]) } }] },
    ipcMain: { handle() {} },
    app: { isPackaged: false },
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
        this.closed = false;
    }
    sendRealtimeInput(msg) {
        if (msg.audio) this.audio.push(Buffer.from(msg.audio.data, 'base64'));
    }
    close() {
        this.closed = true;
    }
    serverClose() {
        this.callbacks.onclose({ code: 1011, reason: 'server went away' });
    }
}

const live = { connects: 0, sessions: [], delayMs: 20, beforeResolve: null };
const vertexAuth = require('../src/utils/vertexAuth');
let preflight = { ok: true };
vertexAuth.checkVertexAuthStatus = async () => preflight;
vertexAuth.createVertexGenAIClient = () => ({
    live: {
        connect: async ({ callbacks }) => {
            live.connects++;
            await sleep(live.delayMs);
            const s = new FakeSession(callbacks);
            live.sessions.push(s);
            if (live.beforeResolve) live.beforeResolve(s);
            return s;
        },
    },
    models: { generateContentStream: async () => (async function* () {})() },
});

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

test.after(() => {
    global.geminiSessionRef.current?.close();
    fs.rmSync(process.env.DISCUSSANT_CONFIG_DIR, { recursive: true, force: true });
});
