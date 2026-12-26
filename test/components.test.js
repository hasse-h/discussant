// Loads the real Lit components in node with a minimal DOM stub and drives their methods directly (no rendering).
require('./setup');
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const bus = new EventTarget();
const timers = [];
Object.assign(globalThis, {
    HTMLElement: class HTMLElement {
        attachShadow() {
            return {};
        }
        addEventListener() {}
        removeEventListener() {}
    },
    customElements: { define() {}, get() {} },
    document: {
        createElement: () => ({ style: {}, setAttribute() {}, content: {} }),
        createTreeWalker: () => ({}),
        adoptedStyleSheets: [],
        head: { appendChild() {} },
        documentElement: {
            style: {
                props: {},
                setProperty(k, v) {
                    this.props[k] = v;
                },
            },
        },
    },
    window: globalThis,
    CSSStyleSheet: class {
        replaceSync() {}
    },
    MutationObserver: class {
        observe() {}
    },
    NodeFilter: { SHOW_COMMENT: 128 },
    addEventListener: bus.addEventListener.bind(bus),
    removeEventListener: bus.removeEventListener.bind(bus),
    dispatchEvent: bus.dispatchEvent.bind(bus),
});
for (const n of ['Document', 'DocumentFragment', 'Element', 'Node', 'Text', 'Comment', 'HTMLTemplateElement', 'HTMLSlotElement', 'ShadowRoot'])
    globalThis[n] ??= class {};

const load = async rel => import(pathToFileURL(path.join(__dirname, '..', 'src', 'components', rel)).href);
const instance = (Cls, fields = {}) => Object.assign(Object.create(Cls.prototype), { requestUpdate() {} }, fields);
const deferred = () => {
    const d = {};
    d.promise = new Promise((resolve, reject) => Object.assign(d, { resolve, reject }));
    return d;
};
const shortcuts = require('../src/utils/shortcuts');
globalThis.DiscussantShortcuts = shortcuts;

test('C3: reconnect-failed stops capture and the timer and returns to the start page with the reason', async () => {
    const { CheatingDaddyApp } = await load('app/CheatingDaddyApp.js');
    const calls = [];
    globalThis.cheatingDaddy = { stopCapture: () => calls.push('stopCapture') };
    const app = instance(CheatingDaddyApp, { currentView: 'assistant', sessionActive: true, _stopTimer: () => calls.push('stopTimer') });
    app.handleReconnectFailed({ message: 'Lost the Vertex AI Live connection' });
    assert.deepEqual(calls, ['stopCapture', 'stopTimer']);
    assert.equal(app.sessionActive, false);
    assert.equal(app.currentView, 'main');
    assert.equal(app._startError, 'Lost the Vertex AI Live connection');
});

test('B2/gate: discardLastResponse removes a card that turned out to be a silence signal', async () => {
    const { CheatingDaddyApp } = await load('app/CheatingDaddyApp.js');
    const app = instance(CheatingDaddyApp, { responses: ['kept', '(No resp'], currentResponseIndex: 1 });
    app.discardLastResponse();
    assert.deepEqual(app.responses, ['kept']);
    assert.equal(app.currentResponseIndex, 0);
    app.discardLastResponse();
    app.discardLastResponse();
    assert.deepEqual(app.responses, []);
    assert.equal(app.currentResponseIndex, -1);
    const reading = instance(CheatingDaddyApp, { responses: ['a', 'b', 'c'], currentResponseIndex: 0 });
    reading.discardLastResponse();
    assert.equal(reading.currentResponseIndex, 0, 'a user reading an older answer stays there');
});

function startApp(CheatingDaddyApp, { invoke, startCapture }) {
    const statuses = [];
    globalThis.electronAPI = { invoke };
    globalThis.cheatingDaddy = { startCapture };
    const app = instance(CheatingDaddyApp, {
        selectedProfile: 'discussant',
        selectedLanguage: 'en-US',
        selectedScreenshotInterval: '5',
        selectedImageQuality: 'medium',
        currentView: 'main',
        responses: [],
        setStatus: t => statuses.push(t),
        _startTimer() {},
    });
    return { app, statuses };
}

test('C1: a failed audio capture closes the session and keeps the start page with the error', async () => {
    const { CheatingDaddyApp } = await load('app/CheatingDaddyApp.js');
    const invoked = [];
    const { app } = startApp(CheatingDaddyApp, {
        invoke: async ch => (invoked.push(ch), { success: true }),
        startCapture: async () => ({ success: false, error: 'No system audio was shared' }),
    });
    await app._start();
    assert.deepEqual(invoked, ['initialize-vertex', 'close-session']);
    assert.equal(app.currentView, 'main');
    assert.equal(app._startError, 'No system audio was shared');
    assert.notEqual(app.sessionActive, true);
});

