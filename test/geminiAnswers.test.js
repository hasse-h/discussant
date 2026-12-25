// The speed, naming and diagram features wired into the real session code, with Electron and Vertex stubbed out.
require('./setup');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Module = require('module');

const sent = [];
const ipcHandlers = {};
const origLoad = Module._load;
const fakeElectron = {
    BrowserWindow: { getAllWindows: () => [{ webContents: { send: (ch, data) => sent.push([ch, data]) } }] },
    ipcMain: { handle: (channel, fn) => (ipcHandlers[channel] = fn) },
    app: { isPackaged: false, quit() {} },
};
Module._load = function (request, ...rest) {
    return request === 'electron' ? fakeElectron : origLoad.call(this, request, ...rest);
};

const vertex = { configs: [], sessions: [], requests: [], repairs: [], pings: 0, clients: 0, refuseVocabulary: false, reply: '**It is a network.**' };
const vertexAuth = require('../src/utils/vertexAuth');
vertexAuth.checkVertexAuthStatus = async () => ({ ok: true });
const chunk = text => ({ candidates: [{ content: { parts: [{ text }] } }] });
vertexAuth.createVertexGenAIClient = () => (
    vertex.clients++,
    {
        live: {
            connect: async ({ callbacks, config }) => {
                vertex.configs.push(config);
                if (vertex.refuseVocabulary && config.inputAudioTranscription.customVocabulary)
                    throw new Error('Live connection closed before setup completed (code 1007): Unknown name');
                const s = { callbacks, sendRealtimeInput() {}, close() {} };
                vertex.sessions.push(s);
                return s;
            },
        },
        models: {
            get: async () => void vertex.pings++,
            generateContent: async r => (vertex.repairs.push(r), chunk('```mermaid\ngraph TD\nA["x (y)"]-->B\n```')),
            generateContentStream: async r => {
                vertex.requests.push(r);
                return (async function* () {
                    yield chunk(vertex.reply);
                })();
            },
        },
    }
);

const storage = require('../src/storage');
storage.updatePreference('answerChatQuestions', false);
const { setNotes } = require('../src/utils/prepMaterials');
const gemini = require('../src/utils/gemini');
global.geminiSessionRef = { current: null };
gemini.setupGeminiIpcHandlers(global.geminiSessionRef);

const sleep = ms => new Promise(r => setTimeout(r, ms));
const waitFor = async cond => {
    for (let i = 0; i < 400 && !cond(); i++) await sleep(5);
    assert.ok(cond(), 'condition not reached in time');
};
const turns = () => sent.filter(([ch]) => ch === 'save-conversation-turn').map(([, d]) => d.turn);
const say = message => vertex.sessions.at(-1).callbacks.onmessage(message);
const interim = text => say({ serverContent: { interimInputTranscription: { text } } });
const final = text => {
    say({ serverContent: { inputTranscription: { text } } });
    say({ serverContent: { generationComplete: true } });
};
const start = async () => {
    assert.equal((await gemini.initializeVertexSession({})).success, true);
    sent.length = 0;
    vertex.requests.length = 0;
};
const fixture = 'flowchart LR\nA[x (y)]-->B';
const fixedSource = 'graph TD\nA["x (y)"]-->B';

test('session start: names from the prep materials reach the recogniser, the answer client is warmed', async () => {
    await setNotes('Interview with Samantha Okafor about Vespa. We use Vespa.');
    await start();
    const { customVocabulary } = vertex.configs.at(-1).inputAudioTranscription;
    for (const t of ['Hasse', 'Samantha Okafor', 'Vespa']) assert.ok(customVocabulary.includes(t), t);
    assert.ok(!('systemInstruction' in vertex.configs.at(-1)));
    await waitFor(() => vertex.pings === 1);
});

