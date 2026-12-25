const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');
const { parseReaderOutput, parseClockMinutes, createDeduplicator } = require('./chatParser');

// The packaged app ships MeetingChatReader in Contents/Resources (forge extraResource). Detect that here,
// because the watcher is created without packaging options; inside app.asar the dev paths do not exist.
function electronPackaging() {
    if (!process.versions.electron) return {};
    try {
        const { app } = require('electron');
        if (app && app.isPackaged) return { isPackaged: true, resourcesPath: process.resourcesPath || '' };
    } catch {
        // Not running inside Electron's main process
    }
    return {};
}

function defaultResolveReader({ isPackaged, resourcesPath = '', appDir = path.join(__dirname, '..') } = {}) {
    if (isPackaged === undefined) {
        const detected = electronPackaging();
        isPackaged = Boolean(detected.isPackaged);
        resourcesPath = resourcesPath || detected.resourcesPath || '';
    }
    const binaryPath = isPackaged
        ? path.join(resourcesPath, 'MeetingChatReader')
        : path.join(appDir, 'assets', 'MeetingChatReader');
    const jxaPath = path.join(appDir, 'native', 'meetingChatReader.jxa.js');
    return { binaryPath, jxaPath };
}

// The first scan of a Chromium app waits for its accessibility tree (about 4 s) and may then fall back to OCR (about 3 s).
const READER_TIMEOUT_MS = 10000;

const readerError = (code, message) => ({ error: { code, message } });

// Resolves the reader's JSON, or { error: { code, message } }. Never rejects. Aborting `signal` kills the reader process.
function defaultRunReader({ binaryPath, jxaPath, timeoutMs = READER_TIMEOUT_MS, signal, fsImpl = fs, execFileImpl = execFile }) {
    return new Promise(resolve => {
        const useBinary = fsImpl.existsSync(binaryPath);
        const cmd = useBinary ? binaryPath : '/usr/bin/osascript';
        const args = useBinary ? [] : ['-l', 'JavaScript', jxaPath];

        if (!useBinary && !fsImpl.existsSync(jxaPath)) {
            resolve(readerError('reader-missing', `no reader at ${binaryPath} or ${jxaPath}`));
            return;
        }

        try {
            execFileImpl(cmd, args, { timeout: timeoutMs, maxBuffer: 1024 * 1024, signal }, (err, stdout, stderr) => {
                if (err) {
                    const detail = String(stderr || '').trim().slice(0, 300) || err.message;
                    resolve(err.killed ? readerError('reader-timeout', `no result within ${timeoutMs} ms`) : readerError('reader-failed', detail));
                    return;
                }
                try {
                    resolve(JSON.parse(String(stdout).trim()));
                } catch {
                    resolve(readerError('reader-bad-output', 'the reader did not print JSON'));
                }
            });
        } catch (err) {
            resolve(readerError('reader-failed', err.message));
        }
    });
}

// Why a scan gave no chat messages, as { reason, message }; null when messages were read.
// Messages name apps and counts only: window titles and chat text stay out of the logs.
function explainScan(payload, messageCount) {
    if (!payload || typeof payload !== 'object') return { reason: 'reader-failed', message: 'the chat reader returned nothing' };
    if (payload.error) return { reason: payload.error.code, message: `the chat reader failed: ${payload.error.message}` };
    if (!payload.trusted) return { reason: 'no-accessibility-permission', message: 'Accessibility permission is missing' };
    if (messageCount > 0) return null;

    const windows = Array.isArray(payload.windows) ? payload.windows : [];
    if (windows.length === 0) {
        const apps = (Array.isArray(payload.apps) ? payload.apps : []).map(a => `${a.name} (${a.windowCount} windows)`);
        return {
            reason: 'no-meeting-window',
            message: `no Meet or Teams window found; browsers and meeting apps running: ${apps.join(', ') || 'none'}`,
        };
    }
    const states = windows.map(w => `${w.app}: accessibility ${w.ax || 'unknown'}, OCR ${w.ocr || 'not used'}`).join('; ');
    if (windows.some(w => w.ax === 'ok' || w.ocr === 'ok')) {
        return { reason: 'no-chat-messages', message: `the meeting window was read but shows no chat messages (is the chat panel open?) - ${states}` };
    }
    if (windows.some(w => w.ocr === 'no-permission')) {
        return { reason: 'no-screen-recording-permission', message: `the page is not accessible and OCR needs Screen Recording permission - ${states}` };
    }
    return { reason: 'window-empty', message: `the meeting window gave no text - ${states}` };
}

// Passes a problem on when it changes, and repeats an unchanged one at most once per repeatMs. note(null) = working again.
function createDiagnosticLimiter(report, { repeatMs = 60000, now = Date.now } = {}) {
    let last = null;
    const lastReportedAt = new Map(); // per reason, so two alternating reasons cannot flood the log either
    return {
        note(problem) {
            if (!problem) {
                if (last) report({ reason: 'ok', message: 'chat messages are being read' });
                last = null;
                lastReportedAt.clear();
                return;
            }
            last = problem.reason;
            const at = lastReportedAt.get(problem.reason);
            if (at !== undefined && now() - at < repeatMs) return;
            lastReportedAt.set(problem.reason, now());
            report(problem);
        },
        reset() {
            last = null;
            lastReportedAt.clear();
        },
    };
}

const CHAT_BURST = 3; // more new messages than this in one scan means old ones came into view, e.g. the chat panel was opened