test('C1: a successful start waits for capture before entering the assistant view and surfaces warnings', async () => {
    const { CheatingDaddyApp } = await load('app/CheatingDaddyApp.js');
    const capture = deferred();
    const { app, statuses } = startApp(CheatingDaddyApp, { invoke: async () => ({ success: true }), startCapture: () => capture.promise });
    const run = app._start();
    await new Promise(r => setTimeout(r, 10));
    assert.equal(app.currentView, 'main', 'not live while the share picker is open');
    capture.resolve({ success: true, warning: 'Microphone unavailable; only the other party is being transcribed' });
    await run;
    assert.equal(app.currentView, 'assistant');
    assert.equal(app.sessionActive, true);
    assert.equal(statuses.at(-1), 'Microphone unavailable; only the other party is being transcribed');
});

test('C8: starting waits for notes that are still being saved', async () => {
    const { CheatingDaddyApp } = await load('app/CheatingDaddyApp.js');
    const { PrepMaterialsPanel } = await load('views/PrepMaterialsPanel.js');
    const save = deferred();
    const order = [];
    globalThis.electronAPI = {
        invoke: async ch => {
            if (ch === 'prep:set-notes') {
                order.push('save-started');
                await save.promise;
                order.push('save-done');
                return { success: true, data: { notes: 'typed', files: [], autoPrep: [], totalChars: 5 } };
            }
            order.push(ch);
            return { success: true };
        },
    };
    globalThis.cheatingDaddy = { startCapture: async () => ({ success: true }) };
    const panel = new PrepMaterialsPanel();
    panel.requestUpdate = () => {};
    window.addEventListener('discussant:flush-prep', panel._onFlushRequest); // what connectedCallback registers
    panel._onNotesInput({ target: { value: 'typed' } }); // 600 ms debounce pending, the textarea never blurred
    const app = instance(CheatingDaddyApp, { selectedProfile: 'discussant', setStatus() {}, _startTimer() {}, responses: [] });
    const run = app._start();
    await new Promise(r => setTimeout(r, 10));
    assert.deepEqual(order, ['save-started'], 'initialize-vertex has not been called yet');
    save.resolve();
    await run;
    assert.deepEqual(order.slice(0, 3), ['save-started', 'save-done', 'initialize-vertex']);
    window.removeEventListener('discussant:flush-prep', panel._onFlushRequest);
});

test('A6: a stale list refresh cannot overwrite notes typed meanwhile or still saving', async () => {
    const { PrepMaterialsPanel } = await load('views/PrepMaterialsPanel.js');
    const refresh = deferred();
    const save = deferred();
    globalThis.electronAPI = {
        invoke: async ch => {
            if (ch === 'prep:list-auto-prep') return refresh.promise;
            if (ch === 'prep:set-notes') return save.promise;
            return { success: true, data: {} };
        },
    };
    const panel = new PrepMaterialsPanel();
    panel.requestUpdate = () => {};
    const listing = panel._call('prep:list-auto-prep');
    panel._onNotesInput({ target: { value: 'typed after the refresh started' } });
    refresh.resolve({ success: true, data: { notes: 'older copy', files: [], autoPrep: [], totalChars: 0 } });
    await listing;
    assert.equal(panel._notes, 'typed after the refresh started');

    // the notes timer fired and the save is still in flight when another stale state arrives
    const saving = panel._flushNotes();
    panel._applyState({ notes: 'older copy', files: [], autoPrep: [] });
    assert.equal(panel._notes, 'typed after the refresh started');
    save.resolve({ success: true, data: { notes: 'typed after the refresh started', files: [], autoPrep: [], totalChars: 1 } });
    await saving;
    panel._applyState({ notes: 'server copy', files: [], autoPrep: [] });
    assert.equal(panel._notes, 'server copy', 'once nothing is pending the saved copy is applied again');
});

test('C7: Analyze Screen always settles, also when no response card is ever added', async () => {
    const { AssistantView } = await load('views/AssistantView.js');
    const view = instance(AssistantView, { isAnalyzing: false, responses: [] });
    const gate = deferred();
    window.captureManualScreenshot = () => gate.promise;
    const run = view.handleScreenAnswer();
    assert.equal(view.isAnalyzing, true);
    await view.handleScreenAnswer(); // a second click while busy is ignored
    gate.resolve();
    await run;
    assert.equal(view.isAnalyzing, false);

    window.captureManualScreenshot = async () => {
        throw new Error('boom');
    };
    const origError = console.error;
    console.error = () => {};
    await view.handleScreenAnswer();
    console.error = origError;
    assert.equal(view.isAnalyzing, false);
});