test('interim words are shown, start the answer in the pause, and the saved turn carries its latency', async () => {
    interim('Hi has, what is a transformer?');
    assert.deepEqual(sent.at(-1), ['transcript-update', { text: 'Hi Hasse, what is a transformer?', final: false }]);
    await waitFor(() => vertex.requests.length === 1); // no final transcript yet
    assert.ok(!sent.some(([ch]) => ch === 'new-response'));
    const clients = vertex.clients;
    final('Hi Has, what is a transformer?');
    await waitFor(() => turns().length === 1);
    assert.equal(vertex.requests.length, 1);
    assert.equal(vertex.clients, clients, 'the warmed client is used');
    const turn = turns()[0];
    assert.equal(turn.transcription, 'Hi Hasse, what is a transformer?');
    assert.equal(turn.latency.speculative, true);
    assert.equal(turn.latency.outcome, 'answered');
    assert.ok(Number.isFinite(turn.ttfwMs) && turn.ttfwMs === turn.latency.ttfwMs);
    assert.deepEqual(sent.filter(([ch]) => ch === 'update-status').map(([, s]) => s), ['Thinking…', 'Answering…', 'Listening...']); // prettier-ignore
});

test('every turn is written to the session log', async () => {
    sent.length = 0;
    vertex.reply = '[NO_RESPONSE]';
    final('Did you have a good Christmas with the family?');
    await waitFor(() => sent.some(([, s]) => s === 'Skipped'));
    const id = gemini.getCurrentSessionData().sessionId;
    gemini.closeVertexSessions();
    await require('../src/utils/transportLogger').closeTransportLog();
    const log = JSON.parse(fs.readFileSync(path.join(storage.getConfigDir(), 'logs', `${id}.json`), 'utf8'));
    assert.deepEqual(log.filter(e => e.type === 'answer.latency').map(e => e.data.outcome), ['answered', 'skipped']); // prettier-ignore
    sent.length = 0;
    await sleep(2200);
    assert.deepEqual(sent, [], 'no "Listening..." after the session has ended');
});

test('a server that refuses the name hints still gives a working session', async t => {
    t.mock.method(console, 'warn', () => {});
    vertex.refuseVocabulary = true;
    const before = vertex.configs.length;
    await start();
    assert.equal(vertex.configs.length, before + 2);
    assert.deepEqual(vertex.configs.at(-1).inputAudioTranscription, {});
});

test('diagram:repair asks the model once; bad input is refused', async () => {
    const r = await ipcHandlers['diagram:repair']({}, { source: fixture, error: 'Parse error' });
    assert.deepEqual(r, { success: true, source: fixedSource });
    assert.equal(vertex.repairs.length, 1);
    assert.equal((await ipcHandlers['diagram:repair']({}, { source: '' })).success, false);
    assert.equal(vertex.repairs.length, 1);
});

test('diagram:store-fix updates the running session, answers saved later, and old sessions without changing their dates', async () => {
    const answer = `**A.**\n\n\`\`\`mermaid\n${fixture}\n\`\`\``;
    const fixed = answer.replace(fixture, fixedSource);
    vertex.reply = answer;
    final('What does it look like?');
    await waitFor(() => turns().length === 1);
    assert.equal(turns()[0].ai_response, answer, 'the block is saved as written');
    const store = payload => ipcHandlers['diagram:store-fix']({}, payload);
    assert.equal((await store({ broken: fixture, fixed: fixedSource })).success, true);
    assert.equal(gemini.getCurrentSessionData().history.at(-1).ai_response, fixed);
    sent.length = 0;
    final('Can you show it again?');
    await waitFor(() => turns().length === 1);
    assert.equal(turns()[0].ai_response, fixed);

    storage.saveSession('1000', { conversationHistory: [{ timestamp: 1000, transcription: 'q', ai_response: answer }] });
    const before = storage.getSession('1000');
    assert.equal((await store({ sessionId: '1000', broken: fixture, fixed: fixedSource })).success, true);
    const after = storage.getSession('1000');
    assert.equal(after.conversationHistory[0].ai_response, fixed);
    assert.deepEqual([after.lastUpdated, after.durationMs], [before.lastUpdated, before.durationMs]);
    assert.ok(fs.readFileSync(storage.getSessionMarkdownPath('1000', 1000), 'utf8').includes(fixedSource));
    assert.equal((await store({ sessionId: '../x', broken: 'a', fixed: 'b' })).success, false);
    assert.equal((await store({ broken: 'a' })).success, false);
});

test.after(() => gemini.closeVertexSessions());
