const DEFAULT_SELF_NAMES = ['you', 'me', 'hasse', 'hasse hallström'];

// "23:55", "11:55 PM" and the Nordic "23.55".
const CLOCK = '(?:[01]?\\d|2[0-3])[:.][0-5]\\d(?:\\s?[AP]\\.?M\\.?)?';
const TIME_ONLY_RE = new RegExp(`^((?:(?:today|yesterday)\\s+)?${CLOCK})$`, 'i');
const SENDER_TIME_RE = new RegExp(`^(.+?)\\s*[•·|]\\s*((?:(?:today|yesterday)\\s+)?${CLOCK})$`, 'i');
// OCR often reads the sender and the time as one line. Every word must look like a name, so "Meet at 10:30" stays a message.
const OCR_SENDER_TIME_RE = new RegExp(
    `^(\\p{Lu}[\\p{L}\\p{M}.'’-]*(?:\\s+[\\p{Lu}(][\\p{L}\\p{M}.'’()-]*){0,3})\\s+(${CLOCK.replace('[AP]', '[APap]').replace('?M', '?[Mm]')})$`,
    'u'
);
// A message does not name its sender; a name may end in an initial or "Jr.", but not like a sentence.
const NAME_WITH_DOT_RE = /\s(?:\p{L}|Jr|Sr)\.$/u;
const COLON_MSG_RE = /^([A-Za-zÀ-ÖØ-öø-ÿ][A-Za-zÀ-ÖØ-öø-ÿ0-9 .'-]{0,40}):\s+(.+)$/;

// Labels of the chat panel itself. They sit next to messages in the accessibility tree and are never messages.
const PANEL_TEXT_RE =
    /^(?:in-call messages|chat messages|meeting chat|chat|send (?:a )?message(?: to everyone)?|type a (?:new )?message|let (?:participants|everyone) send messages|(?:continuous chat is|messages can only be seen|messages won't be saved|you can pin a message|unless they're pinned).*)$/i;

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

// Minutes since midnight for a message time, or null when it is missing, unreadable or from another day.
function parseClockMinutes(time) {
    const m = /^(?:today\s+)?(\d{1,2})[:.](\d{2})(?:\s?([AP])\.?M\.?)?$/i.exec(norm(time));
    if (!m) return null;
    let hours = Number(m[1]);
    if (m[3]) hours = (hours % 12) + (m[3].toUpperCase() === 'P' ? 12 : 0);
    return hours * 60 + Number(m[2]);
}

function looksLikeSender(line) {
    return line.length <= 60 && (!/[?!.]$/.test(line) || NAME_WITH_DOT_RE.test(line));
}

// Turns the text of a chat panel, in reading order, into messages. Text without a sender is page furniture and is dropped.
function parseLines(lines, { platform = 'meet', app = '', ocr = false } = {}) {
    if (!Array.isArray(lines) || lines.length === 0) return [];
    const cleaned = lines.map(l => norm(l)).filter(l => l && !PANEL_TEXT_RE.test(l));
    const results = [];

    let currentSender = '';
    let currentTime = '';

    for (let i = 0; i < cleaned.length; i++) {
        const line = cleaned[i];

        const senderTimeMatch = line.match(SENDER_TIME_RE) || (ocr && line.match(OCR_SENDER_TIME_RE));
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
        if (i + 1 < cleaned.length && TIME_ONLY_RE.test(cleaned[i + 1]) && looksLikeSender(line)) {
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

        if (!currentSender) continue;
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
            out.push(...parseLines(item.lines, { ...defaults, ocr: item.source === 'ocr' }));
        }
    }
    return out.filter(m => m.text.length > 0);
}

// Remembers what was already handled. Both maps are bounded: the least recently seen message goes first, and a message
// that is still on screen counts as seen on every poll, so it is never forgotten and answered twice.
function createDeduplicator({ fuzzyWindowMs = 60000, maxEntries = 10000 } = {}) {
    const seenExact = new Map();
    const seenBySenderText = new Map();

    function touch(map, key, value) {
        map.delete(key);
        map.set(key, value);
        if (map.size > maxEntries) map.delete(map.keys().next().value);
    }

    // Letters and digits only, so OCR reading a comma differently does not make a new message. Emoji-only text is kept as is.
    function textKey(text) {
        const t = norm(text).toLowerCase();
        return t.replace(/[^\p{L}\p{N}]+/gu, ' ').trim() || t;
    }

    function fuzzyKey(m) {
        return `${norm(m.sender).toLowerCase()}|${textKey(m.text)}`;
    }

    function exactKey(m) {
        return `${fuzzyKey(m)}|${norm(m.time).toLowerCase()}`;
    }

    function isDuplicate(msg, now = Date.now()) {
        const ek = exactKey(msg);
        const fk = fuzzyKey(msg);
        const prev = seenBySenderText.get(fk);
        if (seenExact.has(ek)) {
            touch(seenExact, ek, true);
            if (prev !== undefined) touch(seenBySenderText, fk, prev);
            return true;
        }
        return prev !== undefined && (!norm(msg.time) || now - prev < fuzzyWindowMs);
    }

    function markSeen(msg, now = Date.now()) {
        touch(seenExact, exactKey(msg), true);
        touch(seenBySenderText, fuzzyKey(msg), now);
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
        size: () => seenExact.size,
    };
}

module.exports = {
    DEFAULT_SELF_NAMES,
    isSelfSender,
    normalizeMessage,
    parseClockMinutes,
    parseLines,
    parseReaderOutput,
    createDeduplicator,
};
