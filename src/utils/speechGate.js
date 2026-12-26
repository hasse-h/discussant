// Tells speech from steady background sound (hum, room tone, hold music) by comparing each chunk with the level of the
// quietest moments around it. A fixed level cannot: a constant hum above it looks like somebody who never stops talking.

const MIN_LEVEL = 0.01; // RMS below this is silence, whatever the background
const OVER_FLOOR = 2.5; // speech stands out this much from the background
const FLOOR_MS = 10000; // the background level is learned from this much recent audio
const LEARN_MS = 2000; // with less audio than this, everything audible counts as speech
const HISTORY_MS = 30000;
const STRETCH_MS = 1000;
const STRETCH_LOUD_MS = 500; // this much loud audio within a stretch is speech; a beep or a click is not

class SpeechGate {
    constructor({ now = () => Date.now() } = {}) {
        this.now = now;
        this.reset();
    }
    reset() {
        this.history = []; // { at, level, ms }, oldest first
    }
    // Records one chunk; true when it stands out from the background.
    push(level, ms) {
        const at = this.now();
        this.history.push({ at, level, ms });
        while (this.history[0].at < at - HISTORY_MS) this.history.shift();
        return level > this._threshold(this.history.filter(c => c.at >= at - FLOOR_MS));
    }
    _threshold(chunks) {
        if (chunks.reduce((sum, c) => sum + c.ms, 0) < LEARN_MS) return MIN_LEVEL;
        const levels = chunks.map(c => c.level).sort((a, b) => a - b);
        return Math.max(MIN_LEVEL, OVER_FLOOR * levels[Math.floor(levels.length / 10)]);
    }
    // When speech started after `since`, judged with everything heard up to now; 0 when there was none.
    speechSince(since) {
        const limit = this._threshold(this.history);
        const loud = this.history.filter(c => c.at > since && c.level > limit);
        for (let from = 0, to = 0, ms = 0; to < loud.length; to++) {
            ms += loud[to].ms;
            while (loud[to].at - loud[from].at >= STRETCH_MS) ms -= loud[from++].ms;
            if (ms >= STRETCH_LOUD_MS) return loud[from].at;
        }
        return 0;
    }
    // The first chunk after `since` that is not silence, speech or not; 0 when there was none.
    audibleSince(since) {
        return this.history.find(c => c.at > since && c.level > MIN_LEVEL)?.at ?? 0;
    }
}

module.exports = { SpeechGate, MIN_LEVEL };