test('A7: a failed export clears its status after a while', async t => {
    const { HistoryView } = await load('views/HistoryView.js');
    t.mock.timers.enable({ apis: ['setTimeout'] });
    globalThis.cheatingDaddy = { storage: { exportSessionMarkdown: async () => ({ success: false, error: 'disk full' }) } };
    const view = instance(HistoryView, { selectedSessionId: '123', exportStatus: '' });
    const origError = console.error;
    console.error = () => {};
    await view.exportSessionMarkdown();
    console.error = origError;
    assert.equal(view.exportStatus, 'Export failed');
    t.mock.timers.tick(3000);
    assert.equal(view.exportStatus, '');
});

test('A1: the key recorder ignores bare keys and lets Escape/Tab leave without recording', async () => {
    const { CustomizeView } = await load('views/CustomizeView.js');
    const changes = [];
    const view = instance(CustomizeView, { keybinds: { toggleVisibility: 'Ctrl+\\' }, handleKeybindChange: (a, v) => changes.push([a, v]) });
    const field = {
        dataset: { action: 'toggleVisibility' },
        value: 'Ctrl+\\',
        blurred: 0,
        blur() {
            this.blurred++;
        },
    };
    const press = (key, mods = {}, code = '') =>
        view.handleKeybindInput({
            key,
            code,
            ctrlKey: false,
            metaKey: false,
            altKey: false,
            shiftKey: false,
            ...mods,
            preventDefault() {},
            target: field,
        });

    press('a', {}, 'KeyA');
    press('Shift', { shiftKey: true });
    assert.deepEqual(changes, []);
    assert.equal(field.blurred, 0, 'the field keeps waiting for a real combination');

    press('Tab', {}, 'Tab');
    press('Escape', {}, 'Escape');
    assert.deepEqual(changes, []);
    assert.equal(field.blurred, 2);
    assert.equal(field.value, 'Ctrl+\\', 'the previous bind stays');

    press('k', { ctrlKey: true }, 'KeyK');
    assert.deepEqual(changes, [['toggleVisibility', 'Ctrl+K']]);
    assert.equal(field.value, 'Ctrl+K');
});

test('A1/D2: stored invalid keybinds fall back to defaults; a non-numeric font size becomes 20', async () => {
    const { CustomizeView } = await load('views/CustomizeView.js');
    const defaults = { toggleVisibility: 'Ctrl+\\', nextStep: 'Ctrl+Enter' };
    globalThis.cheatingDaddy = {
        storage: {
            getPreferences: async () => ({ fontSize: 'medium' }),
            getKeybinds: async () => ({ toggleVisibility: 'Escape', nextStep: 'A' }),
        },
    };
    const view = instance(CustomizeView, { keybinds: {}, getDefaultKeybinds: () => defaults, updateFontSize() {} });
    await view._loadFromStorage();
    assert.deepEqual(view.keybinds, defaults);
    assert.equal(view.fontSize, 20, 'not "mediumpx"');
});

test('static UI wiring: finite spinner, notes limit, preload channel, scripts loaded before the modules', () => {
    const fs = require('node:fs');
    const src = rel => fs.readFileSync(path.join(__dirname, '..', 'src', rel), 'utf8');
    const spinner = src('components/views/MainView.js').match(/animation: start-spin 0\.7s linear (\w+);/);
    assert.ok(spinner && /^\d+$/.test(spinner[1]) && Number(spinner[1]) >= 600, 'a large finite iteration count');
    assert.match(src('components/views/PrepMaterialsPanel.js'), /<textarea[^>]*\n\s+maxlength="20000"/);
    assert.match(src('preload.js'), /'discard-response'/);
    const html = src('index.html');
    for (const script of ['utils/mathMarkdown.js', 'utils/shortcuts.js']) {
        assert.ok(
            html.indexOf(`src="${script}"`) > -1 && html.indexOf(`src="${script}"`) < html.indexOf('components/app/CheatingDaddyApp.js'),
            script
        );
    }
});

test('D2: the saved answer font size is applied when the theme loads, before Settings is ever opened', () => {
    const fs = require('node:fs');
    const renderer = fs.readFileSync(path.join(__dirname, '..', 'src', 'utils', 'renderer.js'), 'utf8');
    assert.match(renderer, /--response-font-size/);
    assert.equal(require('../src/storage').getPreferences().fontSize, 20);
});

