// Streams one prompt from the first model that answers: failover down a list of models, plus a faster model started
// beside a slow one (a hedge). Pure logic with injected I/O.

const HEDGE_MS = 2000; // no visible token after this long: start a second model beside the first
const STALL_MS = 30000; // a stream that sends nothing for this long is dead; without a limit it would block the queue for good
const ANSWER_TIMEOUT_MS = 45000; // nothing to show after this long, over all models: the moment to answer has passed

function chunkText(chunk) {
    const parts = chunk?.candidates?.[0]?.content?.parts;
    if (!Array.isArray(parts)) return typeof chunk?.text === 'string' ? chunk.text : '';
    return parts.map(p => (p.text && !p.thought ? p.text : '')).join('');
}

function errorStatus(e) {
    const s = Number(e?.status ?? e?.code);
    if (Number.isFinite(s) && s >= 100) return s;
    const m = /\b(4\d\d|5\d\d)\b/.exec(e?.message || '');
    return m ? Number(m[1]) : null;
}

function isRetryable(e) {
    const s = errorStatus(e);
    return (
        s === 429 ||
        (s !== null && s >= 500) ||
        /RESOURCE_EXHAUSTED|UNAVAILABLE|INTERNAL|DEADLINE_EXCEEDED|ECONNRESET|ETIMEDOUT|fetch failed/i.test(e?.message || '')
    );
}

// Credential problems fail the same way on every model, so failover would only add latency.
function isAuthError(e) {
    const s = errorStatus(e);
    return s === 401 || s === 403 || /invalid_grant|UNAUTHENTICATED|PERMISSION_DENIED|default credentials/i.test(e?.message || '');
}

// A request that named a context cache was refused because of the cache (expired, deleted, not usable with this model).
// Vertex reports a missing cache as 403 as well, so this is checked before isAuthError.
function isCacheError(e) {
    const s = errorStatus(e);
    return s === 400 || s === 404 || /cached?[ _]?content/i.test(e?.message || '');
}

const timeoutError = () => Object.assign(new Error('The answer model stopped responding'), { stalled: true });

function sleep(ms, signal) {
    return new Promise(resolve => {
        const done = () => {
            clearTimeout(timer);
            signal.removeEventListener('abort', done);
            resolve();
        };
        const timer = setTimeout(done, ms);
        signal.addEventListener('abort', done, { once: true });
    });
}

// Rejects when `promise` takes longer than ms, or as soon as the run is aborted (not every client honours the signal).
function withDeadline(promise, ms, signal) {
    let timer;
    let onAbort;
    const limit = new Promise((_, reject) => {
        timer = setTimeout(() => reject(timeoutError()), ms);
        timer.unref?.();
        onAbort = () => reject(new Error('aborted'));
        if (signal.aborted) onAbort();
        else signal.addEventListener('abort', onAbort, { once: true });
    });
    return Promise.race([promise, limit]).finally(() => {
        clearTimeout(timer);
        signal.removeEventListener('abort', onAbort);
    });
}

// Yields the chunks of generateContentStream; each step has its own deadline.
async function* streamWithDeadline(open, ms, signal) {
    const stream = await withDeadline(open(), ms, signal);
    const iterator = stream[Symbol.asyncIterator]();
    let ended = false;
    try {
        while (true) {
            const { done, value } = await withDeadline(iterator.next(), ms, signal);
            if (done) {
                ended = true;
                return;
            }
            yield value;
        }
    } finally {
        // Not awaited: return() of a stalled generator waits for the very chunk that never comes.
        if (!ended) Promise.resolve(iterator.return?.()).catch(() => {});
    }
}

/**
 * A lane is one model attempt at a time. The first lane walks down `models`; after hedgeMs without a winner a second lane
 * starts with the fastest model not tried yet. Both take their next model from the same pool, so no model is asked twice.
 * A lane wins with its first text that cannot be a silence signal, or by ending cleanly; every other lane is aborted then.
 *
 * opts: { models, hedgeOrder?, buildRequest(model, signal, { useCache }) -> { request, cached }, open(request) -> stream,
 *         signal, isHeld(text), acceptEmpty?, onText(text), onCacheRejected?(model, error),
 *         hedgeMs?, stallMs?, answerTimeoutMs?, retryDelayMs? }
 * Resolves to { text, model, error, raced, cached, firstTokenAt }; `error` is null for a complete answer.
 */
