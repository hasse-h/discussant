// Pure PCM16 helpers for the main-process audio path. No Electron imports, so they are unit-testable.

const TARGET_RATE = 16000; // all Vertex Live STT input is 16 kHz mono PCM16
const BYTES_PER_SECOND = TARGET_RATE * 2;
const RECONNECT_BUFFER_BYTES = 30 * BYTES_PER_SECOND; // audio kept while a Live session is being replaced (under 1 MB)

// Interleaved 16-bit stereo -> mono by averaging L and R.
function convertStereoToMono(stereoBuffer) {
    const samples = Math.floor(stereoBuffer.length / 4);
    const mono = Buffer.alloc(samples * 2);
    for (let i = 0; i < samples; i++) {
        mono.writeInt16LE((stereoBuffer.readInt16LE(i * 4) + stereoBuffer.readInt16LE(i * 4 + 2)) >> 1, i * 2);
    }
    return mono;
}

// Linear-interpolation resample of 16-bit mono PCM.
// shortcut: no low-pass filter, aliasing is minor for speech; add a FIR if STT quality on music matters.
function resamplePcm16(buffer, fromRate, toRate) {
    if (fromRate === toRate) return buffer;
    const inSamples = Math.floor(buffer.length / 2);
    const outSamples = Math.floor((inSamples * toRate) / fromRate);
    const out = Buffer.alloc(outSamples * 2);
    const ratio = fromRate / toRate;
    for (let i = 0; i < outSamples; i++) {
        const pos = i * ratio;
        const i0 = Math.floor(pos);
        const i1 = Math.min(i0 + 1, inSamples - 1);
        const frac = pos - i0;
        const v = buffer.readInt16LE(i0 * 2) * (1 - frac) + buffer.readInt16LE(i1 * 2) * frac;
        out.writeInt16LE(Math.max(-32768, Math.min(32767, Math.round(v))), i * 2);
    }
    return out;
}

// 'audio/pcm;rate=24000' -> 24000. Renderer-supplied, so only a sane range is accepted.
function parsePcmRate(mimeType) {
    const m = /^audio\/pcm(?:;\s*rate=(\d+))?$/i.exec(typeof mimeType === 'string' ? mimeType.trim() : '');
    if (!m) return null;
    const rate = m[1] ? Number(m[1]) : TARGET_RATE;
    return rate >= 8000 && rate <= 48000 ? rate : null;
}

// Root-mean-square level of a PCM16 buffer, 0..1.
function rmsLevel(buffer) {
    const n = Math.floor(buffer.length / 2);
    if (!n) return 0;
    let sum = 0;
    for (let i = 0; i < n; i++) {
        const s = buffer.readInt16LE(i * 2) / 32768;
        sum += s * s;
    }
    return Math.sqrt(sum / n);
}

// Fixed-size byte ring of PCM chunks: drop-oldest once over capacity.
class PcmRingBuffer {
    constructor(maxBytes = RECONNECT_BUFFER_BYTES) {
        this.maxBytes = maxBytes;
        this.chunks = [];
        this.bytes = 0;
    }
    push(chunk) {
        this.chunks.push(chunk);
        this.bytes += chunk.length;
        while (this.bytes > this.maxBytes && this.chunks.length > 1) this.bytes -= this.chunks.shift().length;
    }
    drain() {
        const out = this.chunks;
        this.chunks = [];
        this.bytes = 0;
        return out;
    }
    get length() {
        return this.chunks.length;
    }
}

/**
 * One in-flight send at a time per Live session. While there is no live session (reconnecting) or a send fails,
 * chunks go to a bounded ring and are replayed in order by flush() after reconnect. Memory is capped by the ring.
 * getSession() -> session with sendRealtimeInput, or null.
 */
class AudioSender {
    constructor(getSession, { maxBytes = RECONNECT_BUFFER_BYTES, onSent, onError = () => {}, now = () => Date.now() } = {}) {
        this.getSession = getSession;
        this.pending = new PcmRingBuffer(maxBytes);
        this.sending = false;
        this.onSent = onSent;
        this.onError = onError; // called once per run of failed sends, not for every chunk
        this.failing = false;
        this.now = now;
        this.sent = new PcmRingBuffer(maxBytes); // recently sent audio, for replay when the server never transcribed it
        this.streamMs = 0; // audio sent to the current session, the clock of the server's audioOffset
        this.heardUntil = 0; // arrival time of the last chunk the server is known to have transcribed
        this.paused = false; // true while a reconnect is swapping sessions
    }
    push(pcm16k) {
        pcm16k.at = this.now();
        this.pending.push(pcm16k);
        this._pump();
    }
    flush() {
        this.paused = false;
        this.failing = false; // a new session that fails as well is a new failure
        this._pump();
    }
    clear() {
        this.pending.drain();
        this.sent.drain();
        this.streamMs = 0;
        this.heardUntil = 0;
        this.paused = false;
    }
    // The server transcribed everything up to offsetMs of this session's audio, or all of it so far without an offset.
    markHeard(offsetMs) {
        const { chunks } = this.sent;
        const last = (Number.isFinite(offsetMs) && chunks.find(chunk => chunk.streamMs >= offsetMs)) || chunks.at(-1);
        if (last) this.heardUntil = last.at;
    }
    // For the next session: queue sent audio that arrived at or after `since` (ms) again, ahead of what is already waiting.
    // 0 or null replays nothing.
    requeueSince(since) {
        const sent = this.sent.drain();
        const again = since ? sent.filter(chunk => chunk.at >= since) : [];
        this.streamMs = 0;
        for (const chunk of [...again, ...this.pending.drain()]) this.pending.push(chunk);
    }
    async _pump() {
        if (this.sending) return;
        this.sending = true;
        try {
            while (!this.paused && this.pending.length) {
                const session = this.getSession();
                if (!session) return;
                const chunk = this.pending.chunks[0];
                try {
                    await session.sendRealtimeInput({ audio: { data: chunk.toString('base64'), mimeType: `audio/pcm;rate=${TARGET_RATE}` } });
                } catch (error) {
                    if (!this.failing) this.onError(error);
                    this.failing = true;
                    return; // keep the chunk; replayed after reconnect
                }
                this.failing = false;
                if (this.pending.chunks[0] === chunk) {
                    this.pending.chunks.shift();
                    this.pending.bytes -= chunk.length;
                }
                this.streamMs += (chunk.length / BYTES_PER_SECOND) * 1000;
                chunk.streamMs = this.streamMs;
                this.sent.push(chunk);
                if (this.onSent) this.onSent(chunk);
            }
        } finally {
            this.sending = false;
        }
    }
}

module.exports = {
    TARGET_RATE,
    BYTES_PER_SECOND,
    RECONNECT_BUFFER_BYTES,
    convertStereoToMono,
    resamplePcm16,
    parsePcmRate,
    rmsLevel,
    PcmRingBuffer,
    AudioSender,
};
