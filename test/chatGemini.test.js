// A meeting chat message must reach the cascade answerer in gemini.js, and its history entry keeps source and sender.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const Module = require('module');

process.env.DISCUSSANT_CONFIG_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'whitsun-chat-gemini-'));

const ipcHandlers = {};
const sent = [];
const fakeElectron = {
    BrowserWindow: { getAllWindows: () => [{ webContents: { send: (ch, data) => sent.push([ch, data]) } }] },
    ipcMain: { handle: (channel, fn) => (ipcHandlers[channel] = fn) },
    app: { isPackaged: false, quit() {} },
};
let chatCallbacks = null;
let watching = false;
const realPlatform = process.platform;
Object.defineProperty(process, 'platform', { value: 'darwin' });
const fakeWatcher = {
    createChatWatcher: opts => {
        chatCallbacks = opts;
        return { start: () => (watching = true), stop: () => (watching = false) };
    },
};
const origLoad = Module._load;
Module._load = function (request, ...rest) {
    if (request === 'electron') return fakeElectron;
    if (request === './chatWatcher') return fakeWatcher;
    return origLoad.call(this, request, ...rest);
};

const vertexAuth = require('../src/utils/vertexAuth');
vertexAuth.checkVertexAuthStatus = async () => ({ ok: true });
const requests = [];
vertexAuth.createVertexGenAIClient = () => ({
    live: {
        connect: async ({ callbacks }) => {
            const s = { callbacks, sendRealtimeInput() {}, close() {} };
            setTimeout(() => callbacks.onopen?.(), 1);
            return s;
        },
    },
    models: {
        generateContentStream: async req => {
            requests.push(req);
            return (async function* () {
                yield { candidates: [{ content: { parts: [{ text: '**Friday** is realistic.' }] } }] };
            })();
        },
    },
});

const storage = require('../src/storage');
const gemini = require('../src/utils/gemini');
global.geminiSessionRef = { current: null };
const sleep = ms => new Promise(r => setTimeout(r, ms));

test('a meeting chat question is answered by the cascade and saved with its sender', async () => {
    assert.ok(chatCallbacks, 'gemini.js creates the chat watcher');
    storage.updatePreference('vertexMode', 'cascade');
    assert.equal((await gemini.initializeVertexSession({ prepContext: '' })).success, true);
    sent.length = 0;
    chatCallbacks.onMessage({ sender: 'Bob', text: 'Can we ship on Friday?' });
    for (let i = 0; i < 100 && !sent.some(([ch]) => ch === 'save-conversation-turn'); i++) await sleep(20);
    assert.equal(requests.length, 1, 'the chat question starts one answer request');
    assert.match(JSON.stringify(requests[0]), /Bob typed in the meeting chat/);
    const turn = sent.filter(([ch]) => ch === 'save-conversation-turn').map(([, d]) => d.turn).at(-1);
    assert.ok(turn, 'the chat answer is saved to history');
    assert.equal(turn.transcription, 'Can we ship on Friday?');
    assert.equal(turn.source, 'chat');
    assert.equal(turn.sender, 'Bob');
    gemini.closeVertexSessions();
});

test('the chat watcher runs exactly as long as the session, however the session ends', async () => {
    const start = () => gemini.initializeVertexSession({ prepContext: '', audioMode: 'mic_only' });
    assert.equal((await start()).success, true);
    assert.equal(watching, true, 'also without system audio');
    gemini.setAnswerChatQuestionsEnabled(false);
    assert.equal(watching, false);
    gemini.setAnswerChatQuestionsEnabled(true);
    assert.equal(watching, true);
    gemini.closeVertexSessions(); // what a failed reconnect, the last window closing and quitting use
    assert.equal(watching, false);
    gemini.setAnswerChatQuestionsEnabled(true);
    assert.equal(watching, false, 'the setting alone starts nothing');

    storage.updatePreference('vertexMode', 'live');
    assert.equal((await start()).success, true);
    assert.equal(watching, false, 'native live mode has nobody to answer chat');
    gemini.closeVertexSessions();
    storage.updatePreference('vertexMode', 'cascade');
});

test.after(() => {
    Object.defineProperty(process, 'platform', { value: realPlatform });
    fs.rmSync(process.env.DISCUSSANT_CONFIG_DIR, { recursive: true, force: true });
});
