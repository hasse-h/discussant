require('./setup');
const test = require('node:test');
const assert = require('node:assert/strict');
const { MIN_CACHE_CHARS, createContextCache } = require('../src/utils/contextCache');
const { createConnectionWarmer, extendKeepAlive, KEEP_ALIVE_MS } = require('../src/utils/warmConnection');
const { buildCascadeRequest } = require('../src/utils/vertexCascade');

const tick = () => new Promise(setImmediate);
const LONG = 'x'.repeat(MIN_CACHE_CHARS);

function setup({ create = async () => {}, ...opts } = {}) {
    const f = { created: [], deleted: [], updated: [], log: [], now: 0 };
    const caches = {
        create: async p => {
            const n = f.created.push(p);
            await create(p, n);
            return { name: `cachedContents/${n}` };
        },
        delete: async ({ name }) => void f.deleted.push(name),
        update: async ({ name }) => void f.updated.push(name),
    };
    f.cache = createContextCache({ getClient: () => ({ caches }), log: (type, d) => f.log.push([type, d]), now: () => f.now, ttlMs: 60000, ...opts });
    return f;
}

test('the cache is made in the background and used from the next question on', async () => {
    const f = setup();
    assert.equal(f.cache.lookup('m', LONG), null, 'never waits');
    assert.equal(f.cache.lookup('m', LONG), null, 'and is made once');
    await tick();
    assert.equal(f.cache.lookup('m', LONG), 'cachedContents/1');
    assert.equal(f.created.length, 1);
    assert.deepEqual(f.created[0].config.systemInstruction, LONG);
    assert.equal(f.created[0].config.ttl, '60s');
});

test('a request with a cache leaves out the system instruction it holds', () => {
    const r = buildCascadeRequest({ model: 'm', systemPrompt: 'SYS', transcript: '', question: 'Why?', cachedContent: 'cachedContents/1' });
    assert.equal(r.config.cachedContent, 'cachedContents/1');
    assert.ok(!('systemInstruction' in r.config));
});

test('edited materials replace the cache; a cache finished too late is deleted', async () => {
    const f = setup();
    f.cache.lookup('m', LONG);
    await tick();
    assert.equal(f.cache.lookup('m', `${LONG} new fact`), null);
    await tick();
    assert.deepEqual(f.deleted, ['cachedContents/1']);
    assert.equal(f.cache.lookup('m', `${LONG} new fact`), 'cachedContents/2');

    f.cache.lookup('m', `${LONG} third`);
    f.cache.lookup('m', `${LONG} fourth`); // the third is still being made
    await tick();
    assert.ok(f.deleted.includes('cachedContents/3'));
    assert.equal(f.cache.lookup('m', `${LONG} fourth`), 'cachedContents/4');
});

test('a short prompt makes no cache; "too small" and "not supported" are not tried again', async () => {
    const short = setup();
    short.cache.lookup('m', 'short');
    await tick();
    assert.equal(short.created.length, 0);

    for (const message of [
        'The cached content is of 1200 tokens. The minimum token count to start caching is 4096.',
        'Explicit caching is not supported for this model',
    ]) {
        const f = setup({
            create: async () => {
                throw Object.assign(new Error(message), { status: 400 });
            },
        });
        for (let i = 0; i < 3; i++) {
            assert.equal(f.cache.lookup('m', LONG), null);
            await tick();
        }
        assert.equal(f.created.length, 1, message);
        assert.equal(f.log[0][0], 'context_cache.unavailable');
    }
    const noApi = createContextCache({ getClient: () => ({}) });
    assert.equal(noApi.lookup('m', LONG), null);
    await tick();
});

test('a busy server is asked again, but not for ever', async () => {
    const f = setup({
        create: async () => {
            throw Object.assign(new Error('RESOURCE_EXHAUSTED'), { status: 429 });
        },
    });
    for (let i = 0; i < 6; i++) {
        f.cache.lookup('m', LONG);
        await tick();
    }
    assert.equal(f.created.length, 3);
});

test('a cache is renewed before it expires, replaced when expired, dropped when refused, deleted at the end', async () => {
    const f = setup();
    f.cache.lookup('m', LONG);
    await tick();
    f.now = 45000;
    assert.equal(f.cache.lookup('m', LONG), 'cachedContents/1');
    await tick();
    assert.deepEqual(f.updated, ['cachedContents/1']);
    f.now = 45000 + 59000;
    assert.equal(f.cache.lookup('m', LONG), null);
    await tick();
    assert.equal(f.cache.lookup('m', LONG), 'cachedContents/2');
    f.cache.reject('m', new Error('404'));
    assert.equal(f.cache.lookup('m', LONG), null);
    await tick();
    f.cache.close();
    await tick();
    assert.deepEqual(f.deleted, ['cachedContents/1', 'cachedContents/2', 'cachedContents/3']);
    assert.equal(f.cache.lookup('m', LONG), null);
});

test('the connection is warmed at the start and kept warm; a failing ping does no harm', async t => {
    t.mock.timers.enable({ apis: ['setInterval'] });
    const pings = [];
    const warmer = createConnectionWarmer({
        getClient: () => ({
            models: {
                get: async p => {
                    pings.push(p.model);
                    throw new Error('404');
                },
            },
        }),
        model: 'gemini-helium',
        pingMs: 1000,
    });
    await warmer.start();
    assert.deepEqual(pings, ['gemini-helium']);
    t.mock.timers.tick(2000);
    assert.equal(pings.length, 3);
    warmer.stop();
    t.mock.timers.tick(5000);
    assert.equal(pings.length, 3);
});

test('idle connections of fetch stay open longer than the 4 s default', async () => {
    const built = [];
    class Agent {
        constructor(o) {
            built.push(o);
        }
    }
    const root = { [Symbol.for('undici.globalDispatcher.1')]: Object.create(Agent.prototype) };
    await extendKeepAlive(root);
    assert.equal(built[0].keepAliveTimeout, KEEP_ALIVE_MS);
    assert.ok(
        Object.getOwnPropertySymbols(globalThis).some(s => String(s).includes('undici.globalDispatcher')),
        'this runtime has the dispatcher'
    );
});
