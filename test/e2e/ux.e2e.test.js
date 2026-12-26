// Desktop UX E2E: launches the real Electron app via Playwright. Run with `npm run test:ux`.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { _electron } = require('playwright-core');

const root = path.join(__dirname, '..', '..');
const fixtures = ['sample-agenda.txt', 'talking-points.md'].map(f => path.join(__dirname, 'fixtures', f));

let app, page, home;
const errors = [];

test.before(async () => {
    // All config/prep/history paths derive from os.homedir(), so a temp HOME isolates the run.
    home = fs.mkdtempSync(path.join(os.tmpdir(), 'discussant-ux-'));
    app = await _electron.launch({
        args: [root],
        cwd: root,
        env: { ...process.env, HOME: home, USERPROFILE: home, APPDATA: path.join(home, 'AppData', 'Roaming') },
    });
    page = await app.firstWindow();
    page.on('pageerror', e => errors.push(`pageerror: ${e.message}`));
    page.on('console', m => m.type() === 'error' && errors.push(`console: ${m.text()}`));
    await page.waitForSelector('main-view');
});

test.after(async () => {
    if (app) await app.close().catch(() => {});
    if (home) fs.rmSync(home, { recursive: true, force: true });
});

test('opens directly into the main workspace, no onboarding', async () => {
    assert.equal(await page.locator('onboarding-view').count(), 0);
    assert.equal(await page.evaluate(() => document.querySelector('cheating-daddy-app').currentView), 'main');
});

