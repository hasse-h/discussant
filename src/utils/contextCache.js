// Explicit Vertex context caching for the static start of every answer prompt (system prompt, prep materials, My Facts).
// Never in the way of an answer: lookup() returns a ready cache or null at once, and caches are made in the background.
// Not every model offers explicit caching (gemini-helium does not); such a model is left alone after its first refusal,
// and Vertex's implicit caching still applies because the prompt keeps its stable prefix.
const crypto = require('crypto');

const MIN_CACHE_CHARS = 16384; // Vertex caches from about 4096 tokens
const TTL_MS = 30 * 60 * 1000;
const EXPIRY_MARGIN_MS = 10 * 1000;
const MAX_FAILURES = 3;

const TOO_SMALL = /too (small|few|short)|minimum (token|number|cache)|min_total_token_count/i;
const TRANSIENT = /\b(429|5\d\d)\b|RESOURCE_EXHAUSTED|UNAVAILABLE|DEADLINE_EXCEEDED|ECONNRESET|ETIMEDOUT|fetch failed/i;

function createContextCache({ getClient, log = () => {}, ttlMs = TTL_MS, minChars = MIN_CACHE_CHARS, now = Date.now }) {
    const entries = new Map(); // model -> { key, name, expiresAt, renewing }
    const failures = new Map(); // model -> count of transient failures
    const unsupported = new Set();
    const ttl = `${Math.round(ttlMs / 1000)}s`;
    let closed = false;

    const removeRemote = name => {
        // Best effort: an undeleted cache ends with its TTL.
        Promise.resolve()
            .then(() => getClient().caches.delete({ name }))
            .catch(() => {});
    };

    const drop = model => {
        const entry = entries.get(model);
        entries.delete(model);
        if (entry?.name) removeRemote(entry.name);
    };

    const countFailure = model => {
        failures.set(model, (failures.get(model) || 0) + 1);
        if (failures.get(model) >= MAX_FAILURES) unsupported.add(model);
    };

    async function create(model, key, systemInstruction) {
        const entry = { key, name: null, expiresAt: 0, renewing: false };
        entries.set(model, entry);
        try {
            const cache = await getClient().caches.create({ model, config: { systemInstruction, ttl, displayName: 'whitsun-session' } });
            if (closed || entries.get(model) !== entry) return removeRemote(cache.name); // the materials changed meanwhile
            entry.expiresAt = now() + ttlMs;
            entry.name = cache.name;
            log('context_cache.created', { model, tokens: cache.usageMetadata?.totalTokenCount ?? null });
        } catch (e) {
            log('context_cache.unavailable', { model, error: e?.message });
            if (entries.get(model) !== entry || TOO_SMALL.test(e?.message || '')) return; // the kept entry stops retries for this text
            entries.delete(model);
            if (TRANSIENT.test(`${e?.status ?? ''} ${e?.message ?? ''}`)) countFailure(model);
            else unsupported.add(model);
        }
    }

    async function renew(model, entry) {
        entry.renewing = true;
        try {
            await getClient().caches.update({ name: entry.name, config: { ttl } });
            entry.expiresAt = now() + ttlMs;
        } catch (e) {
            log('context_cache.renew_failed', { model, error: e?.message }); // a new one is made once this one has expired
        } finally {
            entry.renewing = false;
        }
    }

    // The cache name for exactly this text, or null: then the caller sends the text itself.
    function lookup(model, systemInstruction) {
        if (closed || unsupported.has(model)) return null;
        const text = String(systemInstruction || '');
        const key = crypto.createHash('sha256').update(text).digest('hex');
        const entry = entries.get(model);
        if (entry && (entry.key !== key || (entry.name && entry.expiresAt - now() < EXPIRY_MARGIN_MS))) drop(model);
        if (!entries.has(model)) {
            if (text.length >= minChars) create(model, key, text);
            return null;
        }
        if (entry.name && !entry.renewing && entry.expiresAt - now() < ttlMs / 3) renew(model, entry);
        return entry.name;
    }

    return {
        lookup,
        // Vertex refused a request because of this cache.
        reject(model, error) {
            log('context_cache.rejected', { model, error: error?.message });
            drop(model);
            countFailure(model);
        },
        close() {
            closed = true;
            for (const model of [...entries.keys()]) drop(model);
        },
    };
}

module.exports = { MIN_CACHE_CHARS, createContextCache };
