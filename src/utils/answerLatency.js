// How long an answer took, from the timestamps of its turn (ms since epoch, null when it never got that far).
// ttfwMs is what the user feels: from the end of the question (or the arrival of a chat message) to the first word on screen.

const between = (from, to) => (Number.isFinite(from) && Number.isFinite(to) ? Math.max(0, to - from) : null);

function answerLatency(timing, { outcome, model = null, raced = false, hedgeWon = false, speculative = false, cached = false }) {
    const { receivedAt, speechEndAt, requestSentAt, firstTokenAt, firstVisibleAt, doneAt } = timing;
    const askedAt = speechEndAt ?? receivedAt;
    return {
        ttfwMs: between(askedAt, firstVisibleAt),
        requestToFirstTokenMs: between(requestSentAt, firstTokenAt),
        totalMs: between(askedAt, doneAt),
        model,
        outcome, // 'answered' | 'skipped' | 'timeout' | 'error'
        raced,
        hedgeWon, // the answer came from the faster model that was started beside the first one
        speculative,
        cached,
    };
}

module.exports = { answerLatency };
