const fs = require('fs');
const path = require('path');
const { getConfigDir } = require('../storage');

let logStream = null;
let isFirstEvent = true;
let currentLogPath = null;
let bytesWritten = 0;

const MAX_LOG_BYTES = 5 * 1024 * 1024;

// Strip bearer/OAuth tokens and API keys before anything reaches disk
function redactSecrets(text) {
    return text
        .replace(/(Bearer\s+)[A-Za-z0-9._~+/=-]+/gi, '$1[REDACTED]')
        .replace(/((?:access|refresh|id)_?token|api_?key|authorization)(\\?["']?\s*[:=]\s*\\?["']?)[^"'\\&\s,}]+/gi, '$1$2[REDACTED]')
        .replace(/ya29\.[A-Za-z0-9._-]+/g, '[REDACTED]')
        .replace(/AIza[A-Za-z0-9_-]{30,}/g, '[REDACTED]');
}

function openLogStream() {
    // Open synchronously so the file exists before any rotation rename
    logStream = fs.createWriteStream(null, { fd: fs.openSync(currentLogPath, 'w', 0o600) });
    logStream.on('error', function (error) {
        console.error('Transport log stream error:', error.message);
    });
    isFirstEvent = true;
    bytesWritten = 0;
    logStream.write('[\n');
}

// Cap disk use: close the current file as <name>.1 (replacing an older .1) and start a fresh one
function rotateLog() {
    logStream.end('\n]\n');
    fs.renameSync(currentLogPath, `${currentLogPath}.1`);
    openLogStream();
}

function startTransportLog(sessionId) {
    closeTransportLog();

    const logsDirectory = path.join(getConfigDir(), 'logs');
    fs.mkdirSync(logsDirectory, { recursive: true });

    currentLogPath = path.join(logsDirectory, `${sessionId}.json`);
    openLogStream();

    logTransportEvent('session.started', { sessionId });
    console.log('Transport log:', currentLogPath);
}

function logTransportEvent(type, data) {
    if (!logStream) {
        return;
    }

    try {
        const event = {
            timestamp: Date.now(),
            type,
            data,
        };
        const line = (isFirstEvent ? '' : ',\n') + redactSecrets(JSON.stringify(event));
        if (bytesWritten + line.length > MAX_LOG_BYTES && !isFirstEvent) {
            rotateLog();
            return logTransportEvent(type, data);
        }
        logStream.write(line);
        bytesWritten += line.length;
        isFirstEvent = false;
    } catch (error) {
        console.error('Failed to write transport log event:', error.message);
    }
}

function closeTransportLog() {
    if (!logStream) {
        return;
    }

    logTransportEvent('session.closed', {});
    const stream = logStream;
    logStream = null;
    currentLogPath = null;
    isFirstEvent = true;
    return new Promise(resolve => stream.end('\n]\n', resolve));
}

module.exports = {
    startTransportLog,
    logTransportEvent,
    closeTransportLog,
    redactSecrets,
    MAX_LOG_BYTES,
};
