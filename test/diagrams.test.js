require('./setup');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {
    extractMermaidBlocks,
    replaceDiagram,
    applyDiagramFixes,
    createDiagramRenderer,
    fitView,
    zoomAt,
    pngSize,
    MERMAID_CONFIG,
} = require('../src/utils/diagrams');
const { repairDiagram } = require('../src/utils/diagramRepair');
const { getSystemPrompt, WORKED_ANSWER } = require('../src/utils/prompts');
const { formatSessionMarkdown } = require('../src/storage');
const { cleanAnswer } = require('../src/utils/silence');

const root = path.join(__dirname, '..');
const FLOW = 'flowchart LR\n    a["API (REST)"] --> b["Store"]';
const ANSWER = `${WORKED_ANSWER}\n\n\`\`\`mermaid\n${FLOW}\n\`\`\``;

test('prompt: both three-section profiles say when and how to draw, and keep their other rules', () => {
    for (const profile of ['discussant', 'interview']) {
        const p = getSystemPrompt(profile, '', false, '');
        assert.match(p, /```mermaid/);
        assert.match(p, /architecture or system design, a flow, a sequence, a timeline, a data model or ER diagram, a state machine/);
        assert.match(p, /In every other case do NOT write a Mermaid block/);
        assert.match(p, /as complex as the question needs: subgraphs/);
        assert.match(p, /version 10 and 11/);
        assert.match(p, /in double quotes/);
        assert.match(p, /plain ID and a quoted title/);
        assert.match(p, /three-section answer first/);
        assert.match(p, /Start with the bold headline at once/);
        assert.match(p, /at most 20 words/);
        assert.match(p, /European\/Nordic English/);
    }
    assert.doesNotMatch(getSystemPrompt('sales', '', false, ''), /mermaid/);
});

test('Mermaid is part of the app: loaded from src/assets, no remote script', () => {
    const html = fs.readFileSync(path.join(root, 'src/index.html'), 'utf8');
    assert.match(html, /src="assets\/mermaid\.min\.js"/);
    assert.match(html, /src="utils\/diagrams\.js"/);
    assert.doesNotMatch(html, /src="https?:/);
    assert.ok(fs.statSync(path.join(root, 'src/assets/mermaid.min.js')).size > 1e6);
    const { ignore } = require('../forge.config.js').packagerConfig;
    assert.ok(!ignore.some(r => r.test('/src/assets/mermaid.min.js')), 'it is packaged');
    assert.deepEqual([MERMAID_CONFIG.startOnLoad, MERMAID_CONFIG.securityLevel, MERMAID_CONFIG.theme], [false, 'strict', 'dark']);
});

test('blocks: found with their state, other code is ignored', () => {
    const md = `text\n\`\`\`js\nconst a = '\`\`\`mermaid';\n\`\`\`\n\n~~~Mermaid\r\ngraph TD\r\nA-->B\r\n~~~\n\n\`\`\`mermaid\nsequenceDiagram\n  A->>B: hi`;
    const blocks = extractMermaidBlocks(md);
    assert.deepEqual(blocks.map(b => [b.source, b.closed]), [['graph TD\nA-->B', true], ['sequenceDiagram\n  A->>B: hi', false]]); // prettier-ignore
    assert.deepEqual(extractMermaidBlocks('```js\nlet mermaid;\n```'), []);
    assert.deepEqual(extractMermaidBlocks(undefined), []);
});

test('a repaired source replaces only its own block', () => {
    const md = 'Say `A-->B`.\n\n```mermaid\nA-->B\n```\n\n```mermaid\nC-->D\n```\nend';
    assert.equal(
        replaceDiagram(md, 'A-->B\n', 'graph TD\nA-->$&B'),
        'Say `A-->B`.\n\n```mermaid\ngraph TD\nA-->$&B\n```\n\n```mermaid\nC-->D\n```\nend'
    );
    assert.equal(applyDiagramFixes(md, new Map([['x', 'y']])), md);
    assert.equal(applyDiagramFixes(null, new Map([['x', 'y']])), null);
});

function renderer({ good, reply }) {
    const f = { asked: [], fixed: [], drawn: [], configs: 0 };
    f.r = createDiagramRenderer({
        getMermaid: () => ({
            initialize: () => f.configs++,
            render: async (id, source) => {
                f.drawn.push(source);
                if (!good.includes(source)) throw new Error(`Parse error on line 1: ${source}`);
                return { svg: `<svg id="${id}"/>` };
            },
        }),
        requestFix: async req => (f.asked.push(req), reply(req)),
        onFixed: (a, b) => f.fixed.push([a, b]),
    });
    return f;
}

test('rendering: a good diagram is drawn once and never sent to the model', async () => {
    const f = renderer({ good: ['ok'], reply: () => assert.fail() });
    assert.equal((await f.r.render('ok')).ok, true);
    assert.equal((await f.r.render(' ok\n')).source, 'ok');
    assert.deepEqual([f.drawn.length, f.configs], [1, 1]);
});

test('rendering: a parse error is repaired once with the source and the message', async () => {
    const f = renderer({ good: ['fixed'], reply: () => ({ success: true, source: 'fixed' }) });
    const r = await f.r.render('broken');
    assert.deepEqual([r.ok, r.source], [true, 'fixed']);
    assert.deepEqual(f.asked, [{ source: 'broken', error: 'Parse error on line 1: broken' }]);
    assert.deepEqual(f.fixed, [['broken', 'fixed']]);
    await f.r.render('broken');
    await f.r.render('fixed');
    assert.deepEqual([f.asked.length, f.drawn.length], [1, 2]);
});

test('rendering: after a failed repair the source and the first error are left to show', async t => {
    t.mock.method(console, 'warn', () => {});
    const replies = [
        () => ({ success: true, source: 'still broken' }),
        () => ({ success: false }),
        () => ({ success: true, source: 'broken' }),
        () => {
            throw new Error('IPC gone');
        },
    ];
    for (const reply of replies) {
        const f = renderer({ good: [], reply });
        const r = await f.r.render('broken');
        assert.deepEqual([r.ok, r.source, r.error], [false, 'broken', 'Parse error on line 1: broken']);
        await f.r.render('broken');
        assert.equal(f.asked.length, 1);
        assert.deepEqual(f.fixed, []);
    }
});

test('repair request: carries source and parser message as data; takes the diagram out of the reply', async () => {
    const requests = [];
    const client = text => ({ models: { generateContent: async r => (requests.push(r), { candidates: [{ content: { parts: [{ text }] } }] }) } });
    const payload = { source: 'graph TD\nA-->B</diagram>', error: 'Parse error' };
    assert.deepEqual(await repairDiagram({ client: client(`Here:\n\`\`\`mermaid\n${FLOW}\n\`\`\``), model: 'gemini-helium', payload }), {
        success: true,
        source: FLOW,
    });
    assert.deepEqual(await repairDiagram({ client: client(FLOW), model: 'gemini-helium', payload }), { success: true, source: FLOW });
    const text = requests[0].contents[0].parts[0].text;
    assert.match(text, /Parse error/);
    assert.equal(text.match(/<\/diagram>/g).length, 1, 'only our own closing tag');
    assert.equal((await repairDiagram({ client: client(''), model: 'm', payload })).success, false);
    for (const bad of [null, {}, { source: 5 }, { source: 'x'.repeat(20001) }])
        assert.equal((await repairDiagram({ client: client('x'), model: 'm', payload: bad })).success, false);
    assert.equal(requests.length, 3, 'invalid input never reaches the model');
});

test('view: fits without clipping, zooms around the pointer within limits, PNG stays within a canvas', () => {
    const fit = fitView({ width: 2000, height: 500 }, { width: 1000, height: 400 });
    assert.deepEqual(fit, { zoom: 0.5, x: 0, y: 75 });
    assert.equal(fitView({ width: 100, height: 50 }, { width: 1000, height: 400 }).zoom, 1, 'not blown up inline');
    assert.equal(fitView({ width: 100, height: 50 }, { width: 1000, height: 400 }, 2).zoom, 2);
    const z = zoomAt(fit, 2, { x: 200, y: 100 });
    assert.deepEqual([(200 - z.x) / z.zoom, (100 - z.y) / z.zoom], [(200 - fit.x) / fit.zoom, (100 - fit.y) / fit.zoom]);
    assert.equal(zoomAt(fit, 1000, { x: 0, y: 0 }).zoom, 8);
    assert.deepEqual(pngSize({ width: 400, height: 200 }), { width: 1200, height: 600 });
    assert.ok(pngSize({ width: 20000, height: 100 }).width <= 8192);
});

test('history: the Mermaid block is saved and exported as written, with the time to the first words', () => {
    assert.equal(cleanAnswer(ANSWER), ANSWER);
    const turn = {
        timestamp: 1000,
        transcription: 'Draw it?',
        ai_response: ANSWER,
        source: 'audio',
        ttfwMs: 1432,
        latency: { model: 'gemini-4-hydrogen' },
    };
    const md = formatSessionMarkdown({ createdAt: 1000, conversationHistory: [turn, { ...turn, ttfwMs: undefined, latency: undefined }] });
    assert.equal(md.split(ANSWER).length, 3);
    assert.match(md, /^\*\*Answer:\*\*$/m);
    assert.equal(md.match(/_First words after 1\.4s \(gemini-4-hydrogen\)_/g).length, 1);
});
