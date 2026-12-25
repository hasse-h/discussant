const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');
const { parseReaderOutput, createDeduplicator } = require('./chatParser');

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

function defaultRunReader({ binaryPath, jxaPath, timeoutMs = 2000, fsImpl = fs, execFileImpl = execFile }) {
    return new Promise(resolve => {
        const useBinary = fsImpl.existsSync(binaryPath);
        const cmd = useBinary ? binaryPath : '/usr/bin/osascript';
        const args = useBinary ? [] : ['-l', 'JavaScript', jxaPath];

        if (!useBinary && !fsImpl.existsSync(jxaPath)) {
            resolve(null);
            return;
        }

        try {
            execFileImpl(cmd, args, { timeout: timeoutMs, maxBuffer: 1024 * 1024 }, (err, stdout) => {
                if (err || !stdout) {
                    resolve(null);
                    return;
                }
                try {
                    const parsed = JSON.parse(String(stdout).trim());
                    resolve(parsed);
                } catch {
                    resolve(null);
                }
            });
        } catch {
            resolve(null);
        }
    });
}

function createChatWatcher({
    pollIntervalMs = 1000,
    debounceMs = 450,
    selfNames = [],
    readOnce = null,
    onMessage = () => {},
    onAccessibilityStatus = () => {},
    resolveReader = defaultResolveReader,
} = {}) {
    let timer = null;
    let debounceTimer = null;
    let running = false;
    let inFlight = false;
    let lastTrusted = null;
    let pendingMessages = [];
    const dedup = createDeduplicator();
    const seededPlatforms = new Set();

    const readerPaths = resolveReader();
    const executeRead = readOnce || (() => defaultRunReader(readerPaths));

    function flushPending() {
        if (debounceTimer) {
            clearTimeout(debounceTimer);
            debounceTimer = null;
        }
        if (pendingMessages.length === 0) return;
        const batch = pendingMessages.slice();
        pendingMessages = [];
        for (const msg of batch) {
            try {
                onMessage(msg);
            } catch {
                // Never crash watcher on consumer error
            }
        }
    }

    function scheduleDispatch(freshMessages) {
        if (!freshMessages.length) return;
        pendingMessages.push(...freshMessages);
        if (debounceTimer) clearTimeout(debounceTimer);
        if (debounceMs <= 0) {
            flushPending();
            return;
        }
        debounceTimer = setTimeout(flushPending, debounceMs);
    }

    async function pollOnce() {
        if (!running || inFlight) return;
        inFlight = true;
        try {
            const payload = await executeRead();
            if (!payload || typeof payload !== 'object') return;

            const trusted = Boolean(payload.trusted);
            if (lastTrusted !== trusted) {
                lastTrusted = trusted;
                onAccessibilityStatus({ trusted });
            }
            if (!trusted) return;

            const messages = parseReaderOutput(payload);
            const windows = Array.isArray(payload.windows) ? payload.windows : [];
            const activeKeys = new Set(windows.map(w => `${w.platform || 'meet'}:${w.title || w.app || ''}`));
            if (activeKeys.size === 0 && messages.length > 0) {
                for (const m of messages) activeKeys.add(`${m.platform || 'meet'}:default`);
            }

            let seededNow = false;
            for (const key of activeKeys) {
                if (!seededPlatforms.has(key)) {
                    seededPlatforms.add(key);
                    seededNow = true;
                }
            }

            if (seededNow) {
                dedup.seed(messages);
                return;
            }

            const fresh = dedup.filterNew(messages, { selfNames });
            if (fresh.length > 0) {
                scheduleDispatch(fresh);
            }
        } catch {
            // Degrade silently on unexpected read/parse errors
        } finally {
            inFlight = false;
        }
    }

    function start() {
        if (running) return;
        running = true;
        lastTrusted = null;
        dedup.clear();
        seededPlatforms.clear();
        pendingMessages = [];
        pollOnce();
        timer = setInterval(pollOnce, pollIntervalMs);
    }

    function stop() {
        running = false;
        if (timer) {
            clearInterval(timer);
            timer = null;
        }
        if (debounceTimer) {
            clearTimeout(debounceTimer);
            debounceTimer = null;
        }
        pendingMessages = [];
        dedup.clear();
        seededPlatforms.clear();
        lastTrusted = null;
    }

    function isRunning() {
        return running;
    }

    return {
        start,
        stop,
        pollOnce,
        isRunning,
    };
}

module.exports = {
    createChatWatcher,
    defaultResolveReader,
    defaultRunReader,
};
