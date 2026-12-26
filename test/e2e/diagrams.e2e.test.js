// Diagrams, status and latency in the real Electron app: Mermaid is loaded from the app itself, drawn under the real CSP.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { _electron } = require('playwright-core');

const root = path.join(__dirname, '..', '..');
const shots = process.env.WHITSUN_SHOTS; // folder for screenshots, only when looking at the result by hand
let app, page, home;
const errors = [];

const FLOW = `flowchart LR
    user["Shopper (web/app)"] -->|"search: query"| gw["API gateway"]
    subgraph online["Online path"]
        gw --> parse["Query understanding"]
        parse --> lex["BM25 index"]
        parse --> vec["Vector index (HNSW)"]
        lex --> fuse["Rank fusion"]
        vec --> fuse
        fuse --> rank["Learning-to-rank model"]
    end
    subgraph offline["Offline path"]
        logs[("Click logs")] --> feat["Feature jobs"]
        feat --> train["Training"]
        train -->|"weekly: new model"| rank
    end
    rank --> user
    user -.-> logs`;
const SEQUENCE = `sequenceDiagram
    participant C as Client
    participant A as API
    C->>A: POST /orders
    alt in stock
        A-->>C: 201 Created
    else sold out
        A-->>C: 409 Conflict
    end`;
const ER = `erDiagram
    CUSTOMER ||--o{ ORDER : places
    ORDER ||--|{ LINE_ITEM : contains
    ORDER {
        int id PK
        string status
    }`;
const STATE = `stateDiagram-v2
    [*] --> Listening
    Listening --> Thinking: question
    Thinking --> Answering: first words
    Thinking --> Skipped: no answer needed
    Answering --> Listening
    Skipped --> Listening`;
