// Sandboxed preload: the only bridge between the renderer and the main process.
const { contextBridge, ipcRenderer, webUtils } = require('electron');

const INVOKE_CHANNELS = new Set([
    'close-session',
    'diagram:repair',
    'diagram:save',
    'diagram:store-fix',
    'discussion-memory:clear',
    'discussion-memory:get',
    'get-app-version',
    'initialize-vertex',
    'open-accessibility-settings',
    'open-external',
    'prep:add-files',
    'prep:clear-all',
    'prep:delete-auto-prep',
    'prep:get-state',
    'prep:list-auto-prep',
    'prep:pick-files',
    'prep:remove-file',
    'prep:set-notes',
    'prep:toggle-auto-prep',
    'my-facts:get',
    'my-facts:add-files',
    'my-facts:remove-file',
    'my-facts:pick-files',
    'my-facts:set-text',
    'my-facts:dismiss',
    'my-facts:keep',
    'my-facts:restore-dismissed',
    'quit-application',
    'send-audio-content',
    'send-image-content',
    'send-mic-audio-content',
    'send-text-message',
    'start-macos-audio',
    'stop-macos-audio',
    'storage:clear-all',
    'storage:delete-all-sessions',
    'storage:delete-session',
    'storage:export-session-markdown',
    'storage:get-all-sessions',
    'storage:get-config',
    'storage:get-credentials',
    'storage:get-keybinds',
    'storage:get-preferences',
    'storage:get-session',
    'storage:get-today-limits',
    'storage:save-session',
    'storage:set-config',
    'storage:set-credentials',
    'storage:set-keybinds',
    'storage:set-preferences',
    'storage:update-config',
    'storage:update-preference',
    'update-google-search-setting',
    'vertex:check-auth',
    'vertex:detect-defaults',
]);

const SEND_CHANNELS = new Set(['update-keybinds', 'log-message']);

const RECEIVE_CHANNELS = new Set([
    'audio-status',
    'chat-accessibility-status',
    'discard-response',
    'discussion-memory-update',
    'handle-shortcut',
    'navigate-next-response',
    'navigate-previous-response',
    'new-response',
    'question-meta',
    'reconnect-failed',
    'save-conversation-turn',
    'save-screen-analysis',
    'save-session-context',
    'scroll-response-down',
    'scroll-response-up',
    'session-initializing',
    'transcript-update',
    'update-response',
    'update-status',
]);

function check(set, channel) {
    if (!set.has(channel)) throw new Error(`IPC channel not allowed: ${channel}`);
}

// Renderer listener -> wrapper, so removeListener can find the wrapped function.
const wrappers = new Map();

contextBridge.exposeInMainWorld('electronAPI', {
    platform: process.platform,
    invoke(channel, ...args) {
        check(INVOKE_CHANNELS, channel);
        return ipcRenderer.invoke(channel, ...args);
    },
    send(channel, ...args) {
        check(SEND_CHANNELS, channel);
        ipcRenderer.send(channel, ...args);
    },
    // Listeners get (event, ...args) like ipcRenderer, but the event is an empty object so no sender handle leaks.
    // Returns an unsubscribe function; prefer it over removeListener, since bridged function identity is not guaranteed.
    on(channel, listener) {
        check(RECEIVE_CHANNELS, channel);
        const wrapped = (_event, ...args) => listener({}, ...args);
        if (!wrappers.has(channel)) wrappers.set(channel, new Map());
        wrappers.get(channel).set(listener, wrapped);
        ipcRenderer.on(channel, wrapped);
        return () => {
            ipcRenderer.removeListener(channel, wrapped);
            // Dropping the map entry too: it would keep every closed view alive.
            if (wrappers.get(channel).get(listener) === wrapped) wrappers.get(channel).delete(listener);
        };
    },
    removeListener(channel, listener) {
        check(RECEIVE_CHANNELS, channel);
        const wrapped = wrappers.get(channel)?.get(listener);
        if (!wrapped) return;
        ipcRenderer.removeListener(channel, wrapped);
        wrappers.get(channel).delete(listener);
    },
    getPathForFile(file) {
        return webUtils.getPathForFile(file);
    },
});
