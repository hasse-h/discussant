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
    assert.equal(await page.locator('.sidebar-brand h1').textContent(), 'Discussant');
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
    for (const v of ['vertex', 'cascade', 'gemini-transcribe-live-1', 'gemini-helium']) assert.ok(values.includes(v), `${v} selected; got ${values}`);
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
