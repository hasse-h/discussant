// Silence handling: the model answers with NO_RESPONSE_TOKEN when nothing needs answering.
// This module makes sure that token (or leaked meta-commentary like "No response needed")
// never flashes in the UI, never overwrites the previous answer and is never saved to history.

const NO_RESPONSE_TOKEN = '[NO_RESPONSE]';
const META_PREFIX = /^\s*(\(|\*)*\s*(no response( is)? needed|no answer( is)? needed|nothing to answer|the (user|candidate|interviewer|other party) is (asking|speaking|saying|making|just|thanking|greeting)|this is (small talk|filler|a greeting))/i;
const META_SILENT = /(no response( is)? (needed|required)|no answer( is)? (needed|required)|nothing to answer|stay(ing)? silent)/i;
const META_HOLD_CHARS = 240;

function norm(text) {
    return String(text || '').trim();
}

// True when the full text means "stay silent".
function isNoResponse(text) {
    const t = norm(text);
    if (!t) return true;
    const bare = t.replace(/[*\x60\s]/g, '').toUpperCase();
    if (bare.includes('[NO_RESPONSE]') || bare === 'NO_RESPONSE') return true;
    if (META_PREFIX.test(t) && META_SILENT.test(t)) return true;
    return false;
}

// True while a streamed prefix could still turn out to be a silence signal.
function couldBeNoResponse(text) {
    const t = norm(text);
    if (!t) return true;
    const bare = t.replace(/[*\x60\s]/g, '').toUpperCase();
    if (NO_RESPONSE_TOKEN.startsWith(bare) || 'NO_RESPONSE'.startsWith(bare)) return true;
    if (META_PREFIX.test(t) && t.length < META_HOLD_CHARS) return true;
    // Very short starts like "The user", "No resp" are held a moment until they disambiguate.
    if (t.length < 24 && /^(the( (user|candidate|interviewer|other))?|no( (resp|response|answer))?|nothing)\b/i.test(t) && !/[.!?]/.test(t)) return true;
    return false;
}

// Wraps a send(channel, payload) function and gates 'new-response' / 'update-response'
// (payloads are the cumulative answer text). A new answer is only shown once it is clearly
// not a silence signal; until then the previous answer stays on screen.
function createResponseGate(send) {
    let pending = false;
    return function gatedSend(channel, data) {
        if (channel !== 'new-response' && channel !== 'update-response') return send(channel, data);
        if (typeof data !== 'string') return send(channel, data);
        if (channel === 'new-response') pending = true;
        if (!pending) return send(channel, data);
        if (isNoResponse(data) || couldBeNoResponse(data)) return undefined;
        pending = false;
        return send('new-response', data);
    };
}

module.exports = { NO_RESPONSE_TOKEN, isNoResponse, couldBeNoResponse, createResponseGate };
