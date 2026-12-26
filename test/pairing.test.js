// Question and answer stay together on screen: the real session code (Electron and Vertex stubbed) drives the real app and
// answer view, without a DOM.
require('./setup');
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const Module = require('module');
const { pathToFileURL } = require('node:url');

// ---- renderer: a minimal DOM for the Lit components ----
Object.assign(globalThis, {
    HTMLElement: class {},
    customElements: { define() {}, get() {} },
    document: { createElement: () => ({ style: {}, setAttribute() {}, content: {} }), createTreeWalker: () => ({}), adoptedStyleSheets: [] },
    window: globalThis,
    CSSStyleSheet: class {
        replaceSync() {}
    },
    NodeFilter: { SHOW_COMMENT: 128 },
});
for (const n of ['Document', 'ShadowRoot', 'Element', 'Node']) globalThis[n] ??= class {};

const text = t =>
    t?.strings
        ? t.strings.reduce((s, p, i) => s + p + (i < t.values.length ? text(t.values[i]) : ''), '')
        : Array.isArray(t)
          ? t.map(text).join('')
          : String(t ?? '');

const listeners = new Map();
const sent = [];
const deliver = (channel, ...args) => {
    sent.push([channel, ...args]);
    for (const fn of listeners.get(channel) || []) fn({}, ...args);
};
globalThis.electronAPI = {
    on(channel, fn) {
        if (!listeners.has(channel)) listeners.set(channel, new Set());
        listeners.get(channel).add(fn);
        return () => listeners.get(channel).delete(fn);
    },
    invoke: async () => null,
};
globalThis.cheatingDaddy = { stopCapture() {} };

// The app and its answer view, listening to what main sends. screen() is what the view shows.
async function openUi() {
    listeners.clear();
    const load = async rel => import(pathToFileURL(path.join(__dirname, '..', 'src', 'components', rel)).href);
    const { CheatingDaddyApp } = await load('app/CheatingDaddyApp.js');
    const { AssistantView } = await load('views/AssistantView.js');
    const create = Cls => Object.assign(Object.create(Cls.prototype), { requestUpdate() {} });
    const app = Object.assign(create(CheatingDaddyApp), {
        responses: [],
        responseMeta: [],
        currentResponseIndex: -1,
        statusText: '',
        connectionNotice: '',
    });
    const view = Object.assign(create(AssistantView), {
        _heard: '',
        _heardSkipped: false,
        _lastQuestion: '',
        _memoryTurns: 0,
        dispatchEvent: e => app.handleResponseIndexChanged(e),
    });
    const lit = Object.getPrototypeOf(AssistantView.prototype);
    const original = lit.connectedCallback;
    lit.connectedCallback = () => {}; // the listeners of the components are real, rendering into a DOM is not
    app.connectedCallback();
    view.connectedCallback();
    lit.connectedCallback = original;
    const screen = () => {
        for (const k of ['responses', 'responseMeta', 'currentResponseIndex', 'statusText', 'connectionNotice']) view[k] = app[k];
        const page = text(view.render());
        const pick = re => re.exec(page)?.[1].trim() ?? '';
        const [above, below = ''] = page.split('id="responseContainer"');
        const bar = text(view._renderStatusBar());
        return {
            header: /class="question-text"[^>]*>([\s\S]*?)<\/div>/.exec(above)?.[1].trim() ?? '',
            headerSkipped: above.includes('skipped-chip"'),
            answer: view.responses[view.currentResponseIndex] ?? '',
            heard: /class="heard-text"[^>]*>([\s\S]*?)<\/span>/.exec(below)?.[1].trim() ?? '',
            skipped: below.includes('skipped-chip"'),
            label: pick(/class="question-label"[^>]*>\s*([^<]*?)\s*</),
            status: /<span class=\S* title=[^>]*>([^<]*)<\/span>/.exec(bar)?.[1],
            connection: /class="connection">([^<]*)</.exec(bar)?.[1] ?? '',
        };
    };
    return { app, view, screen };
}

