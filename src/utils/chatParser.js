const DEFAULT_SELF_NAMES = ['you', 'me', 'hasse', 'hasse hallström'];

const TIME_ONLY_RE = /^(?:(?:today|yesterday)\s+)?(\d{1,2}:\d{2}(?:\s?[AP]M)?)$/i;
const SENDER_TIME_RE = /^(.+?)\s*[•·|]\s*((?:(?:today|yesterday)\s+)?\d{1,2}:\d{2}(?:\s?[AP]M)?)$/i;
const COLON_MSG_RE = /^([A-Za-zÀ-ÖØ-öø-ÿ][A-Za-zÀ-ÖØ-öø-ÿ0-9 .'-]{0,40}):\s+(.+)$/;

function norm(s) {
    return String(s || '')
        .replace(/\s+/g, ' ')
        .trim();
}

function isSelfSender(sender, extraSelfNames = []) {
    const s = norm(sender).toLowerCase();
    if (!s) return false;
    const all = DEFAULT_SELF_NAMES.concat(Array.isArray(extraSelfNames) ? extraSelfNames : []);
    return all.some(name => norm(name).toLowerCase() === s);
}

function normalizeMessage(msg, defaults = {}) {
    return {
        sender: norm(msg?.sender || defaults.sender || ''),
        text: norm(msg?.text || ''),
        time: norm(msg?.time || defaults.time || ''),
        platform: norm(msg?.platform || defaults.platform || 'meet').toLowerCase(),
        app: norm(msg?.app || defaults.app || ''),
    };
}

function parseLines(lines, { platform = 'meet', app = '' } = {}) {
    if (!Array.isArray(lines) || lines.length === 0) return [];
    const cleaned = lines.map(l => norm(l)).filter(Boolean);
    const results = [];

    let currentSender = '';
    let currentTime = '';

    for (let i = 0; i < cleaned.length; i++) {
        const line = cleaned[i];

        const senderTimeMatch = line.match(SENDER_TIME_RE);
        if (senderTimeMatch) {
            currentSender = norm(senderTimeMatch[1]);
            currentTime = norm(senderTimeMatch[2]);
            continue;
        }

        const timeMatch = line.match(TIME_ONLY_RE);
        if (timeMatch) {
            currentTime = norm(timeMatch[1]);
            continue;
        }

        // Lookahead: if next line is a timestamp, this line is likely the sender name.
        if (i + 1 < cleaned.length && TIME_ONLY_RE.test(cleaned[i + 1]) && line.length <= 60 && !/[?!.]$/.test(line)) {
            currentSender = line;
            continue;
        }

        const colonMatch = line.match(COLON_MSG_RE);
        if (colonMatch && !currentSender) {
            results.push(
                normalizeMessage(
                    {
                        sender: colonMatch[1],
                        text: colonMatch[2],
                        time: currentTime,
                        platform,
                        app,
                    },
                    { platform, app }
                )
            );
            continue;
        }

        results.push(
            normalizeMessage(
                {
                    sender: currentSender,
                    text: line,
                    time: currentTime,
                    platform,
                    app,
                },
                { platform, app }
            )
        );
    }

    return results.filter(m => m.text.length > 0);
}

function parseReaderOutput(payload) {
    if (!payload || !Array.isArray(payload.messages)) return [];
    const out = [];
    for (const item of payload.messages) {
        if (!item) continue;
        const defaults = {
            platform: item.platform || 'meet',
            app: item.app || '',
        };
        if (norm(item.text)) {
            out.push(normalizeMessage(item, defaults));
        } else if (Array.isArray(item.lines) && item.lines.length > 0) {
            out.push(...parseLines(item.lines, defaults));
        }
    }
    return out.filter(m => m.text.length > 0);
}

function createDeduplicator({ fuzzyWindowMs = 60000 } = {}) {
    const seenExact = new Set();
    const seenBySenderText = new Map();

    function exactKey(m) {
        return `${norm(m.sender).toLowerCase()}|${norm(m.text).toLowerCase()}|${norm(m.time).toLowerCase()}`;
    }

    function fuzzyKey(m) {
        return `${norm(m.sender).toLowerCase()}|${norm(m.text).toLowerCase()}`;
    }

    function isDuplicate(msg, now = Date.now()) {
        const ek = exactKey(msg);
        if (seenExact.has(ek)) return true;

        const fk = fuzzyKey(msg);
        const prev = seenBySenderText.get(fk);
        if (prev !== undefined) {
            if (!norm(msg.time) || now - prev < fuzzyWindowMs) {
                return true;
            }
        }
        return false;
    }

    function markSeen(msg, now = Date.now()) {
        seenExact.add(exactKey(msg));
        seenBySenderText.set(fuzzyKey(msg), now);
    }

    function seed(messages, now = Date.now()) {
        for (const msg of messages) {
            if (norm(msg?.text)) markSeen(msg, now);
        }
    }

    function filterNew(messages, { selfNames = [], now = Date.now() } = {}) {
        const fresh = [];
        for (const msg of messages) {
            if (!norm(msg?.text)) continue;
            if (isSelfSender(msg.sender, selfNames)) {
                markSeen(msg, now);
                continue;
            }
            if (isDuplicate(msg, now)) continue;
            markSeen(msg, now);
            fresh.push(msg);
        }
        return fresh;
    }

    function clear() {
        seenExact.clear();
        seenBySenderText.clear();
    }

    return {
        isDuplicate,
        markSeen,
        seed,
        filterNew,
        clear,
    };
}

module.exports = {
    DEFAULT_SELF_NAMES,
    isSelfSender,
    normalizeMessage,
    parseLines,
    parseReaderOutput,
    createDeduplicator,
};