test('F2: only a change of answer scrolls, and it scrolls to the top; streaming leaves the position alone', async () => {
    const { AssistantView } = await load('views/AssistantView.js');
    const scrolls = [];
    const container = { scrollTo: o => scrolls.push(o.top) };
    const view = instance(AssistantView, { responses: ['a'], currentResponseIndex: 0, updateResponseContent() {} });
    Object.defineProperty(view, 'shadowRoot', { value: { querySelector: () => container } });
    view.updated(new Map([['responses', []]]));
    assert.deepEqual(scrolls, []);
    view.updated(
        new Map([
            ['responses', []],
            ['currentResponseIndex', -1],
        ])
    );
    assert.deepEqual(scrolls, [0]);
});

test('F3: the history view knows which answers were interrupted', async () => {
    const { HistoryView } = await load('views/HistoryView.js');
    const view = instance(HistoryView, { conversationMode: 'qa' });
    const messages = view.collectConversation({
        conversationHistory: [
            { transcription: 'q1', ai_response: 'part', interrupted: true },
            { transcription: 'q2', ai_response: 'full' },
        ],
    });
    assert.deepEqual(
        messages.filter(m => m.type === 'ai').map(m => m.interrupted),
        [true, false]
    );
});

test('screen lock: both status bars say "Paused, screen locked" instead of an error, and recover with the audio', async () => {
    const { CheatingDaddyApp } = await load('app/CheatingDaddyApp.js');
    const { AssistantView } = await load('views/AssistantView.js');
    const text = t =>
        t && t.strings
            ? t.strings.reduce((s, part, i) => s + part + text(t.values[i]), '')
            : Array.isArray(t)
              ? t.map(text).join('')
              : String(t ?? '');
    const paused = { state: 'paused', level: 0, reason: 'Paused, screen locked' };
    const app = instance(CheatingDaddyApp, {});
    const view = instance(AssistantView, { statusText: 'Listening...', _memoryTurns: 0 });

    app.setAudioStatus(paused);
    assert.deepEqual([app._audioLost, app._audioPaused], [false, 'Paused, screen locked']);
    view._audio = paused;
    assert.match(text(view._renderStatusBar()), /Paused, screen locked/);
    assert.doesNotMatch(text(view._renderStatusBar()), /live-dot (on|err)|No audio/);

    const lost = { state: 'lost', level: 0, reason: 'Audio helper stopped' };
    app.setAudioStatus(lost);
    assert.deepEqual([app._audioLost, app._audioPaused], [true, '']);
    view._audio = lost;
    assert.match(text(view._renderStatusBar()), /No audio/);

    app.setAudioStatus({ state: 'ok', level: 0.5, reason: '' });
    assert.deepEqual([app._audioLost, app._audioPaused], [false, '']);
    view._audio = { state: 'ok', level: 0.5, reason: '' };
    assert.match(text(view._renderStatusBar()), /live-dot on[\s\S]*Listening/);
});

test('headline limit: the answer view shortens what it shows and leaves the stored answer alone', async () => {
    const { AssistantView } = await load('views/AssistantView.js');
    globalThis.DiscussantHeadline = require('../src/utils/headline');
    const answer = `**${Array(21).fill('word').join(' ')}**\n\n---\n\n- Point`;
    const container = { firstElementChild: null };
    const rendered = [];
    const view = instance(AssistantView, {
        responses: [answer],
        currentResponseIndex: 0,
        selectedProfile: 'discussant',
        renderMarkdown: md => (rendered.push(md), md),
    });
    Object.defineProperty(view, 'shadowRoot', { value: { querySelector: () => container } });
    view.updateResponseContent();
    assert.ok(rendered[0].split('**')[1].split(/\s+/).length <= 20);
    assert.equal(view.responses[0], answer);
    view.selectedProfile = 'sales';
    view.updateResponseContent();
    assert.equal(rendered[1], answer);
    const html = require('node:fs').readFileSync(path.join(__dirname, '..', 'src', 'index.html'), 'utf8');
    assert.match(html, /src="utils\/headline\.js"/);
});

test('settings: "keep the display awake" is on by default and is saved', async () => {
    const { CustomizeView } = await load('views/CustomizeView.js');
    const saved = [];
    globalThis.cheatingDaddy = {
        storage: { updatePreference: async (k, v) => saved.push([k, v]), getPreferences: async () => ({}), getKeybinds: async () => null },
    };
    const view = instance(CustomizeView, { updateFontSize() {} });
    await view._loadFromStorage();
    assert.equal(view.preventDisplaySleep, true);
    await view.handlePreventDisplaySleepChange({ target: { checked: false } });
    assert.deepEqual(saved, [['preventDisplaySleep', false]]);
    assert.equal(require('../src/storage').getPreferences().preventDisplaySleep, true);
});

