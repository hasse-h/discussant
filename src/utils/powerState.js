// Follows screen lock and sleep while a live session runs, and keeps the display awake if the user wants that.
// Electron's powerMonitor and powerSaveBlocker are injected, so this is testable without Electron.

const LOCK_CHECK_MS = 5000;

class PowerState {
    // onPause(reason) fires when capture cannot work; onResume() when it can again.
    constructor({ getPowerMonitor, getPowerSaveBlocker, keepDisplayAwake = () => true, onPause = () => {}, onResume = () => {} }) {
        Object.assign(this, { getPowerMonitor, getPowerSaveBlocker, keepDisplayAwake, onPause, onResume });
        this.monitor = null;
        this.listeners = [];
        this.blocker = null; // { api, id } while the display is kept awake
        this.lockCheck = null;
        this._clear();
    }
    _clear() {
        this.locked = false;
        this.asleep = false;
        this.pausedReason = null;
    }
    isPaused() {
        return this.pausedReason !== null;
    }
    start() {
        this.stop();
        this.monitor = this.getPowerMonitor() || null;
        if (this.monitor) {
            this._on('lock-screen', () => this._set({ locked: true }));
            this._on('unlock-screen', () => this._set({ locked: false }));
            this._on('suspend', () => this._set({ asleep: true }));
            // Waking up usually leads to the lock screen; its own event may have come before the sleep, or not at all.
            this._on('resume', () => this._set({ asleep: false, locked: this._isLockedNow() }));
            // macOS fast user switching: another user's session is in front.
            this._on('user-did-resign-active', () => this._set({ locked: true }));
            this._on('user-did-become-active', () => this._set({ asleep: false, locked: false }));
        }
        this.applyDisplaySetting();
        if (this._isLockedNow()) this._set({ locked: true });
    }
    stop() {
        for (const [event, listener] of this.listeners) this.monitor.removeListener(event, listener);
        this.listeners = [];
        this.monitor = null;
        clearInterval(this.lockCheck);
        this.lockCheck = null;
        this._releaseDisplay();
        this._clear();
    }
    // Call when the setting changes; does nothing outside a session.
    applyDisplaySetting() {
        if (!this.monitor || !this.keepDisplayAwake()) return this._releaseDisplay();
        if (this.blocker) return;
        const api = this.getPowerSaveBlocker();
        if (api) this.blocker = { api, id: api.start('prevent-display-sleep') };
    }
    _releaseDisplay() {
        if (!this.blocker) return;
        const { api, id } = this.blocker;
        this.blocker = null;
        api.stop(id);
    }
    _on(event, listener) {
        this.monitor.on(event, listener);
        this.listeners.push([event, listener]);
    }
    _isLockedNow() {
        return this.monitor?.getSystemIdleState?.(60) === 'locked';
    }
    _set(change) {
        Object.assign(this, change);
        const reason = this.asleep ? 'Paused, computer asleep' : this.locked ? 'Paused, screen locked' : null;
        // A missed unlock event must not leave the session paused for good, so the lock is also checked now and then.
        clearInterval(this.lockCheck);
        this.lockCheck = null;
        if (this.locked && !this.asleep && this.monitor?.getSystemIdleState) {
            this.lockCheck = setInterval(() => {
                if (!this._isLockedNow()) this._set({ locked: false });
            }, LOCK_CHECK_MS);
            this.lockCheck.unref?.();
        }
        if (reason === this.pausedReason) return;
        this.pausedReason = reason;
        if (reason) this.onPause(reason);
        else this.onResume();
    }
}

module.exports = { PowerState, LOCK_CHECK_MS };
