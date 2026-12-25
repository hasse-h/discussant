// Keeps audio capture honest: restarts a dead helper process and tells the UI whether audio is really arriving.
// Pure logic with injected I/O and clock, so it is testable without macOS or Electron.

// Restarts a helper process with exponential backoff for as long as it is wanted.
class HelperSupervisor {
    // launch() -> Promise<boolean>; onDown({ reason, delayMs }) fires on every unexpected loss, before the restart.
    constructor({ launch, onDown = () => {}, baseMs = 500, maxMs = 10000, stableMs = 10000, now = Date.now }) {
        Object.assign(this, { launch, onDown, baseMs, maxMs, stableMs, now });
        this.wanted = false;
        this.attempt = 0;
        this.launchedAt = 0;
        this.timer = null;
    }
    async start() {
        this.stop();
        this.wanted = true;
        this.attempt = 0;
        const ok = await this._launch();
        if (!ok) this.wanted = false; // a helper that never started is reported to the caller, not retried
        return ok;
    }
    stop() {
        this.wanted = false;
        clearTimeout(this.timer);
        this.timer = null;
    }
    // The helper died, or a restart failed.
    down(reason) {
        if (!this.wanted || this.timer) return;
        if (this.now() - this.launchedAt >= this.stableMs) this.attempt = 0;
        const delayMs = Math.min(this.baseMs * 2 ** this.attempt, this.maxMs);
        this.attempt++;
        this.onDown({ reason, delayMs });
        this.timer = setTimeout(async () => {
            this.timer = null;
            const ok = await this._launch();
            if (!ok) this.down('Audio helper could not restart');
        }, delayMs);
        this.timer.unref?.();
    }
    async _launch() {
        this.launchedAt = this.now();
        try {
            return Boolean(await this.launch());
        } catch {
            return false;
        }
    }
}

// RMS 0..1 -> meter position 0..1 on a decibel scale (-60 dB .. 0 dB), so quiet speech is still visible.
function meterLevel(rms) {
    if (!(rms > 0)) return 0;
    return Math.max(0, Math.min(1, (20 * Math.log10(rms) + 60) / 60));
}

// Reports { state: 'ok' | 'lost' | 'idle', level, reason } a few times per second while a session runs.
class AudioMonitor {
    // onStale fires once per outage when chunks stopped although nobody reported the source as down.
    constructor({ send, onStale = () => {}, lostMs = 3000, staleMs = 10000, now = Date.now }) {
        Object.assign(this, { send, onStale, lostMs, staleMs, now });
        this.timer = null;
        this._reset();
    }
    _reset() {
        this.lastChunkAt = this.now();
        this.peak = 0;
        this.downReason = null;
        this.staleReported = false;
    }
    chunk(rms) {
        this.lastChunkAt = this.now();
        this.peak = Math.max(this.peak, rms);
        this.downReason = null;
        this.staleReported = false;
    }
    down(reason) {
        this.downReason = reason;
        this.lastChunkAt = this.now(); // a restarted helper gets the full stale window again
        this.staleReported = false;
        if (this.timer) this.tick();
    }
    tick() {
        const quietMs = this.now() - this.lastChunkAt;
        const reason = this.downReason || (quietMs >= this.lostMs ? 'No audio is arriving' : '');
        this.send({ state: reason ? 'lost' : 'ok', level: reason ? 0 : meterLevel(this.peak), reason });
        this.peak = 0;
        if (quietMs >= this.staleMs && !this.staleReported) {
            this.staleReported = true;
            this.onStale();
        }
    }
    start(intervalMs = 200) {
        this.stop();
        this._reset();
        this.timer = setInterval(() => this.tick(), intervalMs);
        this.timer.unref?.();
    }
    stop() {
        if (!this.timer) return;
        clearInterval(this.timer);
        this.timer = null;
        this.send({ state: 'idle', level: 0, reason: '' });
    }
}

module.exports = { HelperSupervisor, AudioMonitor, meterLevel };
