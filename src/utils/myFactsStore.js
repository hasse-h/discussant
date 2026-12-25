// The "My Facts" section on the main page: facts the user writes about himself, one per line, plus the list of
// auto-extracted facts he dismissed. Stored in its own JSON file in discussant-config.
const fs = require('fs');
const path = require('path');
// Loaded on use: prepMaterials requires this module.
const getPrepDir = () => require('./prepMaterials').getPrepDir();
const { extractFacts, MAX_FACTS, MAX_FACTS_CHARS, MAX_FACT_CHARS } = require('./myFacts');

const MAX_OWN_CHARS = 20000;
const MAX_DISMISSED = 500;
const OWN_SOURCE = 'My Facts';

function getMyFactsPath() {
    return path.join(getPrepDir(), 'my-facts.json');
}

function readMyFacts() {
    try {
        const data = JSON.parse(fs.readFileSync(getMyFactsPath(), 'utf8'));
        return {
            text: typeof data.text === 'string' ? data.text : '',
            dismissed: Array.isArray(data.dismissed) ? data.dismissed.filter(d => typeof d === 'string') : [],
        };
    } catch {
        return { text: '', dismissed: [] };
    }
}

function writeMyFacts(data) {
    const file = getMyFactsPath();
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf8');
    fs.renameSync(tmp, file);
}

let lock = Promise.resolve();
function withLock(fn) {
    const run = lock.then(fn);
    lock = run.catch(() => {});
    return run;
}

const keyOf = text => text.toLowerCase().replace(/\s+/g, ' ').trim();

// One fact per line; a leading bullet or number is dropped.
function parseOwnFacts(text) {
    return String(text || '')
        .split('\n')
        .map(l => l.replace(/^\s*(?:[-*•]|\d+[.)])\s+/, '').replace(/\s+/g, ' ').trim())
        .filter(Boolean);
}

// own: hand-written facts, always first and always included. extracted: from prep files and transcripts, in their
// existing order, without dismissed ones and without ones already written by hand. Extracted facts fill what is left
// of the existing limits (MAX_FACTS facts, MAX_FACTS_CHARS characters).
function assembleFacts(ownLines, extracted, dismissed = []) {
    const gone = new Set(dismissed.map(keyOf));
    const seen = new Set();
    const own = [];
    for (const line of ownLines) {
        const text = line.length > MAX_FACT_CHARS ? `${line.slice(0, MAX_FACT_CHARS - 1).trimEnd()}…` : line;
        if (seen.has(keyOf(text))) continue;
        seen.add(keyOf(text));
        own.push({ text, source: OWN_SOURCE, own: true, included: true });
    }
    let count = own.length;
    let chars = own.reduce((n, f) => n + f.text.length, 0);
    const auto = [];
    for (const fact of extracted) {
        const key = keyOf(fact.text);
        if (seen.has(key) || gone.has(key)) continue;
        seen.add(key);
        const included = count < MAX_FACTS && chars + fact.text.length <= MAX_FACTS_CHARS;
        if (included) {
            count++;
            chars += fact.text.length;
        }
        auto.push({ text: fact.text, source: fact.source, own: false, included });
    }
    return { own, extracted: auto, included: [...own, ...auto.filter(f => f.included)], count, chars };
}

// items: prep materials as passed to extractFacts.
function buildFacts(items) {
    const stored = readMyFacts();
    return { stored, ...assembleFacts(parseOwnFacts(stored.text), extractFacts(items), stored.dismissed) };
}

function getMyFactsState(items) {
    const { stored, own, extracted, count, chars } = buildFacts(items);
    return {
        text: stored.text,
        own,
        extracted,
        dismissedCount: stored.dismissed.length,
        count,
        chars,
        maxFacts: MAX_FACTS,
        maxChars: MAX_FACTS_CHARS,
    };
}

function setMyFactsText(text) {
    return withLock(() => {
        const stored = readMyFacts();
        stored.text = String(text ?? '').slice(0, MAX_OWN_CHARS);
        writeMyFacts(stored);
    });
}

function dismissExtractedFact(text) {
    return withLock(() => {
        const stored = readMyFacts();
        const key = keyOf(String(text));
        if (key && !stored.dismissed.some(d => keyOf(d) === key)) stored.dismissed = [...stored.dismissed, String(text)].slice(-MAX_DISMISSED);
        writeMyFacts(stored);
    });
}

function restoreDismissedFacts() {
    return withLock(() => {
        const stored = readMyFacts();
        stored.dismissed = [];
        writeMyFacts(stored);
    });
}

// "Keep": the extracted fact moves into the user's own list, at the end.
function keepExtractedFact(text) {
    return withLock(() => {
        const stored = readMyFacts();
        const fact = String(text ?? '').replace(/\s+/g, ' ').trim();
        if (!fact) return;
        const lines = parseOwnFacts(stored.text);
        if (lines.some(l => keyOf(l) === keyOf(fact))) return;
        const base = stored.text.replace(/\s+$/, '');
        stored.text = `${base ? `${base}\n` : ''}${fact}`.slice(0, MAX_OWN_CHARS);
        writeMyFacts(stored);
    });
}

module.exports = {
    MAX_OWN_CHARS,
    OWN_SOURCE,
    getMyFactsPath,
    readMyFacts,
    parseOwnFacts,
    assembleFacts,
    buildFacts,
    getMyFactsState,
    setMyFactsText,
    dismissExtractedFact,
    restoreDismissedFacts,
    keepExtractedFact,
};