// ---- main process ----
const ipcHandlers = {};
const origLoad = Module._load;
const electron = {
    BrowserWindow: { getAllWindows: () => [{ webContents: { send: deliver } }] },
    ipcMain: { handle: (channel, fn) => (ipcHandlers[channel] = fn) },
    app: { isPackaged: false, quit() {} },
};
Module._load = function (request, ...rest) {
    return request === 'electron' ? electron : origLoad.call(this, request, ...rest);
};
const chunk = t => ({ candidates: [{ content: { parts: [{ text: t }] } }] });
const sessions = [];
let reply = () => '**An answer.**'; // (question prompt) -> text or a promise of it
const vertexAuth = require('../src/utils/vertexAuth');
vertexAuth.checkVertexAuthStatus = async () => ({ ok: true });
vertexAuth.createVertexGenAIClient = () => ({
    live: {
        connect: async ({ callbacks }) => {
            const s = { callbacks, texts: [], sendRealtimeInput: m => m.text && s.texts.push(m.text), close() {} };
            sessions.push(s);
            return s;
        },
    },
    models: {
        get: async () => {},
        generateContentStream: async request => {
            const answer = await reply(JSON.stringify(request.contents.at(-1)));
            return (async function* () {
                yield chunk(answer);
            })();
        },
    },
});
const storage = require('../src/storage');
storage.updatePreference('answerChatQuestions', false);
const gemini = require('../src/utils/gemini');
global.geminiSessionRef = { current: null };
gemini.setupGeminiIpcHandlers(global.geminiSessionRef);

const sleep = ms => new Promise(r => setTimeout(r, ms));
const waitFor = async cond => {
    for (let i = 0; i < 400 && !cond(); i++) await sleep(5);
    assert.ok(cond(), 'condition not reached in time');
};
const say = message => sessions.at(-1).callbacks.onmessage(message);
const interim = t => say({ serverContent: { interimInputTranscription: { text: t } } });
const final = t => {
    say({ serverContent: { inputTranscription: { text: t } } });
    say({ serverContent: { generationComplete: true } });
};
async function start(mode = 'cascade') {
    storage.updatePreference('vertexMode', mode);
    const ui = await openUi();
    assert.equal((await ipcHandlers['initialize-vertex']({}, 'discussant', 'en-US')).success, true);
    sent.length = 0;
    return ui;
}
async function reconnect() {
    const old = sessions.at(-1);
    old.callbacks.onclose({ code: 1011, reason: 'gone' });
    await waitFor(() => sessions.at(-1) !== old && sent.some(([ch, s]) => ch === 'update-status' && s === 'Reconnected! Listening...'));
}
test.after(() => gemini.closeVertexSessions());

const ROLE = 'Tell me about your current role?';
const CLOSING = "Thanks for your time, and we'll be in touch soon.";
const ANSWER = '**I am a Principal AI Consultant.**';

test('a skipped closing line stands below the answer with a chip; the answer keeps its own question', async () => {
    const ui = await start();
    reply = () => ANSWER;
    interim('Tell me about');
    assert.deepEqual(
        [ui.screen().header, ui.screen().label],
        ['Tell me about', 'They said'],
        'before the first answer the live words are the header'
    );
    final(ROLE);
    await waitFor(() => ui.app.responses.length === 1);
    let s = ui.screen();
    assert.deepEqual([s.label, s.header, s.answer, s.heard], ['They asked', ROLE, ANSWER, '']);

    interim('Thanks for your');
    s = ui.screen();
    assert.deepEqual([s.header, s.heard, s.skipped], [ROLE, 'Thanks for your', false], 'half-heard words do not become the header');
    final(CLOSING);
    await waitFor(() => ui.screen().skipped);
    s = ui.screen();
    assert.deepEqual([s.header, s.answer, s.heard, s.status], [ROLE, ANSWER, CLOSING, 'Skipped']);

    interim('One more');
    assert.deepEqual([ui.screen().heard, ui.screen().skipped], ['One more', false], 'the chip belongs to the skipped line only');
});

test('a line the model decides to skip has no chip until then; Prev and Next show each answer with its own question', async () => {
    const ui = await start();
    reply = prompt => (prompt.includes('Redis') ? '**Redis, for speed.**' : ANSWER);
    final(ROLE);
    await waitFor(() => ui.app.responses.length === 1);
    let decide;
    reply = () => new Promise(resolve => (decide = resolve));
    const remark = 'We have been using that approach for the last two years.';
    final(remark);
    await waitFor(() => decide);
    assert.deepEqual([ui.screen().header, ui.screen().heard, ui.screen().skipped], [ROLE, remark, false]);
    decide('[NO_RESPONSE]');
    await waitFor(() => ui.screen().skipped);
    assert.deepEqual([ui.screen().header, ui.screen().heard], [ROLE, remark]);

    reply = () => '**Redis, for speed.**';
    final('Why would you use Redis?');
    await waitFor(() => ui.app.responses.length === 2);
    let s = ui.screen();
    assert.deepEqual([s.header, s.answer, s.heard], ['Why would you use Redis?', '**Redis, for speed.**', '']);
    ui.view.navigateToPreviousResponse();
    s = ui.screen();
    assert.deepEqual([s.header, s.answer], [ROLE, ANSWER]);
    ui.view.navigateToNextResponse();
    assert.equal(ui.screen().header, 'Why would you use Redis?');

    await ipcHandlers['send-text-message']({}, 'What about pricing?');
    await waitFor(() => ui.app.responses.length === 3);
    assert.deepEqual([ui.screen().label, ui.screen().header], ['You asked', 'What about pricing?'], 'typed questions too');
});

