// Matches Electron accelerator strings ("Cmd+Shift+Up") against before-input-event inputs.
// Pure module so it can be unit-tested without Electron.

const KEY_NAMES = { up: 'arrowup', down: 'arrowdown', left: 'arrowleft', right: 'arrowright', space: ' ', esc: 'escape', return: 'enter' };

function parseAccelerator(accelerator, platform = process.platform) {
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

function matchesAccelerator(input, accelerator, platform = process.platform) {
    const want = parseAccelerator(accelerator, platform);
    if (!want || !input) return false;
    for (const mod of ['control', 'meta', 'alt', 'shift']) if (Boolean(input[mod]) !== want[mod]) return false;
    const key = String(input.key || '').toLowerCase();
    if (key === want.key) return true;
    // Alt/Shift change input.key ("Alt+E" -> "´"), so fall back to the physical key code for letters and digits.
    if (/^[a-z]$/.test(want.key)) return input.code === `Key${want.key.toUpperCase()}`;
    if (/^[0-9]$/.test(want.key)) return input.code === `Digit${want.key}`;
    return false;
}

// Returns the action name whose accelerator matches the key-down input, or null.
function findShortcutAction(input, keybinds, platform = process.platform) {
    if (!input || input.type !== 'keyDown' || !keybinds) return null;
    for (const [action, accelerator] of Object.entries(keybinds)) {
        if (matchesAccelerator(input, accelerator, platform)) return action;
    }
    return null;
}

module.exports = { parseAccelerator, matchesAccelerator, findShortcutAction };
