// Silence handling: the model answers with NO_RESPONSE_TOKEN when nothing needs answering.
// This module makes sure that token (or leaked meta-commentary like "No response needed")
// never flashes in the UI, never overwrites the previous answer and is never saved to history.

const NO_RESPONSE_TOKEN = '[NO_RESPONSE]';
const TOKEN_FORMS = [NO_RESPONSE_TOKEN, '[NO RESPONSE]', 'NO_RESPONSE'];
const TOKEN_LEAD = /^(\[\s*NO[ _]RESPONSE\s*\]|NO_RESPONSE\b)/i;
const TOKEN_TRAILING = /\s*(?:\*{1,2}|\x60)?\[\s*NO[ _]RESPONSE\s*\](?:\*{1,2}|\x60)?\s*$/i;
const META_PREFIX = /^\s*(\(|\*)*\s*(no response( is)? needed|no answer( is)? needed|nothing to answer|the (user|candidate|interviewer|other party) is (asking|speaking|saying|making|just|thanking|greeting)|this is (small talk|filler|a greeting))/i;
// A leaked meta-commentary counts as silence only when one sentence of it says so; "stay silent on salary" inside a real answer does not.
const META_SILENT_SENTENCE =
    /^(?:no response(?: is)? (?:needed|required)|no answer(?: is)? (?:needed|required)|nothing to answer|(?:i(?:'ll| will) )?(?:stay|remain)(?:ing)? silent(?: (?:here|for now|right now|this time))?$)/i;
const META_HOLD_CHARS = 240;

// Every opening META_PREFIX can take, so a streamed prefix of one ("(", "Not", "The user is") is held rather than shown.
const META_STARTS = (() => {
    const subjects = ['user', 'candidate', 'interviewer', 'other party'];
    const verbs = ['asking', 'speaking', 'saying', 'making', 'just', 'thanking', 'greeting'];
    const starts = [
        'no response needed',
        'no response is needed',
        'no answer needed',
        'no answer is needed',
        'nothing to answer',
        'this is small talk',
        'this is filler',
        'this is a greeting',
    ];
    for (const s of subjects) for (const v of verbs) starts.push(`the ${s} is ${v}`);
    return starts;
})();

function norm(text) {
    return String(text || '').trim();
}

function plain(text) {
    return norm(String(text || '').replace(/[*\x60]/g, ''));
}

function hasSilentSentence(text) {
    return text.split(/[.!?;\n]+/).some(s => META_SILENT_SENTENCE.test(s.replace(/^[\s(*\x60-]+/, '').replace(/[)*\x60\s]+$/, '')));
}

// True when the full text means "stay silent". The sentinel counts only at the start; a sentinel after real
// text (or merely mentioned in an answer) does not silence the answer.
function isNoResponse(text) {
    const t = norm(text);
    if (!t) return true;
    if (TOKEN_LEAD.test(plain(t))) return true;
    return META_PREFIX.test(t) && hasSilentSentence(t);
}

// True while a streamed prefix could still turn out to be a silence signal.
function couldBeNoResponse(text) {
    const t = norm(text);
    if (!t) return true;
    const c = plain(t).replace(/\s+/g, ' ').toUpperCase();
    if (!c || TOKEN_FORMS.some(form => form.startsWith(c))) return true;
    if (TOKEN_LEAD.test(c)) return true;
    const rest = t.replace(/^[\s(*\x60]+/, '').toLowerCase().replace(/\s+/g, ' ');
    if (!rest || META_STARTS.some(start => start.startsWith(rest))) return true;
    return META_PREFIX.test(t) && t.length < META_HOLD_CHARS;
}

// A stream that ended in the middle of the sentinel ("[NO_RES") is a cut-off silence signal, not an answer.
function isPartialToken(text) {
    const c = plain(text).replace(/\s+/g, ' ').toUpperCase();
    return Boolean(c) && (c.startsWith('[') || c.includes('_')) && TOKEN_FORMS.some(form => form.startsWith(c));
}

// Drops a sentinel the model appended after a real answer.
function stripNoResponse(text) {
    return String(text || '').replace(TOKEN_TRAILING, '');
}

// What may be stored or remembered: '' for silence, otherwise the answer without a trailing sentinel.
function cleanAnswer(text) {
    if (isNoResponse(text) || isPartialToken(text)) return '';
    return stripNoResponse(text).trim();
}

// Wraps a send(channel, payload) function and gates 'new-response' / 'update-response'
// (payloads are the cumulative answer text). A new answer is only shown once it is clearly
// not a silence signal; until then the previous answer stays on screen. The verdict is re-checked on every
// chunk, so any chunking works: if text that was already shown turns out to be silence, its card is discarded.
// Call gate.flush() when a stream ends so a short answer that was still being held is shown.
function createResponseGate(send) {
    let started = false;
    let released = false; // a card for the current response is on screen
    let lastText = '';

    const show = (channel, text) => send(channel, stripNoResponse(text));

    function gatedSend(channel, data) {
        if (channel !== 'new-response' && channel !== 'update-response') return send(channel, data);
        if (typeof data !== 'string') return send(channel, data);
        if (channel === 'new-response') {
            started = true;
            released = false;
        } else if (!started) {
            return send(channel, data);
        }
        lastText = data;
        // The verdict is derived from the current cumulative text every time, never remembered.
        if (isNoResponse(data)) {
            if (released) {
                released = false;
                send('discard-response', undefined);
            }
            return undefined;
        }
        if (!released) {
            if (couldBeNoResponse(data)) return undefined;
            released = true;
            return show('new-response', data);
        }
        return show('update-response', data);
    }

    gatedSend.flush = () => {
        if (!started || released || !lastText.trim()) return;
        if (isNoResponse(lastText) || isPartialToken(lastText)) return;
        released = true;
        show('new-response', lastText);
    };

    return gatedSend;
}

module.exports = { NO_RESPONSE_TOKEN, isNoResponse, couldBeNoResponse, isPartialToken, stripNoResponse, cleanAnswer, createResponseGate };
