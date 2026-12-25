// Keeps audio capture honest: restarts a dead helper process and tells the UI whether audio is really arriving.
// Pure logic with injected I/O and clock, so it is testable without macOS or Electron.

// Restarts a helper process with exponential backoff for as long as it is wanted. While paused (screen locked, computer
// asleep) it does not try at all; resume() restarts a helper that was lost in the meantime.
class HelperSupervisor {
    // launch() -> Promise<boolean>; onDown({ reason, delayMs }) fires on every unexpected loss, before the restart.
    // delayMs is null when the restart waits for resume().
    constructor({ launch, onDown = () => {}, baseMs = 500, maxMs = 10000, stableMs = 10000, now = Date.now }) {
        Object.assign(this, { launch, onDown, baseMs, maxMs, stableMs, now });
        this.wanted = false;
        this.paused = false;
        this.lost = false; // the helper is gone and waits for resume()
        this.attempt = 0;
        this.launchedAt = 0;
        this.timer = null;
        this.run = 0; // bumped by start() and stop(), so a launch that ends later cannot touch a newer run
    }
    async start() {
        this.stop();
        const run = this.run;
        this.wanted = true;
        this.attempt = 0;
        const ok = await this._launch();
        if (!ok && run === this.run) this.wanted = false; // a helper that never started is reported to the caller, not retried
        return ok;
    }
    stop() {
        this.run++;
        this.wanted = false;
        this.lost = false;
        this._cancelRestart();
    }
    pause() {
        if (this.paused) return;
        this.paused = true;
        if (this.timer) this.lost = true;
        this._cancelRestart();
    }
    resume() {
        if (!this.paused) return;
        this.paused = false;
        if (!this.lost) return;
        this.lost = false;
        this.attempt = 0;
        this._scheduleRestart();
    }
    // The helper died, or a restart failed.
    down(reason) {
        if (!this.wanted || this.timer || this.lost) return;
        if (this.paused) {
            this.lost = true;
            this.onDown({ reason, delayMs: null });
            return;
        }
        if (this.now() - this.launchedAt >= this.stableMs) this.attempt = 0;
        this.onDown({ reason, delayMs: this._scheduleRestart() });
    }
    _scheduleRestart() {
        const delayMs = Math.min(this.baseMs * 2 ** this.attempt, this.maxMs);
        this.attempt++;
        const run = this.run;
        this.timer = setTimeout(async () => {
            this.timer = null;
            const ok = await this._launch();
            if (!ok && run === this.run) this.down('Audio helper could not restart');
        }, delayMs);
        this.timer.unref?.();
        return delayMs;
    }
    _cancelRestart() {
        clearTimeout(this.timer);
        this.timer = null;
    }
    async _launch() {
        this.launchedAt = this.now();
        try {
            return Boolean(await this.launch());
        } catch (error) {
            console.error('Audio helper launch failed:', error.message);
            return false;
        }
    }
}

// RMS 0..1 -> meter position 0..1 on a decibel scale (-60 dB .. 0 dB), so quiet speech is still visible.
function meterLevel(rms) {
    if (!(rms > 0)) return 0;
    return Math.max(0, Math.min(1, (20 * Math.log10(rms) + 60) / 60));
}

// Reports { state: 'ok' | 'lost' | 'paused' | 'idle', level, reason } a few times per second while a session runs.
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
        this.pausedReason = null;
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
    // Screen locked or computer asleep: missing audio is expected, so it is neither "lost" nor a reason to restart anything.
    pause(reason) {
        this.pausedReason = reason;
        if (this.timer) this.tick();
    }
    // A helper can survive the lock with a dead capture stream: if nothing arrives soon, report it as stale without the full wait.
    resume() {
        this.pausedReason = null;
        this.staleReported = false;
        this.lastChunkAt = this.now() - Math.max(0, this.staleMs - this.lostMs);
        if (this.timer) this.tick();
    }
    tick() {
        const quietMs = this.now() - this.lastChunkAt;
        if (this.pausedReason) {
            this.send({ state: 'paused', level: 0, reason: this.pausedReason });
            this.peak = 0;
            return;
        }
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
