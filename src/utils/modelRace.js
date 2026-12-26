// Streams one prompt from the first model that answers: failover down a list of models, plus a faster model started
// beside a slow one (a hedge). Pure logic with injected I/O.

const HEDGE_MS = 2000; // no visible token after this long: start a second model beside the first
const HEAVY_HEDGE_MS = 1200; // the same for a question the first model will think about for long
const HEDGE_ESCALATE_MS = 1000; // the backup shows nothing for this long either: start one more small model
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

// This model cannot be used here at all: unknown, not offered in this location, or not enabled for this project.
const isModelUnavailable = e => [400, 403, 404].includes(errorStatus(e));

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
 * starts with the fastest model not tried yet: `fastModels` first, which only ever stand in for a slow model, then the
 * rest of the pool in hedgeOrder. Both lanes share the pool, so no model is asked twice.
 * A lane wins with its first text that cannot be a silence signal, or by ending cleanly; every other lane is aborted then.
 * Silence from a fast model does not win: whether to answer is up to the chosen model, unless that one fails.
 * When the backup is silent or slow as well (HEDGE_ESCALATE_MS), one more fast model gets a lane of its own.
 * The text of a backup is kept back, not shown, while the first lane is still working and
 *   - primaryDecides is set: the turn may need no answer, and small models answer small talk; or
 *   - holdHedgeMs since the start have not passed: the better model gets that long to come first.
 *
 * opts: { models, hedgeOrder?, fastModels?, attempts?, buildRequest(model, signal, { useCache, hedge }) -> { request, cached },
 *         open(request) -> stream, signal, isHeld(text), acceptEmpty?, onText(text), onCacheRejected?(model, error),
 *         onFastUnavailable?(model), onHedgeSilence?(), primaryDecides?, holdHedgeMs?, hedgeMs?, escalateMs?, stallMs?, answerTimeoutMs?, retryDelayMs? }
 * Resolves to { text, model, error, raced, hedgeWon, cached, firstTokenAt }; `error` is null for a complete answer.
 * `attempts` is filled as models are asked: { model, hedge, startedMs, firstTokenMs?, visibleMs?, endedMs?, silent?, error? },
 * all times since the start of the race. visibleMs is the first text that could be shown, whether or not it was.
 */
