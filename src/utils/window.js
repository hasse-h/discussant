const { app, BrowserWindow, desktopCapturer, dialog, globalShortcut, session } = require('electron');
const path = require('node:path');
const storage = require('../storage');
const { findShortcutAction } = require('./shortcuts');

const DEFAULT_MAIN_WINDOW_SIZE = { width: 1100, height: 800 };
const MIN_WINDOW_SIZE = { width: 700, height: 320 };

// Most shortcuts only fire while a Discussant window is focused (before-input-event);
// toggleVisibility is registered as a system-wide globalShortcut so hide/unhide works from any app.
let currentKeybinds = getDefaultKeybinds();
let mainWindowRef = null;
let registeredToggleShortcut = null;

function createWindow(sendToRenderer, geminiSessionRef) {
    const mainWindow = new BrowserWindow({
        width: DEFAULT_MAIN_WINDOW_SIZE.width,
        height: DEFAULT_MAIN_WINDOW_SIZE.height,
        minWidth: MIN_WINDOW_SIZE.width,
        minHeight: MIN_WINDOW_SIZE.height,
        resizable: true,
        alwaysOnTop: true,
        transparent: false,
        backgroundColor: '#121212',
        titleBarStyle: process.platform === 'darwin' ? 'hiddenInset' : 'default',
        webPreferences: {
            preload: path.join(__dirname, '../preload.js'),
            contextIsolation: true,
            nodeIntegration: false,
            sandbox: true,
            backgroundThrottling: false,
            webSecurity: true,
            allowRunningInsecureContent: false,
        },
    });

    mainWindowRef = mainWindow;
    mainWindow.on('closed', () => {
        if (mainWindowRef === mainWindow) mainWindowRef = null;
    });

    session.defaultSession.setDisplayMediaRequestHandler(
        (request, callback) => {
            desktopCapturer
                .getSources({ types: ['screen'] })
                .then(sources => {
                    // No screen source (permission denied or headless): deny instead of passing undefined.
                    if (!sources.length) return callback({});
                    // Loopback only when audio was asked for: screenshot-only requests stay video-only.
                    callback(request.audioRequested ? { video: sources[0], audio: 'loopback' } : { video: sources[0] });
                })
                .catch(error => {
                    console.error('Screen source lookup failed:', error);
                    callback({});
                });
        },
        { useSystemPicker: true }
    );

    const { webContents } = mainWindow;
    webContents.on('will-navigate', event => event.preventDefault());
    webContents.setWindowOpenHandler(() => ({ action: 'deny' }));

    webContents.on('before-input-event', (event, input) => {
        const action = findShortcutAction(input, currentKeybinds);
        if (!action) return;
        // Avoid double-toggling when the global shortcut already handles toggleVisibility.
        if (action === 'toggleVisibility' && registeredToggleShortcut) return;
        event.preventDefault();
        handleShortcutAction(action, mainWindow, sendToRenderer, geminiSessionRef);
    });

    updateKeybinds(storage.getKeybinds());

    mainWindow.loadFile(path.join(__dirname, '../index.html'));

    return mainWindow;
}

function getDefaultKeybinds() {
    const isMac = process.platform === 'darwin';
    return {
        toggleVisibility: isMac ? 'Cmd+\\' : 'Ctrl+\\',
        nextStep: isMac ? 'Cmd+Enter' : 'Ctrl+Enter',
        previousResponse: isMac ? 'Cmd+[' : 'Ctrl+[',
        nextResponse: isMac ? 'Cmd+]' : 'Ctrl+]',
        scrollUp: isMac ? 'Cmd+Shift+Up' : 'Ctrl+Shift+Up',
        scrollDown: isMac ? 'Cmd+Shift+Down' : 'Ctrl+Shift+Down',
        emergencyErase: isMac ? 'Cmd+Shift+E' : 'Ctrl+Shift+E',
    };
}

function toggleWindowVisibility(win = mainWindowRef) {
    if (!win || (typeof win.isDestroyed === 'function' && win.isDestroyed())) return false;
    if (win.isVisible() && !win.isMinimized()) {
        // Hide only — audio capture and live transcription keep running in the background.
        win.hide();
        return 'hidden';
    }
    if (typeof win.isMinimized === 'function' && win.isMinimized()) {
        win.restore();
    }
    win.show();
    if (typeof win.focus === 'function') win.focus();
    return 'shown';
}

