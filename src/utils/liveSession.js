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

// Fires onStall when the server has not reacted to audible audio. It does not matter whether anyone is still speaking:
// a question followed by silence is exactly when a dead session hurts. Mutual silence is never a stall.
// Sound the server has nothing to say about (hold music) would stall forever, so each stall without a real
// server message in between doubles the limit, up to MAX_STALL_BACKOFF times.
const MAX_STALL_BACKOFF = 8;

class LiveWatchdog {
    constructor({ onStall, stallMs = 12000, graceMs = 6000, now = Date.now } = {}) {
        this.onStall = onStall;
        this.stallMs = stallMs;
        this.graceMs = graceMs; // time the server gets to react to the first sound after a long silence
        this.now = now;
        this.backoff = 1;
        this.reset();
    }
    reset() {
        this.lastServerAt = this.now();
        this.unheardSince = 0; // first audible audio since the last server message
    }
    // meaningful: the message shows the server hears audio (not just setup or resumption bookkeeping)
    serverMessage(meaningful = true) {
        this.reset();
        if (meaningful) this.backoff = 1;
    }
    voicedAudio() {
        if (!this.unheardSince) this.unheardSince = this.now();
    }
    check() {
        const t = this.now();
        if (!this.unheardSince || t - this.unheardSince < this.graceMs) return false;
        const silentMs = t - this.lastServerAt;
        if (silentMs < this.stallMs * this.backoff) return false;
        this.backoff = Math.min(this.backoff * 2, MAX_STALL_BACKOFF);
        this.lastServerAt = t; // one stall report per window
        this.onStall(silentMs);
        return true;
    }
    start(intervalMs = 2000) {
        this.stop();
        this.backoff = 1;
        this.reset();
        this.timer = setInterval(() => this.check(), intervalMs);
        if (this.timer.unref) this.timer.unref();
    }
    stop() {
        clearInterval(this.timer);
        this.timer = null;
    }
}

// Protobuf duration from GoAway ("9.5s") in ms; an unknown value gets a short, safe default.
function parseTimeLeftMs(timeLeft, fallbackMs = 5000) {
    const m = /^(\d+(?:\.\d+)?)s$/.exec(String(timeLeft ?? ''));
    return m ? Number(m[1]) * 1000 : fallbackMs;
}

// Runs a scheduled reconnect in the next speech pause, or shortly before the server's deadline if nobody pauses.
class PauseReconnect {
    constructor({ isPaused, reconnect, marginMs = 3000, pollMs = 100, now = Date.now }) {
        Object.assign(this, { isPaused, reconnect, marginMs, pollMs, now });
        this.timer = null;
    }
    schedule(timeLeftMs) {
        if (this.timer) return;
        const deadline = this.now() + timeLeftMs - this.marginMs;
        const tick = () => {
            if (!this.isPaused() && this.now() < deadline) return;
            this.cancel();
            this.reconnect();
        };
        this.timer = setInterval(tick, this.pollMs);
        this.timer.unref?.();
        tick();
    }
    cancel() {
        clearInterval(this.timer);
        this.timer = null;
    }
}

module.exports = { singleFlight, connectWithTimeout, reconnectDelay, LiveWatchdog, PauseReconnect, parseTimeLeftMs };
