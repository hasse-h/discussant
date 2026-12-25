// Keeps the connection to Vertex AI open and authenticated between questions, so an answer never waits for DNS, TLS
// and an access token first.

const KEEP_ALIVE_MS = 120 * 1000;
const PING_MS = 45 * 1000;

let keepAlive = null;

// Node's fetch closes an idle connection after 4 s, far sooner than the next question comes. Its dispatcher is only
// reachable through these global symbols; building the new one from the same class keeps it matched to this runtime.
async function extendKeepAlive(root = globalThis) {
    await fetch('data:,'); // no network: makes Node load its dispatcher
    for (const name of ['undici.globalDispatcher.1', 'undici.globalDispatcher.2']) {
        const key = Symbol.for(name);
        try {
            if (root[key]) root[key] = new root[key].constructor({ keepAliveTimeout: KEEP_ALIVE_MS, keepAliveMaxTimeout: KEEP_ALIVE_MS });
        } catch (e) {
            console.warn('Keep-alive could not be extended:', e.message);
        }
    }
}

// Asks for the model's metadata: free, and it fetches the access token and opens the connection. Whether the request
// itself succeeds does not matter.
function createConnectionWarmer({ getClient, model, pingMs = PING_MS }) {
    let timer = null;
    keepAlive ??= extendKeepAlive().catch(e => console.warn('Keep-alive could not be extended:', e.message)); // once per process
    const ping = async () => {
        try {
            await getClient().models.get({ model });
        } catch {}
    };
    return {
        start() {
            this.stop();
            timer = setInterval(ping, pingMs);
            timer.unref?.();
            return keepAlive.then(ping); // in this order, or the first connection would still close early
        },
        stop() {
            clearInterval(timer);
            timer = null;
        },
    };
}

module.exports = { KEEP_ALIVE_MS, extendKeepAlive, createConnectionWarmer };