function registerGlobalToggleShortcut(accelerator, win = mainWindowRef, shortcutApi = globalShortcut) {
    if (!shortcutApi || typeof shortcutApi.register !== 'function') return false;

    if (registeredToggleShortcut) {
        try {
            shortcutApi.unregister(registeredToggleShortcut);
        } catch (error) {
            console.warn(`Failed to unregister previous global shortcut "${registeredToggleShortcut}":`, error.message);
        }
        registeredToggleShortcut = null;
    }

    if (typeof accelerator !== 'string' || !accelerator.trim()) return false;

    try {
        const ok = shortcutApi.register(accelerator.trim(), () => {
            toggleWindowVisibility(mainWindowRef || win);
        });
        if (!ok) {
            console.warn(`Global shortcut "${accelerator}" could not be registered (may be in use by another app)`);
            return false;
        }
        registeredToggleShortcut = accelerator.trim();
        return true;
    } catch (error) {
        console.warn(`Invalid global shortcut "${accelerator}":`, error.message);
        return false;
    }
}

function unregisterGlobalShortcuts(shortcutApi = globalShortcut) {
    if (!shortcutApi) return;
    if (registeredToggleShortcut && typeof shortcutApi.unregister === 'function') {
        try {
            shortcutApi.unregister(registeredToggleShortcut);
        } catch (error) {
            console.warn(`Failed to unregister global shortcut "${registeredToggleShortcut}":`, error.message);
        }
    }
    registeredToggleShortcut = null;
    if (typeof shortcutApi.unregisterAll === 'function') {
        try {
            shortcutApi.unregisterAll();
        } catch (error) {
            console.warn('Failed to unregister all global shortcuts:', error.message);
        }
    }
}

// Accepts untrusted renderer input: only known actions with short string accelerators are kept.
function updateKeybinds(newKeybinds, options = {}) {
    const defaults = getDefaultKeybinds();
    const next = { ...defaults };
    if (newKeybinds && typeof newKeybinds === 'object') {
        for (const action of Object.keys(defaults)) {
            const value = newKeybinds[action];
            if (typeof value === 'string' && value.length <= 64) next[action] = value;
        }
    }
    currentKeybinds = next;

    const shortcutApi = options.globalShortcut ?? globalShortcut;
    const appReady = options.globalShortcut ? true : Boolean(app && typeof app.isReady === 'function' && app.isReady());
    if (appReady && shortcutApi && typeof shortcutApi.register === 'function') {
        registerGlobalToggleShortcut(currentKeybinds.toggleVisibility, options.mainWindow ?? mainWindowRef, shortcutApi);
    }

    return currentKeybinds;
}

function handleShortcutAction(action, mainWindow, sendToRenderer, geminiSessionRef) {
    const isMac = process.platform === 'darwin';
    switch (action) {
        case 'toggleVisibility':
            toggleWindowVisibility(mainWindow);
            break;
        case 'nextStep':
            sendToRenderer('handle-shortcut', isMac ? 'cmd+enter' : 'ctrl+enter');
            break;
        case 'previousResponse':
            sendToRenderer('navigate-previous-response');
            break;
        case 'nextResponse':
            sendToRenderer('navigate-next-response');
            break;
        case 'scrollUp':
            sendToRenderer('scroll-response-up');
            break;
        case 'scrollDown':
            sendToRenderer('scroll-response-down');
            break;
        case 'emergencyErase':
            confirmEmergencyErase(mainWindow, geminiSessionRef);
            break;
    }
}

let erasing = false;

async function confirmEmergencyErase(mainWindow, geminiSessionRef) {
    if (erasing || mainWindow.isDestroyed()) return;
    erasing = true;
    try {
        const { response } = await dialog.showMessageBox(mainWindow, {
            type: 'warning',
            buttons: ['Cancel', 'Erase and Quit'],
            defaultId: 0,
            cancelId: 0,
            title: 'Emergency erase',
            message: 'Erase all Discussant data and quit?',
            detail: 'This deletes settings, credentials, history, prep materials and logs. It cannot be undone.',
        });
        if (response !== 1) return;
        emergencyErase(mainWindow, geminiSessionRef);
    } finally {
        erasing = false;
    }
}

// Wipes in the main process so nothing depends on the renderer finishing before quit.
function emergencyErase(mainWindow, geminiSessionRef) {
    const { stopMacOSAudioCapture } = require('./gemini');
    const { discussionMemory } = require('./discussionMemory');
    const { closeTransportLog } = require('./transportLogger');

    try {
        stopMacOSAudioCapture();
        const liveSession = geminiSessionRef.current;
        geminiSessionRef.current = null;
        if (liveSession) liveSession.close();
    } catch (error) {
        console.error('Emergency erase: closing session failed:', error);
    }
    // Destroy the renderer first so no in-flight save can recreate files after the wipe.
    if (!mainWindow.isDestroyed()) mainWindow.destroy();
    closeTransportLog();
    discussionMemory.reset();
    storage.clearAllData();
    app.quit();
}

module.exports = {
    createWindow,
    getDefaultKeybinds,
    updateKeybinds,
    toggleWindowVisibility,
    registerGlobalToggleShortcut,
    unregisterGlobalShortcuts,
};
