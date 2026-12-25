// Drives the real macOS capture code in gemini.js with a fake SystemAudioDump process.
const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const fs = require('fs');
const os = require('os');
const path = require('path');
const Module = require('module');

process.env.DISCUSSANT_CONFIG_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'discussant-sysaudio-'));
const realPlatform = process.platform;
Object.defineProperty(process, 'platform', { value: 'darwin' });

const procs = [];
class FakeProc extends EventEmitter {
    constructor() {
        super();
        this.pid = 900000 + procs.length;
        this.exitCode = null;
        this.signalCode = null;
        this.stdout = new EventEmitter();
        this.stderr = new EventEmitter();
        this.kills = [];
        setImmediate(() => this.emit('spawn'));
    }
    kill(signal) {
        this.kills.push(signal);
        this.exit(null, signal);
    }
    exit(code, signal = null) {
        this.exitCode = code;
        this.signalCode = signal;
        setImmediate(() => this.emit('close', code));
    }
}

const powerMonitor = Object.assign(new EventEmitter(), { idleState: 'active', getSystemIdleState: () => powerMonitor.idleState });
const powerSaveBlocker = {
    active: new Set(),
    lastId: 0,
    start(type) {
        assert.equal(type, 'prevent-display-sleep');
        this.active.add(++this.lastId);
        return this.lastId;
    },
    stop(id) {
        assert.ok(this.active.delete(id), 'only a running blocker is stopped');
    },
};

const sent = [];
const origLoad = Module._load;
Module._load = function (request, ...rest) {
    if (request === 'electron')
        return {
            BrowserWindow: { getAllWindows: () => [{ webContents: { send: (ch, data) => sent.push([ch, data]) } }] },
            ipcMain: { handle() {} },
            app: { isPackaged: false },
            powerMonitor,
            powerSaveBlocker,
        };
    if (request === 'child_process') {
        const spawn = () => {
            const p = new FakeProc();
            procs.push(p);
            return p;
        };
        // The chat reader must not scan the windows of the machine that runs the tests.
        const execFile = (cmd, args, opts, done) => setImmediate(done, new Error('no chat reader in tests'));
        return { ...origLoad.call(this, request, ...rest), spawn, execFile };
    }
    return origLoad.call(this, request, ...rest);
};
const vertexAuth = require('../src/utils/vertexAuth');
let preflight = { ok: true };
vertexAuth.checkVertexAuthStatus = async () => preflight;
const audio = [];
vertexAuth.createVertexGenAIClient = () => ({
    live: { connect: async () => ({ sendRealtimeInput: m => audio.push(m), close() {} }) },
});
const gemini = require('../src/utils/gemini');
global.geminiSessionRef = { current: null };

const sleep = ms => new Promise(r => setTimeout(r, ms));
const waitFor = async (cond, ms = 3000) => {
    for (let t = 0; t < ms && !cond(); t += 10) await sleep(10);
    assert.ok(cond(), 'condition not reached in time');
};
const states = () => sent.filter(([ch]) => ch === 'audio-status').map(([, s]) => s);

test('F1: when the helper exits the UI is told at once, the helper restarts and audio flows again', async () => {
    assert.equal((await gemini.initializeVertexSession({ prepContext: '' })).success, true);
    assert.equal(await gemini.startMacOSAudioCapture(), true);
    procs[0].stdout.emit('data', Buffer.alloc(9600, 20)); // 100 ms of 24 kHz stereo
    await waitFor(() => states().some(s => s.state === 'ok' && s.level > 0));

    procs[0].exit(1);
    await waitFor(() => states().at(-1)?.state === 'lost');
    assert.match(states().at(-1).reason, /exit code 1/);

    await waitFor(() => procs.length === 2);
    const before = audio.length;
    await sleep(20);
    procs[1].stdout.emit('data', Buffer.alloc(9600, 20));
    await waitFor(() => states().at(-1).state === 'ok');
    assert.ok(audio.length > before);
});

const POWER_EVENTS = ['lock-screen', 'unlock-screen', 'suspend', 'resume', 'user-did-resign-active', 'user-did-become-active'];
const listenerCount = () => POWER_EVENTS.reduce((n, event) => n + powerMonitor.listenerCount(event), 0);

test('screen lock: the helper is not restarted while locked, and audio comes back by itself after the unlock', async () => {
    powerMonitor.idleState = 'locked';
    powerMonitor.emit('lock-screen');
    assert.deepEqual(states().at(-1), { state: 'paused', level: 0, reason: 'Paused, screen locked' });
    const running = procs.length;
    procs.at(-1).exit(1); // what macOS does to the capture stream
    await sleep(800); // longer than the first restart delay
    assert.equal(procs.length, running, 'no restart while locked');
    assert.equal(states().at(-1).state, 'paused', 'not reported as an error');

    powerMonitor.idleState = 'active';
    powerMonitor.emit('unlock-screen');
    assert.equal(states().at(-1).state, 'lost', '"No audio" until chunks arrive');
    await waitFor(() => procs.length === running + 1);
    await sleep(20);
    procs.at(-1).stdout.emit('data', Buffer.alloc(9600, 20));
    await waitFor(() => states().at(-1).state === 'ok');
});

test('display sleep blocker: on during a session, follows the setting, and is released with every listener on close', async () => {
    const storage = require('../src/storage');
    assert.equal(powerSaveBlocker.active.size, 1, 'on by default');
    storage.updatePreference('preventDisplaySleep', false);
    gemini.applyDisplaySleepSetting();
    assert.equal(powerSaveBlocker.active.size, 0);
    storage.updatePreference('preventDisplaySleep', true);
    gemini.applyDisplaySleepSetting();
    assert.equal(powerSaveBlocker.active.size, 1);

    const listeners = listenerCount();
    assert.ok(listeners > 0);
    assert.equal((await gemini.initializeVertexSession({ prepContext: '' })).success, true);
    assert.equal(powerSaveBlocker.active.size, 1, 'a restart does not stack blockers');
    assert.equal(listenerCount(), listeners, 'or listeners');

    gemini.closeVertexSessions();
    assert.equal(powerSaveBlocker.active.size, 0);
    assert.equal(listenerCount(), 0);

    preflight = { ok: false, message: 'auth expired' };
    assert.equal((await gemini.initializeVertexSession({ prepContext: '' })).success, false);
    assert.equal(powerSaveBlocker.active.size, 0, 'a failed start keeps nothing');
    assert.equal(listenerCount(), 0);
    preflight = { ok: true };
});

test('F1: stopping capture on purpose does not restart the helper', async () => {
    const running = procs.length;
    gemini.stopMacOSAudioCapture();
    assert.ok(procs.at(-1).kills.includes('SIGTERM'));
    await sleep(700); // longer than the first restart delay
    assert.equal(procs.length, running);
});

test.after(() => {
    gemini.closeVertexSessions();
    Object.defineProperty(process, 'platform', { value: realPlatform });
    fs.rmSync(process.env.DISCUSSANT_CONFIG_DIR, { recursive: true, force: true });
});
