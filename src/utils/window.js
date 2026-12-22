const { app, BrowserWindow, desktopCapturer, dialog, session } = require('electron');
const path = require('node:path');
const storage = require('../storage');
const { findShortcutAction } = require('./shortcuts');

const DEFAULT_MAIN_WINDOW_SIZE = { width: 1100, height: 800 };
const MIN_WINDOW_SIZE = { width: 700, height: 320 };

// Shortcuts only fire while a Discussant window is focused (before-input-event), never system-wide.
let currentKeybinds = getDefaultKeybinds();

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
        nextStep: isMac ? 'Cmd+Enter' : 'Ctrl+Enter',
        previousResponse: isMac ? 'Cmd+[' : 'Ctrl+[',
        nextResponse: isMac ? 'Cmd+]' : 'Ctrl+]',
        scrollUp: isMac ? 'Cmd+Shift+Up' : 'Ctrl+Shift+Up',
        scrollDown: isMac ? 'Cmd+Shift+Down' : 'Ctrl+Shift+Down',
        emergencyErase: isMac ? 'Cmd+Shift+E' : 'Ctrl+Shift+E',
    };
}

// Accepts untrusted renderer input: only known actions with short string accelerators are kept.
function updateKeybinds(newKeybinds) {
    const defaults = getDefaultKeybinds();
    const next = { ...defaults };
    if (newKeybinds && typeof newKeybinds === 'object') {
        for (const action of Object.keys(defaults)) {
            const value = newKeybinds[action];
            if (typeof value === 'string' && value.length <= 64) next[action] = value;
        }
    }
    currentKeybinds = next;
    return currentKeybinds;
}

function handleShortcutAction(action, mainWindow, sendToRenderer, geminiSessionRef) {
    const isMac = process.platform === 'darwin';
    switch (action) {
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
};