const BROKEN = 'flowchart LR\n    a[API (REST)] --> b[Store]';
const FIXED = 'flowchart LR\n    a["API (REST)"] --> b["Store"]';
const HEADLINE = '**I would split search into an online and an offline path, because they scale differently.**';
const answerWith = (...sources) =>
    `${HEADLINE}\n\n---\n\n- One point, because of a reason.\n\n---\n\n**Example:** A query.\n\n${sources.map(s => `\`\`\`mermaid\n${s}\n\`\`\``).join('\n\n')}`;

const send = (channel, data) =>
    app.evaluate(({ BrowserWindow }, [ch, d]) => BrowserWindow.getAllWindows()[0].webContents.send(ch, d), [channel, data]);
const shot = async name => shots && page.screenshot({ path: path.join(shots, `${name}.png`) });
const showAssistant = () =>
    page.evaluate(() => {
        const el = document.querySelector('cheating-daddy-app');
        Object.assign(el, { responses: [], responseMeta: [], currentResponseIndex: -1, currentView: 'assistant' });
    });

test.before(async () => {
    home = fs.mkdtempSync(path.join(os.tmpdir(), 'whitsun-diagrams-'));
    app = await _electron.launch({
        args: [root],
        cwd: root,
        env: {
            ...process.env,
            HOME: home,
            USERPROFILE: home,
            DISCUSSANT_CONFIG_DIR: path.join(home, 'config'),
            DISCUSSANT_PREP_DIR: path.join(home, 'prep'),
        },
    });
    page = await app.firstWindow();
    page.on('pageerror', e => errors.push(`pageerror: ${e.message}`));
    page.on('console', m => m.type() === 'error' && errors.push(`console: ${m.text()}`));
    await page.waitForSelector('main-view');
    // Answers of the model and the save dialog, replaced in the main process.
    await app.evaluate(({ ipcMain }, fixed) => {
        globalThis.calls = { repair: [], store: [], save: [] };
        for (const ch of ['diagram:repair', 'diagram:store-fix', 'diagram:save']) ipcMain.removeHandler(ch);
        ipcMain.handle('diagram:repair', (e, p) => {
            globalThis.calls.repair.push(p);
            return p.source.includes('REST') ? { success: true, source: fixed } : { success: true, source: 'still ] broken' };
        });
        ipcMain.handle('diagram:store-fix', (e, p) => (globalThis.calls.store.push(p), { success: true }));
        ipcMain.handle('diagram:save', (e, p) => (globalThis.calls.save.push(p), { success: true, data: { canceled: false } }));
    }, FIXED);
});

test.after(async () => {
    if (app) await app.close().catch(() => {});
    if (home) fs.rmSync(home, { recursive: true, force: true });
});

test('status: a spinner while thinking, short texts for skipped and failed turns', async () => {
    await showAssistant();
    const bar = page.locator('assistant-view .status-bar');
    await send('update-status', 'Thinking…');
    await bar.locator('.spinner').waitFor();
    assert.match(await bar.innerText(), /Thinking…/);
    assert.match(await page.locator('assistant-view #responseContainer').innerText(), /Thinking…/);
    await send('update-status', 'Skipped');
    await bar.getByText('Skipped', { exact: true }).waitFor();
    assert.equal(await bar.locator('.spinner').count(), 0);
    await send('update-status', 'Answer error: Vertex AI quota exceeded (429)');
    await bar.getByText('No answer (error)', { exact: true }).waitFor();
    await send('update-status', 'No answer (timeout)');
    await bar.getByText('No answer (timeout)', { exact: true }).waitFor();
});

test('LaTeX in labels (round 4) is drawn as plain text, without asking for a repair', async () => {
    await showAssistant();
    const source = String.raw`flowchart TD
    prob["Estimate $p_i = P(\\text{Examined} \\mid \\text{rank } i)$"] --> weights["Weight $w_i = 1 / p_i$"]
    weights --> loss["Loss $\\mathcal{L}_{\\text{IPS}} = \\frac{1}{N} \\sum \\frac{c_i \\cdot \\ell_i}{p_i}$"]`;
    await send('new-response', answerWith(source));
    const svg = page.locator('assistant-view .diagram-viewport svg');
    await svg.waitFor();
    const text = (await svg.textContent()).replace(/\s+/g, '');
    assert.match(text, /Weightw_i=1\/p_i/);
    assert.match(text, /Examinedgivenranki/);
    assert.doesNotMatch(text, /[$\\]/);
    assert.equal(await app.evaluate(() => globalThis.calls.repair.length), 0);
});

test('a streamed answer shows its headline at once and draws the diagram when its block is complete', async () => {
    await showAssistant();
    const full = answerWith(FLOW);
    await send('new-response', HEADLINE);
    await send('update-status', 'Answering…');
    await page.locator('assistant-view .headline').waitFor();
    await send('update-response', full.slice(0, -40));
    await page.getByText('Drawing the diagram…').waitFor();
    await send('update-response', full);
    const svg = page.locator('assistant-view .diagram-viewport svg');
    await svg.waitFor();
    const labels = await svg.evaluate(el => el.textContent);
    for (const label of ['Shopper (web/app)', 'Vector index (HNSW)', 'Online path', 'weekly: new model']) assert.ok(labels.includes(label), label);
    assert.ok(await page.locator('assistant-view .headline').isVisible());
    const inside = await page.locator('assistant-view .diagram-viewport').evaluate(box => {
        const b = box.getBoundingClientRect();
        const s = box.querySelector('svg').getBoundingClientRect();
        return s.left >= b.left - 1 && s.right <= b.right + 1 && s.top >= b.top - 1 && s.bottom <= b.bottom + 1;
    });
    assert.ok(inside, 'the whole diagram is visible');
    await page.locator('assistant-view .diagram').scrollIntoViewIfNeeded();
    await shot('flow');
});

test('zoom, pan, full size, copy and export', async () => {
    const box = page.locator('assistant-view .diagram-viewport').first();
    const svg = box.locator('svg');
    const width = async () => (await svg.boundingBox()).width;
    const button = name => page.locator('assistant-view .diagram-toolbar').first().getByRole('button', { name });
    const start = await width();
    await button('Zoom in').click();
    assert.ok((await width()) > start * 1.2);
    await button('Reset zoom').click();
    assert.ok(Math.abs((await width()) - start) < 1);
    const area = await box.boundingBox();
    await page.mouse.move(area.x + area.width / 2, area.y + area.height / 2);
    await page.mouse.wheel(0, -300);
    await page.waitForTimeout(100);
    assert.ok((await width()) > start * 1.2, 'mouse wheel zooms');
    const before = await svg.boundingBox();
    await page.mouse.down();
    await page.mouse.move(area.x + area.width / 2 + 60, area.y + area.height / 2 + 20, { steps: 3 });
    await page.mouse.up();
    assert.ok(Math.abs((await svg.boundingBox()).x - before.x - 60) < 2, 'dragging pans');

    await button('Show the diagram full size').click();
    const dialog = page.locator('assistant-view dialog[open]');
    await dialog.locator('svg').waitFor();
    await shot('full');
    const size = await dialog.boundingBox();
    assert.ok(size.width >= (await page.evaluate(() => window.innerWidth)) - 1);
    await page.keyboard.press('Escape');
    await dialog.waitFor({ state: 'detached' });

    await button('Copy the Mermaid source').click();
    await page.locator('assistant-view').getByText('Copied').first().waitFor();
    assert.equal(await app.evaluate(({ clipboard }) => clipboard.readText()), FLOW);

    await button('Save the diagram as SVG').click();
    await button('Save the diagram as PNG').click();
    let saved = [];
    for (let i = 0; i < 50 && saved.length < 2; i++) {
        await page.waitForTimeout(100);
        saved = await app.evaluate(() => globalThis.calls.save);
    }
    const file = format => saved.find(s => s.format === format).data;
    assert.match(file('svg'), /^<svg[^>]*xmlns="http:\/\/www\.w3\.org\/2000\/svg"/);
    assert.ok(
        file('svg')
            .replace(/<[^>]*>/g, '')
            .includes('Rank fusion')
    );
    assert.ok(!file('svg').includes('foreignObject'), 'plain SVG text, so every viewer can show it');
    const png = Buffer.from(file('png'), 'base64');
    assert.equal(png.subarray(1, 4).toString(), 'PNG');
    assert.ok(png.readUInt32BE(16) > 2000, `PNG is ${png.readUInt32BE(16)} px wide`);
    if (shots) (fs.writeFileSync(path.join(shots, 'export.png'), png), fs.writeFileSync(path.join(shots, 'export.svg'), file('svg')));
});

test('sequence, ER and state diagrams are drawn', async () => {
    await showAssistant();
    await send('new-response', answerWith(SEQUENCE, ER, STATE));
    await page.waitForFunction(
        () =>
            document
                .querySelector('cheating-daddy-app')
                .shadowRoot.querySelector('assistant-view')
                .shadowRoot.querySelectorAll('.diagram-viewport svg').length === 3
    );
    for (let i = 0; i < 3; i++) {
        await page.locator('assistant-view .diagram').nth(i).scrollIntoViewIfNeeded();
        await shot(`type-${i}`);
    }
    assert.equal(await page.locator('assistant-view .diagram-note.error').count(), 0);
});

test('a diagram that does not parse is repaired once; one that stays broken shows its source', async () => {
    await showAssistant();
    await send('new-response', answerWith(BROKEN));
    await page.locator('assistant-view .diagram-viewport svg').waitFor();
    const calls = await app.evaluate(() => globalThis.calls);
    assert.equal(calls.repair.length, 1);
    assert.match(calls.repair[0].error, /Parse error|Expecting/);
    assert.deepEqual(calls.store, [{ broken: BROKEN, fixed: FIXED }]);
    assert.ok(
        (await page.evaluate(() => document.querySelector('cheating-daddy-app').responses[0])).includes(FIXED),
        'Copy gives the repaired answer'
    );

    await send('new-response', answerWith('flowchart LR\n  x[[[ -->'));
    await page.getByText('Diagram syntax could not be rendered').waitFor();
    assert.match(await page.locator('assistant-view .diagram pre').innerText(), /x\[\[\[ -->/);
    assert.equal(await page.locator('assistant-view .diagram').getByRole('button', { name: 'Copy the Mermaid source' }).count(), 1);
    assert.equal(await app.evaluate(() => globalThis.calls.repair.length), 2, 'asked once per diagram');
    await shot('failed');
});

test('history draws the diagram and shows the time to the first words', async () => {
    const id = String(Date.now());
    await page.evaluate(
        ([sessionId, answer]) =>
            window.cheatingDaddy.storage.saveSession(sessionId, {
                conversationHistory: [{ timestamp: Date.now(), transcription: 'Draw it?', ai_response: answer, source: 'audio', ttfwMs: 1432 }],
            }),
        [id, answerWith(FLOW)]
    );
    await page.evaluate(() => (document.querySelector('cheating-daddy-app').currentView = 'history'));
    await page.locator('history-view .session-card').first().click();
    await page.locator('history-view .diagram-viewport svg').waitFor();
    assert.match(await page.locator('history-view .message-row.ai .message-meta').innerText(), /1\.4s/);
    await shot('history');
});

test('no page or CSP errors', () => assert.deepEqual(errors, []));