async function raceModels({
    models,
    hedgeOrder = models,
    fastModels = [],
    attempts = [],
    buildRequest,
    open,
    signal,
    isHeld,
    acceptEmpty = false,
    onText,
    onCacheRejected = () => {},
    onFastUnavailable = () => {},
    onHedgeSilence = () => {},
    primaryDecides = false,
    holdHedgeMs = 0,
    hedgeMs = HEDGE_MS,
    escalateMs = HEDGE_ESCALATE_MS,
    stallMs = STALL_MS,
    answerTimeoutMs = ANSWER_TIMEOUT_MS,
    retryDelayMs = 400,
}) {
    const pool = [...models];
    const fast = fastModels.filter(m => m !== models[0]);
    const startedAt = Date.now();
    const lanes = [];
    const running = [];
    let winner = null;
    let fatal = null; // ends the race for every lane
    let primaryDone = false; // the first lane has run out of models
    let escalated = false;
    const sinceStart = () => Date.now() - startedAt;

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
            clearTimers();
            stopLanes(lane);
        }
        return winner === lane;
    };
    const mayWin = lane => !lane.hedge || primaryDone || (!primaryDecides && sinceStart() >= holdHedgeMs);
    const hasVisibleText = lane => !lane.error && !isHeld(lane.text);
    // Shows the text of a backup that was kept back, once nothing stands in its way any more.
    const releaseHeld = () => {
        if (winner || fatal || signal.aborted) return;
        const lane = lanes.find(l => l.hedge && hasVisibleText(l) && mayWin(l));
        if (lane && claim(lane)) onText(lane.text);
    };

    // True when the lane has its result, false when the next model should be tried.
    async function attempt(lane, laneSignal, useCache, attempted) {
        const controller = new AbortController(); // ends the request itself when it is given up
        const requestSignal = AbortSignal.any([laneSignal, controller.signal]);
        lane.text = '';
        lane.firstTokenAt = null;
        const { request, cached } = buildRequest(lane.model, requestSignal, { useCache, hedge: lane.hedge });
        lane.cached = Boolean(cached);
        lane.usedCache = lane.cached;
        try {
            for await (const chunk of streamWithDeadline(() => open(request), stallMs, requestSignal)) {
                if (laneSignal.aborted) return true;
                if (chunk?.usageMetadata?.cachedContentTokenCount > 0) lane.cached = true; // implicit caching counts too
                const t = chunkText(chunk);
                if (!t) continue;
                lane.firstTokenAt ??= Date.now();
                attempted.firstTokenMs ??= sinceStart();
                lane.text += t;
                if (winner !== lane) {
                    if (isHeld(lane.text)) continue;
                    attempted.visibleMs ??= sinceStart();
                    if (!mayWin(lane)) continue;
                }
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
            attempted.silent = isHeld(lane.text);
            if (winner !== lane && attempted.silent && fastModels.includes(lane.model)) {
                onHedgeSilence();
                escalate(); // no use for a question that needs an answer
                return true;
            }
            if (attempted.silent || mayWin(lane)) claim(lane);
            return true;
        } finally {
            attempted.endedMs = sinceStart();
            controller.abort();
        }
    }

    async function runLane(lane) {
        const laneSignal = AbortSignal.any([signal, lane.controller.signal]);
        for (; lane.model; lane.model = nextModel(lane)) {
            const isFast = fastModels.includes(lane.model);
            const attempted = { model: lane.model, hedge: lane.hedge, startedMs: sinceStart() };
            attempts.push(attempted);
            let useCache = true;
            for (let tries = 1; tries <= 2;) {
                try {
                    await attempt(lane, laneSignal, useCache, attempted);
                    return;
                } catch (e) {
                    if (laneSignal.aborted) return;
                    lane.error = e;
                    attempted.error = String(e?.message || e).slice(0, 200);
                    if (lane.text) return; // text already received: keep it, do not restart the answer
                    if (useCache && lane.usedCache && isCacheError(e)) {
                        onCacheRejected(lane.model, e);
                        useCache = false;
                        continue; // the same request without the cache does not count as a retry
                    }
                    if (isFast) {
                        // Its failure says nothing about the first model, which keeps running; the next one is quicker than a retry.
                        if (isModelUnavailable(e)) onFastUnavailable(lane.model);
                        break;
                    }
                    if (isAuthError(e)) return end(e);
                    if (e.stalled || e.empty || !isRetryable(e) || tries === 2) break; // next model
                    tries++;
                    await sleep(retryDelayMs, laneSignal);
                    if (laneSignal.aborted) return;
                }
            }
            if (pool.length || (lane.hedge && fast.length)) console.warn(`Cascade model ${lane.model} failed, trying next:`, lane.error?.message);
        }
    }

    const startLane = (model, hedge, fastOnly = false) => {
        const lane = {
            model,
            hedge,
            fastOnly,
            text: '',
            error: null,
            cached: false,
            usedCache: false,
            firstTokenAt: null,
            controller: new AbortController(),
        };
        lanes.push(lane);
        running.push(
            runLane(lane).then(() => {
                if (lane.hedge) return;
                primaryDone = true;
                releaseHeld();
            })
        );
    };

    function nextModel(lane) {
        if (!lane.hedge) return pool.shift();
        if (fast.length || lane.fastOnly) return fast.shift();
        const quickest = hedgeOrder.find(m => pool.includes(m)) ?? pool[0];
        if (quickest) pool.splice(pool.indexOf(quickest), 1);
        return quickest;
    }

    const hedge = () => {
        if (winner || fatal || signal.aborted) return;
        startLane(nextModel({ hedge: true }) ?? lanes[0].model ?? models[0], true); // the same model again only when there is no other
        escalateTimer = setTimeout(escalate, escalateMs);
        escalateTimer.unref?.();
    };
    function escalate() {
        if (escalated || primaryDecides || winner || fatal || signal.aborted || !fast.length) return;
        if (lanes.some(l => l.hedge && hasVisibleText(l))) return;
        escalated = true;
        startLane(fast.shift(), true, true);
    }
    let escalateTimer = null;
    const holdTimer = holdHedgeMs > 0 ? setTimeout(releaseHeld, holdHedgeMs + 1) : null; // +1: timers may fire a moment early
    const hedgeTimer = hedgeMs > 0 && Number.isFinite(hedgeMs) ? setTimeout(hedge, hedgeMs) : null;
    const answerTimer = setTimeout(() => end(timeoutError()), answerTimeoutMs);
    for (const timer of [hedgeTimer, holdTimer, answerTimer]) timer?.unref?.();
    function clearTimers() {
        for (const timer of [hedgeTimer, escalateTimer, holdTimer, answerTimer]) clearTimeout(timer);
    }
    try {
        startLane(pool.shift(), false);
        for (let i = 0; i < running.length; i++) await running[i]; // a hedge may be added while waiting
    } finally {
        clearTimers();
        stopLanes();
    }

    // Nobody had an answer, but a fast model finished: its verdict (silence) stands in for the models that failed.
    if (!winner && !fatal && !signal.aborted) winner = lanes.find(l => !l.error && fastModels.includes(l.model)) ?? null;
    const lane = winner ?? lanes[0];
    return {
        text: winner ? winner.text : '',
        model: winner ? winner.model : null,
        error: winner ? winner.error : (fatal ?? lanes.map(l => l.error).find(Boolean) ?? new Error('aborted')),
        raced: lanes.length > 1,
        hedgeWon: Boolean(winner?.hedge),
        cached: Boolean(winner?.cached),
        firstTokenAt: lane.firstTokenAt,
    };
}

module.exports = {
    HEDGE_MS,
    HEAVY_HEDGE_MS,
    HEDGE_ESCALATE_MS,
    STALL_MS,
    ANSWER_TIMEOUT_MS,
    chunkText,
    errorStatus,
    isRetryable,
    isAuthError,
    isCacheError,
    raceModels,
};
