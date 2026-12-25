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

const sent = [];
const origLoad = Module._load;
Module._load = function (request, ...rest) {
    if (request === 'electron')
        return {
            BrowserWindow: { getAllWindows: () => [{ webContents: { send: (ch, data) => sent.push([ch, data]) } }] },
            ipcMain: { handle() {} },
            app: { isPackaged: false },
        };
    if (request === 'child_process') {
        const spawn = () => {
            const p = new FakeProc();
            procs.push(p);
            return p;
        };
        return { ...origLoad.call(this, request, ...rest), spawn };
    }
    return origLoad.call(this, request, ...rest);
};
const vertexAuth = require('../src/utils/vertexAuth');
vertexAuth.checkVertexAuthStatus = async () => ({ ok: true });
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
