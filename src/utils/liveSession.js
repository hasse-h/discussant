// Pure helpers for Vertex Live session lifecycle: single-flight start, setup timeout, backoff, stall watchdog.

// Concurrent calls share one in-flight promise, so a double start can never open two billed Live sockets.
function singleFlight(fn) {
    let inFlight = null;
    const wrapped = (...args) => {
        if (inFlight) return inFlight;
        inFlight = Promise.resolve()
            .then(() => fn(...args))
            .finally(() => {
                inFlight = null;
            });
        return inFlight;
    };
    wrapped.isRunning = () => inFlight !== null;
    return wrapped;
}

// @google/genai 3.12 live.connect() already resolves only after setupComplete and rejects on a pre-setup close,
// but it has no timeout. A hung setup would hang start/reconnect forever, so cap it and close a late session.
function connectWithTimeout(connectPromise, timeoutMs = 15000) {
    let timer;
    let timedOut = false;
    const timeout = new Promise((_, reject) => {
        timer = setTimeout(() => {
            timedOut = true;
            reject(new Error(`Vertex AI Live setup did not complete within ${Math.round(timeoutMs / 1000)} s`));
        }, timeoutMs);
    });
    connectPromise.then(
        session => {
            if (timedOut) {
                try {
                    session.close();
                } catch {}
            }
        },
        () => {}
    );
    return Promise.race([connectPromise, timeout]).finally(() => clearTimeout(timer));
}

// attempt 1 -> immediate, then 1 s, 2 s, 4 s, 8 s (capped).
function reconnectDelay(attempt, { baseMs = 1000, maxMs = 8000 } = {}) {
    if (attempt <= 1) return 0;
    return Math.min(baseMs * 2 ** (attempt - 2), maxMs);
}

// Fires onStall when speech has been streaming but the server has been silent for stallMs.
class LiveWatchdog {
    constructor({ onStall, stallMs = 40000, voicedWindowMs = 5000, now = Date.now } = {}) {
        this.onStall = onStall;
        this.stallMs = stallMs;
        this.voicedWindowMs = voicedWindowMs;
        this.now = now;
        this.reset();
    }
    reset() {
        this.lastServerAt = this.now();
        this.lastVoicedAt = 0;
    }
    serverMessage() {
        this.lastServerAt = this.now();
    }
    voicedAudio() {
        this.lastVoicedAt = this.now();
    }
    check() {
        const t = this.now();
        if (t - this.lastVoicedAt > this.voicedWindowMs || t - this.lastServerAt < this.stallMs) return false;
        this.lastServerAt = t; // one stall report per window
        this.onStall(t - this.lastVoicedAt);
        return true;
    }
    start(intervalMs = 5000) {
        this.stop();
        this.reset();
        this.timer = setInterval(() => this.check(), intervalMs);
        if (this.timer.unref) this.timer.unref();
    }
    stop() {
        clearInterval(this.timer);
        this.timer = null;
    }
}

module.exports = { singleFlight, connectWithTimeout, reconnectDelay, LiveWatchdog };