test('window is opaque, not always-on-top, not transparent', async () => {
    const w = await app.evaluate(({ BrowserWindow }) => {
        const win = BrowserWindow.getAllWindows()[0];
        return { onTop: win.isAlwaysOnTop(), bg: win.getBackgroundColor(), opacity: win.getOpacity(), visible: win.isVisible() };
    });
    assert.equal(w.onTop, false);
    assert.equal(w.opacity, 1);
    assert.equal(w.visible, true);
    assert.match(w.bg, /^#(FF)?121212$/i, `background ${w.bg} should be opaque #121212`);
});

test('main workspace renders prep panel, Start Listening and header controls', async () => {
    await page.locator('prep-materials-panel').waitFor();
    await page.getByRole('button', { name: 'Start Listening' }).waitFor();
    assert.equal(await page.locator('.sidebar-brand h1').textContent(), 'Whitsun');
    for (const label of ['Home', 'AI Settings', 'History', 'Settings', 'Help']) {
        assert.ok(await page.locator('.nav-item', { hasText: label }).first().isVisible(), `${label} nav visible`);
    }
    assert.deepEqual(errors, []);
});

test('prep materials: add notes, attach files, remove, clear', async () => {
    const panel = page.locator('prep-materials-panel');
    const notes = panel.getByLabel('Pre-meeting notes');
    await notes.fill('Ask about Q1 budget.');
    await page.waitForTimeout(900); // notes autosave debounce is 600 ms
    assert.match(await panel.locator('.summary').textContent(), /0 files/);

    // Stub the native file picker so the real "Add Files" button attaches fixtures.
    await app.evaluate(({ dialog }, filePaths) => {
        dialog.showOpenDialog = async () => ({ canceled: false, filePaths });
    }, fixtures);
    await panel.getByRole('button', { name: 'Add Files' }).click();
    await panel.locator('.file', { hasText: 'talking-points.md' }).waitFor();
    assert.equal(await panel.locator('.file').count(), 2);
    assert.match(await panel.locator('.summary').textContent(), /2 files/);

    await panel.getByRole('button', { name: 'Remove sample-agenda.txt' }).click();
    await panel.locator('.file', { hasText: 'sample-agenda.txt' }).waitFor({ state: 'detached' });
    assert.equal(await panel.locator('.file').count(), 1);

    await panel.getByRole('button', { name: 'Clear All' }).click();
    await panel.locator('.file').first().waitFor({ state: 'detached' });
    assert.equal(await notes.inputValue(), '');
    assert.match(await panel.locator('.summary').textContent(), /0 files/);
    assert.deepEqual(errors, []);
});

test('AI Settings shows Vertex Frontier Cascade defaults and model options', async () => {
    await page.locator('.nav-item', { hasText: 'AI Settings' }).click();
    const view = page.locator('ai-customize-view');
    await view.locator('.page-title', { hasText: 'AI Settings' }).waitFor();

    const selected = () => view.locator('select.control').evaluateAll(els => els.map(e => e.value));
    const optionValues = () => view.locator('option').evaluateAll(els => els.map(e => e.value));
    let values = await selected();
    for (const v of ['cascade', 'gemini-transcribe-live-1', 'gemini-helium']) assert.ok(values.includes(v), `${v} selected; got ${values}`);
    let options = await optionValues();
    for (const v of ['gemini-4-hydrogen', 'gemini-4-neon']) assert.ok(options.includes(v), `${v} offered`);

    // The native live model list only renders in live mode; check it, then restore cascade.
    const modeSelect = view.locator('select.control', { has: page.locator('option[value="cascade"]') });
    await modeSelect.selectOption('live');
    await view.locator('option[value="gemini-3.8-live"]').waitFor({ state: 'attached' });
    await modeSelect.selectOption('cascade');
    await view.locator('option[value="gemini-helium"]').waitFor({ state: 'attached' });
    values = await selected();
    assert.ok(values.includes('cascade') && values.includes('gemini-helium'));

    const detect = view.getByRole('button', { name: 'Auto-detect from gcloud' });
    await detect.click();
    await detect.waitFor({ timeout: 30_000 }); // label returns once the call settles
    const check = view.getByRole('button', { name: 'Check Connection / Auth' });
    await check.click();
    await check.waitFor({ timeout: 30_000 });
    const status = view.locator('.auth-status');
    await status.filter({ hasNotText: 'Connection not checked yet' }).waitFor({ timeout: 30_000 });
    console.log('  auth status:', (await status.textContent()).trim());
    assert.deepEqual(errors, []);
});

test('renderer is sandboxed and isolated; preload exposes only an allowlisted bridge', async () => {
    const prefs = await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.getLastWebPreferences());
    assert.equal(prefs.contextIsolation, true);
    assert.equal(prefs.nodeIntegration, false);
    assert.equal(prefs.sandbox, true);

    const r = await page.evaluate(async () => {
        let blocked = 'allowed';
        try {
            await window.electronAPI.invoke('storage:get-api-key');
        } catch (e) {
            blocked = e.message;
        }
        const external = await window.electronAPI.invoke('open-external', 'file:///etc/passwd');
        return { require: typeof window.require, process: typeof window.process, api: Object.keys(window.electronAPI).sort(), blocked, external };
    });
    assert.equal(r.require, 'undefined');
    assert.equal(r.process, 'undefined');
    assert.deepEqual(r.api, ['getPathForFile', 'invoke', 'on', 'platform', 'removeListener', 'send']);
    assert.match(r.blocked, /not allowed/);
    assert.equal(r.external.success, false);
    assert.deepEqual(errors, []);
});

test('shortcuts are window-scoped: nothing registered system-wide', async () => {
    const registered = await app.evaluate(({ globalShortcut }) =>
        ['CommandOrControl+Enter', 'CommandOrControl+[', 'CommandOrControl+]', 'CommandOrControl+Shift+E', 'CommandOrControl+Shift+Up'].filter(a =>
            globalShortcut.isRegistered(a)
        )
    );
    assert.deepEqual(registered, []);
});

test('emergency erase asks for confirmation; cancelling keeps data and the app', async () => {
    await app.evaluate(({ dialog }) => {
        globalThis.__eraseDialogs = 0;
        dialog.showMessageBox = async () => {
            globalThis.__eraseDialogs++;
            return { response: 0 }; // Cancel
        };
    });
    await page.evaluate(() => window.cheatingDaddy.storage.updatePreference('fontSize', 21));
    await app.evaluate(({ BrowserWindow }) => {
        const wc = BrowserWindow.getAllWindows()[0].webContents;
        wc.focus();
        const modifiers = process.platform === 'darwin' ? ['meta', 'shift'] : ['control', 'shift'];
        wc.sendInputEvent({ type: 'keyDown', keyCode: 'E', modifiers });
        wc.sendInputEvent({ type: 'keyUp', keyCode: 'E', modifiers });
    });
    await new Promise(r => setTimeout(r, 300));
    assert.equal(await app.evaluate(() => globalThis.__eraseDialogs), 1);
    assert.equal(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length), 1);
    assert.equal((await page.evaluate(() => window.cheatingDaddy.storage.getPreferences())).fontSize, 21);
});

