// App-level lifecycle wiring, kept free of module-level Electron state so it can be unit-tested with a fake `app`.

// Returns false when another instance already owns the lock; the caller should not start the app then.
function setupSingleInstance(app, showExistingWindow) {
    if (!app.requestSingleInstanceLock()) {
        app.quit();
        return false;
    }
    // A relaunch while the window is hidden (Cmd+\) must bring it back instead of starting a second instance.
    app.on('second-instance', () => showExistingWindow());
    return true;
}

function registerAppLifecycle(app, { platform = process.platform, createMainWindow, hasWindows, showExistingWindow, stopAudio, closeSessions, unregisterShortcuts }) {
    app.on('window-all-closed', () => {
        stopAudio();
        closeSessions(); // on macOS the app outlives its last window; the billed Vertex session must not
        if (platform !== 'darwin') app.quit();
    });

    app.on('before-quit', () => {
        stopAudio();
        closeSessions();
    });

    app.on('will-quit', () => unregisterShortcuts());

    app.on('activate', () => {
        if (!hasWindows()) createMainWindow();
        else showExistingWindow(); // a window hidden with the global shortcut is still "open"
    });
}

module.exports = { setupSingleInstance, registerAppLifecycle };
