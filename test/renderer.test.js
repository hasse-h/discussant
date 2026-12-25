// Runs the real classic script src/utils/renderer.js in a vm with a fake window, DOM and media devices.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, '..', 'src', 'utils', 'renderer.js'), 'utf8');
const plain = o => JSON.parse(JSON.stringify(o)); // results come from another vm realm
const tick = () => new Promise(r => setImmediate(r));
const deferred = () => {
    const d = {};
    d.promise = new Promise((resolve, reject) => Object.assign(d, { resolve, reject }));
    return d;
};

function fakeStream({ audio = true, video = true } = {}) {
    const stream = { stopped: 0 };
    const track = () => ({ readyState: 'live', stop() { stream.stopped++; this.readyState = 'ended'; } });
    const tracks = [...(audio ? [track()] : []), ...(video ? [track()] : [])];
    stream.getTracks = () => tracks;
    stream.getAudioTracks = () => (audio ? [tracks[0]] : []);
    stream.getVideoTracks = () => (video ? [tracks.at(-1)] : []);
    return stream;
}

function loadRenderer({ platform = 'linux', prefs = {}, invoke = async () => ({ success: true }) } = {}) {
    const calls = [];
    const statuses = [];
    const responses = [];
    const app = {
        currentView: 'main',
        started: 0,
        setStatus: t => statuses.push(t),
        addNewResponse: r => responses.push(r),
        handleStart() {
            this.started++;
        },
    };
    const media = { displayCalls: 0, micCalls: 0, getDisplayMedia: null, getUserMedia: null };
    const sandbox = {
        console: { log() {}, warn() {}, error() {} },
        setTimeout,
        clearTimeout,
        btoa: s => Buffer.from(s, 'binary').toString('base64'),
        navigator: {
            mediaDevices: {
                getDisplayMedia: (...a) => (media.displayCalls++, media.getDisplayMedia(...a)),
                getUserMedia: (...a) => (media.micCalls++, media.getUserMedia(...a)),
            },
        },
        document: {
            readyState: 'complete',
            querySelector: () => app,
            addEventListener() {},
            documentElement: { style: { setProperty() {} } },
            createElement: tag => sandbox.__create(tag),
        },
        AudioContext: class {
            constructor() {
                this.destination = {};
            }
            createMediaStreamSource() {
                return { connect() {} };
            }
            createScriptProcessor() {
                return { connect() {}, disconnect() {} };
            }
            close() {
                return Promise.resolve();
            }
        },
        __create: () => ({}),
    };
    sandbox.window = sandbox;
    sandbox.electronAPI = {
        platform,
        on() {},
        invoke: async (channel, ...args) => {
            calls.push([channel, ...args]);
            if (channel === 'storage:get-preferences') return { success: true, data: prefs };
            return invoke(channel, ...args);
        },
    };
    vm.runInNewContext(source, vm.createContext(sandbox));
    return { sandbox, app, media, calls, statuses, responses, daddy: sandbox.cheatingDaddy };
}

test('C1: Close while the share picker is open releases the streams that arrive afterwards', async () => {
    const r = loadRenderer({ platform: 'linux', prefs: { audioMode: 'both' } });
    const picker = deferred();
    r.media.getDisplayMedia = () => picker.promise;
    r.media.getUserMedia = async () => fakeStream({ video: false });

    const started = r.daddy.startCapture();
    await tick();
    r.daddy.stopCapture(); // the user closed the session while the picker was still showing
    const loopback = fakeStream();
    picker.resolve(loopback);

    const result = await started;
    assert.equal(result.success, false);
    assert.equal(result.cancelled, true);
    assert.equal(loopback.stopped, 2, 'loopback audio and video tracks were stopped');
    assert.equal(r.media.micCalls, 0, 'the microphone is never opened after the cancel');
});

test('C1: a microphone permission that resolves after Close is stopped, not kept open', async () => {
    const r = loadRenderer({ platform: 'linux', prefs: { audioMode: 'mic_only' } });
    const permission = deferred();
    r.media.getUserMedia = () => permission.promise;
    const started = r.daddy.startCapture();
    await tick();
    await tick();
    r.daddy.stopCapture();
    const mic = fakeStream({ video: false });
    permission.resolve(mic);
    assert.equal((await started).cancelled, true);
    assert.equal(mic.stopped, 1);
});

test('C1: on macOS a SystemAudioDump that starts after Close is stopped again', async () => {
    const start = deferred();
    const r = loadRenderer({ platform: 'darwin', invoke: async channel => (channel === 'start-macos-audio' ? start.promise : { success: true }) });
    const started = r.daddy.startCapture();
    await tick();
    await tick();
    r.daddy.stopCapture();
    r.calls.length = 0;
    start.resolve({ success: true });
    assert.equal((await started).cancelled, true);
    assert.ok(r.calls.some(([ch]) => ch === 'stop-macos-audio'));
});

test('C1: a cancelled or denied picker is reported as a failure the caller can act on', async () => {
    const r = loadRenderer({ platform: 'linux' });
    r.media.getDisplayMedia = async () => {
        throw new Error('Permission denied');
    };
    const result = await r.daddy.startCapture();
    assert.deepEqual(plain(result), { success: false, error: 'Permission denied' });
    assert.ok(r.statuses.some(s => /Audio capture error: Permission denied/.test(s)));

    const noAudio = loadRenderer({ platform: 'linux' });
    noAudio.media.getDisplayMedia = async () => fakeStream({ audio: false });
    assert.match((await noAudio.daddy.startCapture()).error, /No system audio was shared/);
});