const LONG_ANSWER = [
    '**I would use a doubly robust estimator, because it stays correct when one of its two models is wrong.** It costs little extra.',
    '---',
    ...Array.from({ length: 30 }, (_, n) => `- Point ${n + 1} is here because the answer has to be longer than the window.`),
    '',
    '---',
    '',
    '**Example:** last line.',
].join('\n\n');
const toRenderer = (channel, data) =>
    app.evaluate(({ BrowserWindow }, [ch, d]) => BrowserWindow.getAllWindows()[0].webContents.send(ch, d), [channel, data]);
const showView = view =>
    page.evaluate(v => {
        const appEl = document.querySelector('cheating-daddy-app');
        appEl.currentView = v;
        appEl.requestUpdate();
    }, view);

test('F2: a new answer starts at the top, the headline stays pinned and the question takes at most 2 lines', async () => {
    await showView('assistant');
    const view = page.locator('assistant-view');
    const box = view.locator('#responseContainer');
    await toRenderer('transcript-update', { text: 'A very long question that goes on. '.repeat(30), final: true });
    await toRenderer('question-meta', { source: 'audio', sender: '', question: 'A very long question that goes on. '.repeat(30) });
    await toRenderer('new-response', LONG_ANSWER.slice(0, 400));
    await toRenderer('update-response', LONG_ANSWER);
    await view.getByText('last line.').waitFor({ state: 'attached' });
    const top = () => box.evaluate(el => el.scrollTop);
    assert.equal(await top(), 0, 'streaming does not scroll');

    const headline = view.locator('.headline');
    assert.match(await headline.textContent(), /^I would use .* is wrong\.$/, 'only the bold sentence is pinned');
    await box.evaluate(el => el.scrollTo({ top: 600, behavior: 'instant' }));
    assert.ok((await top()) > 500);
    const gap = await box.evaluate(el => el.querySelector('.headline').getBoundingClientRect().top - el.getBoundingClientRect().top);
    assert.ok(Math.abs(gap) < 2, `headline is ${gap}px from the top after scrolling`);
    await toRenderer('update-response', `${LONG_ANSWER} More.`);
    await view.getByText('More.').waitFor({ state: 'attached' });
    assert.ok((await top()) > 500, 'an update does not move the reader');

    const lines = await view.locator('.question-text').evaluate(el => el.clientHeight / parseFloat(getComputedStyle(el).lineHeight));
    assert.ok(lines > 1.5 && lines < 2.2, `question uses ${lines} lines`);

    await toRenderer('new-response', LONG_ANSWER);
    await view.getByText('2/2').waitFor();
    assert.equal(await top(), 0);

    await toRenderer('new-response', '**Yes**, because all of it fits in memory.\n\n---\n\n- One point');
    await view.getByText('3/3').waitFor();
    assert.equal((await headline.textContent()).trim(), 'Yes, because all of it fits in memory.', 'a sentence that starts bold is not torn apart');
    assert.deepEqual(errors, []);
});