async function raceModels({
    models,
    hedgeOrder = models,
    buildRequest,
    open,
    signal,
    isHeld,
    acceptEmpty = false,
    onText,
    onCacheRejected = () => {},
    hedgeMs = HEDGE_MS,
    stallMs = STALL_MS,
    answerTimeoutMs = ANSWER_TIMEOUT_MS,
    retryDelayMs = 400,
}) {
    const pool = [...models];
    const lanes = [];
    const running = [];
    let winner = null;
    let fatal = null; // ends the race for every lane

    const stopLanes = except => {
        for (const lane of lanes) if (lane !== except) lane.controller.abort();
    };
    const end = error => {
        fatal = error;
        stopLanes();
    };
    const claim = lane => {
        if (!winner) {
            winner = lane;
            clearTimeout(hedgeTimer);
            clearTimeout(answerTimer);
            stopLanes(lane);
        }
        return winner === lane;
    };

    // True when the lane has its result, false when the next model should be tried.
    async function attempt(lane, laneSignal, useCache) {
        const controller = new AbortController(); // ends the request itself when it is given up
        const requestSignal = AbortSignal.any([laneSignal, controller.signal]);
        lane.text = '';
        lane.firstTokenAt = null;
        const { request, cached } = buildRequest(lane.model, requestSignal, { useCache });
        lane.cached = Boolean(cached);
        lane.usedCache = lane.cached;
        try {
            for await (const chunk of streamWithDeadline(() => open(request), stallMs, requestSignal)) {
                if (laneSignal.aborted) return true;
                if (chunk?.usageMetadata?.cachedContentTokenCount > 0) lane.cached = true; // implicit caching counts too
                const t = chunkText(chunk);
                if (!t) continue;
                lane.firstTokenAt ??= Date.now();
                lane.text += t;
                if (winner !== lane && isHeld(lane.text)) continue;
                if (!claim(lane)) return true;
                onText(lane.text);
            }
            if (laneSignal.aborted) return true;
            if (!lane.text.trim() && !acceptEmpty) {
                // A blocked or empty candidate is not an answer: fall through to the next model.
                lane.text = '';
                throw Object.assign(new Error('No answer produced'), { empty: true });
            }
            lane.error = null;
            claim(lane);
            return true;
        } finally {
            controller.abort();
        }
    }

    async function runLane(lane) {
        const laneSignal = AbortSignal.any([signal, lane.controller.signal]);
        for (; lane.model; lane.model = pool.shift()) {
            let useCache = true;
            for (let tries = 1; tries <= 2;) {
                try {
                    await attempt(lane, laneSignal, useCache);
                    return;
                } catch (e) {
                    if (laneSignal.aborted) return;
                    lane.error = e;
                    if (lane.text) return; // text already received: keep it, do not restart the answer
                    if (useCache && lane.usedCache && isCacheError(e)) {
                        onCacheRejected(lane.model, e);
                        useCache = false;
                        continue; // the same request without the cache does not count as a retry
                    }
                    if (isAuthError(e)) return end(e);
                    if (e.stalled || e.empty || !isRetryable(e) || tries === 2) break; // next model
                    tries++;
                    await sleep(retryDelayMs, laneSignal);
                    if (laneSignal.aborted) return;
                }
            }
            if (pool.length) console.warn(`Cascade model ${lane.model} failed, trying next:`, lane.error?.message);
        }
    }

    const startLane = model => {
        const lane = { model, text: '', error: null, cached: false, usedCache: false, firstTokenAt: null, controller: new AbortController() };
        lanes.push(lane);
        running.push(runLane(lane));
    };

    const hedge = () => {
        if (winner || fatal || signal.aborted) return;
        const fastest = hedgeOrder.find(m => pool.includes(m)) ?? pool[0];
        if (fastest) pool.splice(pool.indexOf(fastest), 1);
        startLane(fastest ?? lanes[0].model ?? models[0]); // the same model again only when there is no other
    };
    const hedgeTimer = hedgeMs > 0 && Number.isFinite(hedgeMs) ? setTimeout(hedge, hedgeMs) : null;
    const answerTimer = setTimeout(() => end(timeoutError()), answerTimeoutMs);
    hedgeTimer?.unref?.();
    answerTimer.unref?.();
    try {
        startLane(pool.shift());
        for (let i = 0; i < running.length; i++) await running[i]; // a hedge may be added while waiting
    } finally {
        clearTimeout(hedgeTimer);
        clearTimeout(answerTimer);
        stopLanes();
    }

    const lane = winner ?? lanes[0];
    return {
        text: winner ? winner.text : '',
        model: winner ? winner.model : null,
        error: winner ? winner.error : (fatal ?? lanes.map(l => l.error).find(Boolean) ?? new Error('aborted')),
        raced: lanes.length > 1,
        cached: Boolean(winner?.cached),
        firstTokenAt: lane.firstTokenAt,
    };
}

module.exports = { HEDGE_MS, STALL_MS, ANSWER_TIMEOUT_MS, chunkText, errorStatus, isRetryable, isAuthError, isCacheError, raceModels };