// True when the message carries a clock time at or after the minute the session started.
function sentSince(msg, startedAt, now) {
    const sent = parseClockMinutes(msg.time);
    if (sent === null) return false;
    const minuteOfDay = t => new Date(t).getHours() * 60 + new Date(t).getMinutes();
    let age = (minuteOfDay(now) - sent + 1440) % 1440;
    if (age > 1435) age = 0; // the sender's clock is a little ahead
    return age <= Math.ceil((now - startedAt) / 60000);
}

function createChatWatcher({
    pollIntervalMs = 1000,
    debounceMs = 450,
    selfNames = [],
    readOnce = null,
    onMessage = () => {},
    onAccessibilityStatus = () => {},
    onDiagnostic = ({ reason, message }) => console.warn(`Meeting chat: ${message} [${reason}]`),
    diagnosticRepeatMs = 60000,
    isPaused = () => false,
    resolveReader = defaultResolveReader,
    now = Date.now,
} = {}) {
    let timer = null;
    let debounceTimer = null;
    let inFlight = false;
    let lastTrusted = null;
    let pendingMessages = [];
    let startedAt = 0;
    let firstScan = true;
    let run = null; // AbortController of the current start(); a scan that outlives its run is ignored
    const dedup = createDeduplicator();
    const seededWindows = new Set();
    const diagnostics = createDiagnosticLimiter(onDiagnostic, { repeatMs: diagnosticRepeatMs, now });

    const executeRead = readOnce || (signal => defaultRunReader({ ...resolveReader(), signal }));

    function flushPending() {
        clearTimeout(debounceTimer);
        debounceTimer = null;
        for (const msg of pendingMessages.splice(0)) {
            try {
                onMessage(msg);
            } catch (error) {
                console.error('Meeting chat: handling a message failed:', error);
            }
        }
    }

    function scheduleDispatch(freshMessages) {
        if (!freshMessages.length) return;
        pendingMessages.push(...freshMessages);
        clearTimeout(debounceTimer);
        if (debounceMs <= 0) return flushPending();
        debounceTimer = setTimeout(flushPending, debounceMs);
    }

    const windowKey = (platform, title, app) => `${platform || 'meet'}:${title || app || 'default'}`;

    // Splits one scan into { key, readable, messages } per meeting window.
    function groupByWindow(payload) {
        const groups = new Map();
        const windows = Array.isArray(payload.windows) ? payload.windows : [];
        for (const w of windows) {
            // An unreadable window (no text yet) must not count as "seen empty": its old messages would look new later.
            const readable = (!w.ax && !w.ocr) || w.ax === 'ok' || w.ocr === 'ok';
            groups.set(windowKey(w.platform, w.title, w.app), { readable, messages: [] });
        }
        for (const item of Array.isArray(payload.messages) ? payload.messages : []) {
            if (!item) continue;
            const messages = parseReaderOutput({ messages: [item] });
            const home = item.title ? item : windows.find(w => w.platform === item.platform && w.app === item.app) || item;
            const key = windowKey(home.platform, home.title, home.app);
            if (!groups.has(key)) groups.set(key, { readable: true, messages: [] });
            groups.get(key).messages.push(...messages);
        }
        return groups;
    }

    function handleScan(payload) {
        const usable = payload && typeof payload === 'object' && !payload.error;
        if (usable && lastTrusted !== Boolean(payload.trusted)) {
            lastTrusted = Boolean(payload.trusted);
            onAccessibilityStatus({ trusted: lastTrusted });
        }
        if (!usable || !payload.trusted) return diagnostics.note(explainScan(payload, 0));

        const groups = groupByWindow(payload);
        let count = 0;
        const fresh = [];
        for (const [key, { readable, messages }] of groups) {
            count += messages.length;
            if (!readable && !messages.length) continue;
            const isNewWindow = !seededWindows.has(key);
            seededWindows.add(key);
            if (isNewWindow && firstScan) {
                dedup.seed(messages, now());
                continue;
            }
            const candidates = dedup.filterNew(messages, { selfNames, now: now() });
            // A window that turns up later, or a chat panel being opened, shows old messages too: keep those sent since the start.
            const onlyRecent = isNewWindow || candidates.length > CHAT_BURST;
            fresh.push(...(onlyRecent ? candidates.filter(m => sentSince(m, startedAt, now())) : candidates));
        }
        diagnostics.note(explainScan(payload, count));
        scheduleDispatch(fresh);
    }

    async function pollOnce() {
        if (!run || inFlight || isPaused()) return;
        const current = run;
        inFlight = true;
        try {
            const payload = await executeRead(current.signal);
            if (run === current) handleScan(payload);
        } catch (error) {
            if (run === current) diagnostics.note({ reason: 'scan-failed', message: `scanning the chat failed: ${error.message}` });
        } finally {
            if (run === current) {
                inFlight = false;
                firstScan = false;
            }
        }
    }

    function reset() {
        clearInterval(timer);
        clearTimeout(debounceTimer);
        timer = null;
        debounceTimer = null;
        inFlight = false;
        lastTrusted = null;
        firstScan = true;
        pendingMessages = [];
        dedup.clear();
        seededWindows.clear();
        diagnostics.reset();
    }

    function start() {
        if (run) return;
        reset();
        run = new AbortController();
        startedAt = now();
        pollOnce();
        timer = setInterval(pollOnce, pollIntervalMs);
        timer.unref?.();
    }

    function stop() {
        run?.abort(); // kills a reader process that is still scanning
        run = null;
        reset();
    }

    return {
        start,
        stop,
        pollOnce,
        isRunning: () => run !== null,
    };
}

module.exports = {
    createChatWatcher,
    createDiagnosticLimiter,
    explainScan,
    defaultResolveReader,
    defaultRunReader,
};