test('status bar: spinner while thinking, short text for failures with the reason as tooltip', async () => {
    const { AssistantView } = await load('views/AssistantView.js');
    const text = t => (t && t.strings ? t.strings.reduce((s, part, i) => s + part + text(t.values[i]), '') : String(t ?? ''));
    const bar = statusText => text(instance(AssistantView, { statusText, _memoryTurns: 0 })._renderStatusBar());
    assert.match(bar('Thinking…'), /class="spinner"[\s\S]*>Thinking…</);
    assert.doesNotMatch(bar('Answering…'), /spinner/);
    assert.match(bar('Answering…'), />Answering…</);
    assert.match(bar('Skipped'), />Skipped</);
    assert.match(bar('No answer (timeout)'), /live-dot err[\s\S]*>No answer \(timeout\)</);
    assert.match(bar('Answer error: quota exceeded'), /title=Answer error: quota exceeded>No answer \(error\)</);
});

test('a typed message does not overwrite the "Thinking…" that arrives while it is being sent', async () => {
    const { CheatingDaddyApp } = await load('app/CheatingDaddyApp.js');
    const app = instance(CheatingDaddyApp, {});
    globalThis.cheatingDaddy = { sendTextMessage: async () => (app.setStatus('Thinking…'), { success: true }) };
    await app.handleSendText('Why?');
    assert.equal(app.statusText, 'Thinking…');
});

test('a repaired diagram also replaces the source in text that still streams in', async () => {
    const { CheatingDaddyApp } = await load('app/CheatingDaddyApp.js');
    globalThis.DiscussantDiagrams = require('../src/utils/diagrams');
    const app = instance(CheatingDaddyApp, { responses: ['```mermaid\nbad\n```'], currentResponseIndex: 0 });
    app.handleDiagramFixed({ broken: 'bad', fixed: 'good' });
    assert.deepEqual(app.responses, ['```mermaid\ngood\n```']);
    app.updateCurrentResponse('```mermaid\nbad\n```\nmore');
    assert.deepEqual(app.responses, ['```mermaid\ngood\n```\nmore']);
});

test('history: the time to the first words is shown when it was measured', async () => {
    const { HistoryView } = await load('views/HistoryView.js');
    const view = instance(HistoryView, { conversationMode: 'qa' });
    assert.equal(view.formatLatency(1432), ' · 1.4s');
    assert.equal(view.formatLatency(undefined), '');
    const [, answer] = view.collectConversation({ conversationHistory: [{ transcription: 'q', ai_response: 'a', ttfwMs: 900 }] });
    assert.equal(answer.ttfwMs, 900);
});

test('connection notices have their own chip: "Thinking…" and "Skipped" stay, "Reconnected" goes away by itself', async t => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const { CheatingDaddyApp } = await load('app/CheatingDaddyApp.js');
    const { AssistantView } = await load('views/AssistantView.js');
    const { isConnectionStatus } = require('../src/utils/answerStatus');
    const text = t => (t && t.strings ? t.strings.reduce((s, part, i) => s + part + text(t.values[i]), '') : String(t ?? ''));
    const app = instance(CheatingDaddyApp, { connectionNotice: '' });
    const bar = () =>
        text(instance(AssistantView, { statusText: app.statusText, connectionNotice: app.connectionNotice, _memoryTurns: 0 })._renderStatusBar());
    for (const turn of ['Thinking…', 'Skipped', 'Answering…']) {
        app.setStatus(turn);
        app.setStatus('Reconnecting... (1/5)');
        assert.match(bar(), new RegExp(`>${turn}<[\\s\\S]*class="connection">Reconnecting\\.\\.\\. \\(1/5\\)<`));
        app.setStatus('Reconnected! Listening...');
        assert.match(bar(), new RegExp(`>${turn}<[\\s\\S]*class="connection">Reconnected<`));
        t.mock.timers.tick(3000);
        assert.doesNotMatch(bar(), /class="connection"/);
        assert.equal(app.statusText, turn);
    }
    app.setStatus('Listening...');
    app.setStatus('Reconnecting... (2/5)');
    assert.doesNotMatch(bar(), /live-dot on/, 'not shown as live while the connection is down');
    app.setStatus('Session closed');
    assert.equal(app.connectionNotice, '');
    // Main and renderer must sort every status text the same way.
    for (const s of ['Reconnecting... (1/3)', 'Reconnected! Listening...', 'Reconnecting, try again in a moment', 'Listening...', 'Skipped']) {
        app.connectionNotice = '';
        app.setStatus(s);
        assert.equal(app.connectionNotice !== '', isConnectionStatus(s), s);
    }
});
