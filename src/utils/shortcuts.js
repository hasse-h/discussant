// Matches Electron accelerator strings ("Cmd+Shift+Up") against before-input-event inputs.
// Pure module (CommonJS for the main process and tests, window.DiscussantShortcuts for the renderer's key recorder).
(function (root, factory) {
    if (typeof module === 'object' && module.exports) module.exports = factory();
    else root.DiscussantShortcuts = factory();
})(typeof self !== 'undefined' ? self : this, function () {
    const KEY_NAMES = { up: 'arrowup', down: 'arrowdown', left: 'arrowleft', right: 'arrowright', space: ' ', esc: 'escape', return: 'enter' };
    // Keys a user needs for normal navigation; binding them (even with modifiers) hijacks focus handling.
    const RESERVED_KEYS = ['escape', 'tab'];

    // The renderer has no `process`; it exposes the platform through the preload bridge instead.
    function currentPlatform() {
        if (typeof process !== 'undefined' && process.platform) return process.platform;
        return (typeof window !== 'undefined' && window.electronAPI && window.electronAPI.platform) || '';
    }

    function parseAccelerator(accelerator, platform = currentPlatform()) {
        if (typeof accelerator !== 'string' || !accelerator.trim() || accelerator.length > 64) return null;
        const want = { control: false, meta: false, alt: false, shift: false, key: null };
        for (const raw of accelerator.split('+')) {
            const part = raw.trim().toLowerCase();
            if (!part) return null;
            if (part === 'cmd' || part === 'command' || part === 'meta' || part === 'super') want.meta = true;
            else if (part === 'ctrl' || part === 'control') want.control = true;
            else if (part === 'cmdorctrl' || part === 'commandorcontrol') want[platform === 'darwin' ? 'meta' : 'control'] = true;
            else if (part === 'alt' || part === 'option') want.alt = true;
            else if (part === 'shift') want.shift = true;
            else if (want.key === null) want.key = KEY_NAMES[part] || part;
            else return null;
        }
        return want.key === null ? null : want;
    }

    // A usable shortcut needs Ctrl/Cmd/Alt: a bare key (or Shift+key) would swallow normal typing in the window,
    // and as a global shortcut it would take that key away from every other app.
    function isUsableAccelerator(accelerator, platform = currentPlatform()) {
        const want = parseAccelerator(accelerator, platform);
        return Boolean(want && (want.control || want.meta || want.alt) && !RESERVED_KEYS.includes(want.key));
    }

    // Keeps usable values for the known actions and falls back to the defaults for everything else.
    function sanitizeKeybinds(candidate, defaults, platform = currentPlatform()) {
        const next = { ...defaults };
        if (candidate && typeof candidate === 'object') {
            for (const action of Object.keys(defaults)) {
                if (isUsableAccelerator(candidate[action], platform)) next[action] = candidate[action];
            }
        }
        return next;
    }

    function matchesAccelerator(input, accelerator, platform = currentPlatform()) {
        const want = parseAccelerator(accelerator, platform);
        if (!want || !input || !isUsableAccelerator(accelerator, platform)) return false;
        for (const mod of ['control', 'meta', 'alt', 'shift']) if (Boolean(input[mod]) !== want[mod]) return false;
        const key = String(input.key || '').toLowerCase();
        if (key === want.key) return true;
        // Alt/Shift change input.key ("Alt+E" -> "´"), so fall back to the physical key code for letters and digits.
        if (/^[a-z]$/.test(want.key)) return input.code === `Key${want.key.toUpperCase()}`;
        if (/^[0-9]$/.test(want.key)) return input.code === `Digit${want.key}`;
        return false;
    }

    // Returns the action name whose accelerator matches the key-down input, or null.
    function findShortcutAction(input, keybinds, platform = currentPlatform()) {
        if (!input || input.type !== 'keyDown' || !keybinds) return null;
        for (const [action, accelerator] of Object.entries(keybinds)) {
            if (matchesAccelerator(input, accelerator, platform)) return action;
        }
        return null;
    }

    const CODE_NAMES = { ArrowUp: 'Up', ArrowDown: 'Down', ArrowLeft: 'Left', ArrowRight: 'Right', Enter: 'Enter', Space: 'Space', Backslash: '\\' };

    // Key recorder: turns a DOM keydown into { accelerator }, { cancel: true } (Escape/Tab leave the field) or
    // { ignore: true } (modifier alone, or no Ctrl/Cmd/Alt held).
    function acceleratorFromKeyEvent(e) {
        const key = String(e?.key ?? '');
        if (['Control', 'Meta', 'Alt', 'Shift'].includes(key)) return { ignore: true };
        if (key === 'Escape' || key === 'Tab') return { cancel: true };
        if (!e.ctrlKey && !e.metaKey && !e.altKey) return { ignore: true };

        const code = String(e.code || '');
        let mainKey = CODE_NAMES[code];
        if (!mainKey) {
            if (/^Key[A-Z]$/.test(code)) mainKey = code.slice(3);
            else if (/^Digit[0-9]$/.test(code)) mainKey = code.slice(5);
            else mainKey = key.length === 1 ? key.toUpperCase() : key;
        }
        if (!mainKey || mainKey === 'Dead' || mainKey === 'Unidentified') return { ignore: true };

        const modifiers = [];
        if (e.ctrlKey) modifiers.push('Ctrl');
        if (e.metaKey) modifiers.push('Cmd');
        if (e.altKey) modifiers.push('Alt');
        if (e.shiftKey) modifiers.push('Shift');
        return { accelerator: [...modifiers, mainKey].join('+') };
    }

    return { parseAccelerator, matchesAccelerator, findShortcutAction, isUsableAccelerator, sanitizeKeybinds, acceleratorFromKeyEvent };
});
