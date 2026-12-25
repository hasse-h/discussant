// What the status bar says about an answer. Main decides, the renderer only shows it.
//   Listening -> Thinking… (request in flight) -> Answering… (visible text is streaming) -> Listening
//                                              -> Skipped | No answer (…), which give way to Listening by themselves
const STATUS = {
    LISTENING: 'Listening...',
    THINKING: 'Thinking…',
    ANSWERING: 'Answering…',
    SKIPPED: 'Skipped',
    TIMEOUT: 'No answer (timeout)',
};
// An error keeps its reason ("Answer error: quota exceeded"); the status bar shortens it to "No answer (error)".
const ERROR_PREFIX = 'Answer error: ';
const errorStatusText = message => ERROR_PREFIX + message;

const SKIPPED_MS = 2000;
const NO_ANSWER_MS = 3500;

// Wraps send(channel, payload): a passing status returns to "Listening..." after a moment, unless any other status
// arrives first. Every 'update-status' of the app goes through here, so a stale timer can never overwrite
// "Reconnecting...", "Session closed" or a newer turn's "Thinking…".
function createStatusGate(send, { skippedMs = SKIPPED_MS, noAnswerMs = NO_ANSWER_MS } = {}) {
    let timer = null;

    const holdMs = text => {
        if (text === STATUS.SKIPPED) return skippedMs;
        return text === STATUS.TIMEOUT || String(text).startsWith(ERROR_PREFIX) ? noAnswerMs : null;
    };

    function gatedSend(channel, data) {
        if (channel === 'update-status') {
            gatedSend.cancel();
            const ms = holdMs(data);
            if (ms !== null) {
                timer = setTimeout(() => {
                    timer = null;
                    send('update-status', STATUS.LISTENING);
                }, ms);
                timer.unref?.();
            }
        }
        return send(channel, data);
    }

    // The session ended: nothing may say "Listening..." afterwards.
    gatedSend.cancel = () => {
        clearTimeout(timer);
        timer = null;
    };

    return gatedSend;
}

module.exports = { STATUS, ERROR_PREFIX, SKIPPED_MS, NO_ANSWER_MS, errorStatusText, createStatusGate };