test('a late decision does not mark a newer line, and a skipped line before any answer carries the chip itself', async () => {
    const { view, screen } = await openUi();
    deliver('transcript-update', { text: 'A remark.', final: true });
    deliver('transcript-update', { text: 'What about', final: false });
    deliver('transcript-update', { text: 'A remark.', final: true, skipped: true });
    assert.deepEqual([view._heard, view._heardSkipped], ['What about', false]);
    deliver('transcript-update', { text: CLOSING, final: true });
    deliver('transcript-update', { text: CLOSING, final: true, skipped: true });
    assert.deepEqual([screen().header, screen().headerSkipped, screen().heard], [CLOSING, true, '']);
});

test('reconnect during "Thinking…": the status stays, the notice has its own place, and the answer gets its question', async () => {
    const ui = await start();
    let answer;
    reply = () => new Promise(resolve => (answer = resolve));
    final(ROLE);
    await waitFor(() => answer);
    assert.equal(ui.screen().status, 'Thinking…');
    await reconnect();
    assert.deepEqual([ui.screen().status, ui.screen().connection], ['Thinking…', 'Reconnected']);
    interim('And also'); // the new session already hears the next turn
    answer(ANSWER);
    await waitFor(() => ui.app.responses.length === 1);
    const s = ui.screen();
    assert.deepEqual([s.header, s.answer, s.heard], [ROLE, ANSWER, 'And also']);
});

test('reconnect during "Skipped": it lasts its 2 s and the pairing is unchanged', async () => {
    const ui = await start();
    reply = () => ANSWER;
    final(ROLE);
    await waitFor(() => ui.screen().status === 'Listening...' && ui.app.responses.length === 1);
    final(CLOSING);
    await waitFor(() => ui.screen().status === 'Skipped');
    const skippedAt = Date.now();
    await reconnect();
    let s = ui.screen();
    assert.deepEqual([s.status, s.connection], ['Skipped', 'Reconnected']);
    assert.deepEqual([s.header, s.answer, s.heard, s.skipped], [ROLE, ANSWER, CLOSING, true]);
    await waitFor(() => ui.screen().status !== 'Skipped');
    assert.ok(Date.now() - skippedAt >= 1900);
    s = ui.screen();
    assert.deepEqual([s.status, s.header, s.heard], ['Listening...', ROLE, CLOSING]);
});

test('a question that is half heard at the reconnect ends up whole above its own answer', async () => {
    const ui = await start();
    reply = () => ANSWER;
    final(ROLE);
    await waitFor(() => ui.app.responses.length === 1);
    say({ serverContent: { inputTranscription: { text: 'How would you handle' } } });
    await reconnect();
    assert.deepEqual([ui.screen().header, ui.screen().heard], [ROLE, 'How would you handle']);
    reply = () => '**With watermarks.**';
    final('late events?');
    await waitFor(() => ui.app.responses.length === 2);
    assert.deepEqual([ui.screen().header, ui.screen().answer], ['How would you handle late events?', '**With watermarks.**']);
});

test('native Live: a late transcript completes the header; a typed question lost in a reconnect is asked again', async () => {
    const ui = await start('live');
    const speak = t => say({ serverContent: { modelTurn: { parts: [{ text: t }] } } });
    const hear = t => say({ serverContent: { inputTranscription: { text: t } } });
    hear('Why would you');
    speak('**Because it is fast enough.**');
    hear(' use Redis?');
    say({ serverContent: { turnComplete: true } });
    assert.deepEqual([ui.screen().header, ui.screen().answer], ['Why would you use Redis?', '**Because it is fast enough.**']);

    await ipcHandlers['send-text-message']({}, 'What about pricing?');
    await reconnect();
    assert.equal(sessions.at(-1).texts.filter(t => t.endsWith('What about pricing?')).length, 1);
    speak('**Fixed price per month.**');
    say({ serverContent: { turnComplete: true } });
    assert.deepEqual([ui.screen().label, ui.screen().header], ['You asked', 'What about pricing?']);
    hear('And who owns it?');
    speak('**The platform team does.**');
    say({ serverContent: { turnComplete: true } });
    assert.deepEqual([ui.screen().label, ui.screen().header, ui.app.responses.length], ['They asked', 'And who owns it?', 3]);
});