test('C9: an unknown stored audio mode behaves as speaker_only (no microphone), like the main process', async () => {
    const r = loadRenderer({ platform: 'linux', prefs: { audioMode: 'bogus' } });
    r.media.getDisplayMedia = async () => fakeStream();
    r.media.getUserMedia = async () => fakeStream({ video: false });
    assert.deepEqual(plain(await r.daddy.startCapture()), { success: true });
    assert.equal(r.media.micCalls, 0);
    r.daddy.stopCapture();
});

test("C9: a denied microphone in 'both' mode is returned as a warning, and fatal in mic_only", async () => {
    const both = loadRenderer({ platform: 'linux', prefs: { audioMode: 'both' } });
    both.media.getDisplayMedia = async () => fakeStream();
    both.media.getUserMedia = async () => {
        throw new Error('NotAllowedError');
    };
    const result = await both.daddy.startCapture();
    assert.equal(result.success, true);
    assert.match(result.warning, /Microphone unavailable/);
    both.daddy.stopCapture();

    const only = loadRenderer({ platform: 'linux', prefs: { audioMode: 'mic_only' } });
    only.media.getUserMedia = async () => {
        throw new Error('NotAllowedError');
    };
    const failed = await only.daddy.startCapture();
    assert.equal(failed.success, false);
    assert.match(failed.error, /Microphone access failed/);
});

test('C6: Cmd/Ctrl+Enter takes a screenshot only in the assistant view', async () => {
    const r = loadRenderer();
    r.media.getDisplayMedia = async () => {
        throw new Error('denied');
    };
    for (const view of ['customize', 'history', 'help', 'feedback', 'ai-customize']) {
        r.app.currentView = view;
        r.daddy.handleShortcut('ctrl+enter');
        await tick();
    }
    assert.equal(r.media.displayCalls, 0, 'no screen picker on non-assistant views');
    assert.equal(r.app.started, 0);

    r.app.currentView = 'main';
    r.daddy.handleShortcut('cmd+enter');
    assert.equal(r.app.started, 1, 'the main view still starts the session');

    r.app.currentView = 'assistant';
    r.daddy.handleShortcut('ctrl+enter');
    await tick();
    assert.equal(r.media.displayCalls, 1);
});

function readyScreenshotRenderer(invoke) {
    const r = loadRenderer({ platform: 'linux', invoke });
    r.media.getDisplayMedia = async () => fakeStream({ audio: false });
    r.sandbox.__create = tag =>
        tag === 'video'
            ? { readyState: 4, videoWidth: 2560, videoHeight: 1440, muted: false, play: async () => {}, pause() {} }
            : { getContext: () => ({ drawImage() {} }), toBlob: (cb, type, quality) => cb({ type, quality }) };
    r.sandbox.FileReader = class {
        readAsDataURL() {
            this.result = `data:image/jpeg;base64,${'A'.repeat(400)}`;
            setImmediate(() => this.onloadend());
        }
    };
    return r;
}

test('C7: captureManualScreenshot resolves on early returns so the Analyze button cannot stick', async () => {
    const denied = loadRenderer();
    denied.media.getDisplayMedia = async () => {
        throw new Error('denied');
    };
    assert.equal(await denied.sandbox.captureManualScreenshot(), undefined);

    const nullBlob = readyScreenshotRenderer();
    nullBlob.sandbox.__create = tag => (tag === 'video' ? { readyState: 4, videoWidth: 10, videoHeight: 10, play: async () => {} } : { getContext: () => ({ drawImage() {} }), toBlob: cb => cb(null) });
    assert.equal(await nullBlob.sandbox.captureManualScreenshot(), undefined);
});

test('C7: captureManualScreenshot waits for the analysis and turns an IPC failure into a visible error card', async () => {
    const reply = deferred();
    const r = readyScreenshotRenderer(channel => (channel === 'send-image-content' ? reply.promise : { success: true }));
    let done = false;
    const run = r.sandbox.captureManualScreenshot().then(() => (done = true));
    await new Promise(res => setTimeout(res, 20));
    assert.equal(done, false, 'still waiting for the model');
    reply.resolve({ success: true, model: 'm', text: '' });
    await run;
    assert.equal(done, true);

    const failing = readyScreenshotRenderer(async channel => {
        if (channel === 'send-image-content') throw new Error('ipc down');
        return { success: true };
    });
    await failing.sandbox.captureManualScreenshot();
    assert.deepEqual(plain(failing.responses), ['Error: ipc down']);
});

test('a session that could not be written is logged as an error, not as saved', async () => {
    const listeners = {};
    const logs = [];
    const context = {
        console: { log: (...a) => logs.push(['log', a.join(' ')]), warn() {}, error: (...a) => logs.push(['error', a.join(' ')]) },
        document: { readyState: 'loading', querySelector: () => ({}), addEventListener() {} },
        electronAPI: {
            platform: 'linux',
            on: (channel, fn) => (listeners[channel] = fn),
            invoke: async channel => (channel === 'storage:save-session' ? { success: false, error: 'disk full' } : { success: true, data: {} }),
        },
    };
    context.window = context;
    vm.runInNewContext(source, context);
    await listeners['save-conversation-turn']({}, { sessionId: '1', fullHistory: [] });
    assert.ok(logs.some(([level, text]) => level === 'error' && /disk full/.test(text)));
    assert.ok(!logs.some(([, text]) => /saved/.test(text)));
});