test('F1: lost audio replaces "Listening" with a red "No audio"; the level meter follows the input', async () => {
    const view = page.locator('assistant-view');
    await toRenderer('update-status', 'Listening...');
    await toRenderer('audio-status', { state: 'ok', level: 0.6, reason: '' });
    await view.locator('.status-bar', { hasText: 'Listening' }).waitFor();
    assert.equal(await view.getByRole('meter').getAttribute('aria-valuenow'), '60');

    await toRenderer('audio-status', { state: 'lost', level: 0, reason: 'Audio helper stopped (exit code 1)' });
    const label = view.locator('.no-audio');
    await label.waitFor();
    assert.equal(await label.textContent(), 'No audio');
    assert.equal(await label.evaluate(el => getComputedStyle(el).color), 'rgb(239, 68, 68)');
    assert.equal(await page.locator('.live-bar .no-audio').textContent(), 'No audio');
    assert.equal(await page.getByText('Listening...').count(), 0);

    await toRenderer('audio-status', { state: 'paused', level: 0, reason: 'Paused, screen locked' });
    await view.locator('.status-bar', { hasText: 'Paused, screen locked' }).waitFor();
    assert.equal(await label.count(), 0, 'a locked screen is not an error');
    assert.equal(await page.locator('.live-bar', { hasText: 'Paused, screen locked' }).count(), 1);

    await toRenderer('audio-status', { state: 'ok', level: 0.3, reason: '' });
    await view.locator('.status-bar', { hasText: 'Listening' }).waitFor();
    await toRenderer('audio-status', { state: 'idle', level: 0, reason: '' });
    await showView('main');
    assert.deepEqual(errors, []);
});

test('model output is sanitized before rendering (XSS)', async () => {
    const errorsBefore = errors.length;
    await page.evaluate(() => {
        const appEl = document.querySelector('cheating-daddy-app');
        appEl.currentView = 'assistant';
        appEl.requestUpdate();
    });
    const payload =
        '**hi** <img src="data:image/gif;base64,R0lGODlhAQABAAAAACw=" onerror="window.__xss=1"> <svg onload="window.__xss=2"></svg>' +
        '<script>window.__xss=3</script> [click](javascript:window.__xss=4)';
    await app.evaluate(({ BrowserWindow }, p) => BrowserWindow.getAllWindows()[0].webContents.send('new-response', p), payload);
    const responseHtml = () =>
        page.evaluate(
            () =>
                document
                    .querySelector('cheating-daddy-app')
                    .shadowRoot.querySelector('assistant-view')
                    ?.shadowRoot?.querySelector('#responseContainer')?.innerHTML || ''
        );
    let html = '';
    for (let i = 0; i < 50 && !html.includes('hi'); i++) {
        await new Promise(r => setTimeout(r, 100));
        html = await responseHtml();
    }
    await new Promise(r => setTimeout(r, 200));
    assert.equal(await page.evaluate(() => window.__xss), undefined);
    assert.ok(html.includes('<strong>'), 'markdown still rendered');
    for (const bad of ['onerror', 'onload', '<script', 'javascript:']) assert.ok(!html.includes(bad), `${bad} survived: ${html}`);
    await page.evaluate(() => {
        const appEl = document.querySelector('cheating-daddy-app');
        appEl.currentView = 'main';
        appEl.requestUpdate();
    });
    // DOMPurify parses the payload in an inert document; Chromium still reports the (blocked) inline handlers there.
    const newErrors = errors.splice(errorsBefore);
    for (const e of newErrors) assert.match(e, /Executing inline event handler violates the following Content Security Policy/);
    assert.deepEqual(errors, []);
});

test('a failed Vertex preflight shows an actionable error on the main view and starts no capture', async () => {
    // Temp HOME has no gcloud project or ADC, so the preflight fails before any socket or SystemAudioDump starts.
    await page.locator('.nav-item', { hasText: 'Home' }).click();
    await page.getByRole('button', { name: 'Start Listening' }).click();
    const alert = page.locator('main-view .start-error');
    await alert.waitFor({ timeout: 30000 });
    const text = await alert.textContent();
    assert.match(text, /project|credentials|Vertex AI/i);
    assert.doesNotMatch(text, /API key/i);
    assert.equal(await page.evaluate(() => document.querySelector('cheating-daddy-app').currentView), 'main');
    assert.deepEqual(errors, []);
});

test('navigates back to main workspace and closes cleanly', async () => {
    await page.locator('.nav-item', { hasText: 'Home' }).click();
    await page.getByRole('button', { name: 'Start Listening' }).waitFor();
    await page.locator('prep-materials-panel').waitFor();
    assert.deepEqual(errors, []);

    const closed = page.waitForEvent('close');
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].close());
    await closed;
    assert.equal(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length), 0);
});
