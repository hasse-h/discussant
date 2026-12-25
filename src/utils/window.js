const { app, BrowserWindow, desktopCapturer, dialog, globalShortcut, session } = require('electron');
const path = require('node:path');
const storage = require('../storage');
const { findShortcutAction, isUsableAccelerator, sanitizeKeybinds } = require('./shortcuts');

const DEFAULT_MAIN_WINDOW_SIZE = { width: 1100, height: 800 };
const MIN_WINDOW_SIZE = { width: 700, height: 320 };

// Most shortcuts only fire while a Discussant window is focused (before-input-event);
// toggleVisibility and answerLastHeard are registered as system-wide globalShortcuts so they work from any app.
let currentKeybinds = getDefaultKeybinds();
let mainWindowRef = null;
const registeredShortcuts = { toggleVisibility: null, answerLastHeard: null };
let notifyRenderer = null;
let onAnswerLastHeard = null; // set once there is a window to answer in

const NO_GLOBAL_SHORTCUT_MESSAGE = 'The global hide shortcut is unavailable (in use by another app); the shortcut minimizes the window instead';
const NO_GLOBAL_ANSWER_SHORTCUT_MESSAGE =
    'The global "Answer last heard" shortcut is unavailable (in use by another app); it works only while the Whitsun window is focused';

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
    notifyRenderer = sendToRenderer;
    onAnswerLastHeard = () => {
        const { answerLastHeard } = require('./gemini');
        answerLastHeard().catch(error => console.error('Answer last heard failed:', error.message));
    };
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
        // Avoid running an action twice when its global shortcut already handles it.
        if (registeredShortcuts[action]) return;
        event.preventDefault();
        handleShortcutAction(action, mainWindow, sendToRenderer, geminiSessionRef);
    });

    updateKeybinds(storage.getKeybinds());
    // The renderer is not listening yet when the shortcut is first registered, so report a failed registration once it is.
    webContents.once('did-finish-load', () => {
        if (!registeredShortcuts.answerLastHeard) sendToRenderer('update-status', NO_GLOBAL_ANSWER_SHORTCUT_MESSAGE);
        if (!registeredShortcuts.toggleVisibility) sendToRenderer('update-status', NO_GLOBAL_SHORTCUT_MESSAGE);
    });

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
        answerLastHeard: isMac ? 'Cmd+Shift+Enter' : 'Ctrl+Shift+Enter',
    };
}

// Brings a hidden or minimized window back. Used by the global shortcut, Dock/taskbar activation and a second launch.
function showWindow(win = mainWindowRef) {
    if (!win || (typeof win.isDestroyed === 'function' && win.isDestroyed())) return false;
    if (typeof win.isMinimized === 'function' && win.isMinimized()) {
        win.restore();
    }
    win.show();
    if (typeof win.focus === 'function') win.focus();
    return true;
}

// recoverable: false when no global shortcut is registered. A window hidden then could not be brought back
// with the keyboard and has no tray icon, so it is minimized (still reachable from the Dock/taskbar) instead.
function toggleWindowVisibility(win = mainWindowRef, { recoverable = true } = {}) {
    if (!win || (typeof win.isDestroyed === 'function' && win.isDestroyed())) return false;
    if (win.isVisible() && !win.isMinimized()) {
        if (!recoverable && typeof win.minimize === 'function') {
            win.minimize();
            return 'minimized';
        }
        // Hide only — audio capture and live transcription keep running in the background.
        win.hide();
        return 'hidden';
    }
    showWindow(win);
    return 'shown';
}

function unregisterGlobalShortcut(action, shortcutApi) {
    const accelerator = registeredShortcuts[action];
    registeredShortcuts[action] = null;
    if (!accelerator || typeof shortcutApi?.unregister !== 'function') return;
    try {
        shortcutApi.unregister(accelerator);
    } catch (error) {
        console.warn(`Failed to unregister global shortcut "${accelerator}":`, error.message);
    }
}

function registerGlobalShortcut(action, accelerator, callback, shortcutApi = globalShortcut) {
    if (!shortcutApi || typeof shortcutApi.register !== 'function') return false;
    unregisterGlobalShortcut(action, shortcutApi);
    if (typeof accelerator !== 'string' || !isUsableAccelerator(accelerator)) return false;

    try {
        const ok = shortcutApi.register(accelerator.trim(), callback);
        if (!ok) {
            console.warn(`Global shortcut "${accelerator}" could not be registered (may be in use by another app)`);
            return false;
        }
        registeredShortcuts[action] = accelerator.trim();
        return true;
    } catch (error) {
        console.warn(`Invalid global shortcut "${accelerator}":`, error.message);
        return false;
    }
}

function registerGlobalToggleShortcut(accelerator, win = mainWindowRef, shortcutApi = globalShortcut) {
    return registerGlobalShortcut('toggleVisibility', accelerator, () => toggleWindowVisibility(mainWindowRef || win), shortcutApi);
}

function unregisterGlobalShortcuts(shortcutApi = globalShortcut) {
    if (!shortcutApi) return;
    for (const action of Object.keys(registeredShortcuts)) unregisterGlobalShortcut(action, shortcutApi);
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
    // Unknown actions are dropped; values without Ctrl/Cmd/Alt (or bound to Escape/Tab) fall back to the defaults.
    currentKeybinds = sanitizeKeybinds(newKeybinds, getDefaultKeybinds());

    const shortcutApi = options.globalShortcut ?? globalShortcut;
    const answer = options.onAnswerLastHeard ?? onAnswerLastHeard;
    const appReady = options.globalShortcut ? true : Boolean(app && typeof app.isReady === 'function' && app.isReady());
    if (appReady && shortcutApi && typeof shortcutApi.register === 'function') {
        // Released first, so the two shortcuts can swap key combinations.
        unregisterGlobalShortcut('answerLastHeard', shortcutApi);
        const registered = registerGlobalToggleShortcut(currentKeybinds.toggleVisibility, options.mainWindow ?? mainWindowRef, shortcutApi);
        const answerRegistered = !answer || registerGlobalShortcut('answerLastHeard', currentKeybinds.answerLastHeard, answer, shortcutApi);
        // Later keybind changes can fail to register too; the startup case is reported from did-finish-load.
        if (mainWindowRef && notifyRenderer) {
            if (!answerRegistered) notifyRenderer('update-status', NO_GLOBAL_ANSWER_SHORTCUT_MESSAGE);
            if (!registered) notifyRenderer('update-status', NO_GLOBAL_SHORTCUT_MESSAGE);
        }
    }

    return currentKeybinds;
}

function handleShortcutAction(action, mainWindow, sendToRenderer, geminiSessionRef) {
    const isMac = process.platform === 'darwin';
    switch (action) {
        case 'toggleVisibility':
            toggleWindowVisibility(mainWindow, { recoverable: Boolean(registeredShortcuts.toggleVisibility) });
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
        case 'answerLastHeard':
            onAnswerLastHeard?.();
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
            message: 'Erase all Whitsun data and quit?',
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
    const { stopMacOSAudioCapture, closeVertexSessions } = require('./gemini');
    const { discussionMemory } = require('./discussionMemory');
    const { closeTransportLog } = require('./transportLogger');

    try {
        stopMacOSAudioCapture();
        closeVertexSessions(); // cascade, mic channel, watchdog and reconnect loop, not just the primary socket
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
    showWindow,
    emergencyErase,
    registerGlobalToggleShortcut,
    unregisterGlobalShortcuts,
};
