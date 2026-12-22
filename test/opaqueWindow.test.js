const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const src = path.join(__dirname, '..', 'src');
const read = rel => fs.readFileSync(path.join(src, rel), 'utf8');

function walk(dir) {
    return fs.readdirSync(dir, { withFileTypes: true }).flatMap(e => {
        const p = path.join(dir, e.name);
        if (e.isDirectory()) return e.name === 'assets' ? [] : walk(p);
        return /\.(js|html)$/.test(e.name) ? [p] : [];
    });
}

test('main window is an opaque, normal app window', () => {
    const w = read('utils/window.js');
    assert.match(w, /transparent: false/);
    assert.match(w, /backgroundColor: '#121212'/);
    assert.match(w, /titleBarStyle:/);
    for (const banned of [
        'transparent: true',
        'alwaysOnTop',
        'setAlwaysOnTop',
        'setVisibleOnAllWorkspaces',
        'setIgnoreMouseEvents',
        'setContentProtection',
        'setHiddenInMissionControl',
        'frame: false',
    ]) {
        assert.ok(!w.includes(banned), `window.js still contains ${banned}`);
    }
});

test('no onboarding wizard; app opens on main view', () => {
    assert.ok(!fs.existsSync(path.join(src, 'components/views/OnboardingView.js')));
    const app = read('components/app/CheatingDaddyApp.js');
    assert.ok(!/onboarding/i.test(app));
    assert.match(app, /this\.currentView = 'main';/);
});

test('renderer has no blur, infinite animations, rAF loops, or overlay gimmicks', () => {
    for (const file of walk(src)) {
        const s = fs.readFileSync(file, 'utf8');
        const rel = path.relative(src, file);
        for (const banned of [
            'backdrop-filter',
            'infinite',
            'requestAnimationFrame',
            'backgroundTransparency',
            'toggleClickThrough',
            'click-through',
            'moveUp',
        ]) {
            assert.ok(!s.includes(banned), `${rel} still contains ${banned}`);
        }
    }
});
