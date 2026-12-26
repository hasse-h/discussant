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

// The connection has its own place in the status bar (CheatingDaddyApp.setStatus tells the two apart by the same words).
const isConnectionStatus = text => /^Reconnect(ing\.\.\.|ed!)/.test(String(text));

const SKIPPED_MS = 2000;
const NO_ANSWER_MS = 3500;

// Wraps send(channel, payload): a passing status returns to "Listening..." after a moment, unless any other status
// arrives first. Every 'update-status' of the app goes through here, so a stale timer can never overwrite
// "Session closed" or a newer turn's "Thinking…". A connection notice says nothing about the turn: it leaves the timer
// alone, and is repeated after "Listening..." while the connection is still down.
function createStatusGate(send, { skippedMs = SKIPPED_MS, noAnswerMs = NO_ANSWER_MS } = {}) {
    let timer = null;
    let reconnecting = null; // the last "Reconnecting..." while it still holds

    const holdMs = text => {
        if (text === STATUS.SKIPPED) return skippedMs;
        return text === STATUS.TIMEOUT || String(text).startsWith(ERROR_PREFIX) ? noAnswerMs : null;
    };

    function gatedSend(channel, data) {
        if (channel === 'update-status') {
            if (isConnectionStatus(data)) {
                reconnecting = data.startsWith('Reconnecting') ? data : null;
                return send(channel, data);
            }
            clearTimeout(timer);
            timer = null;
            const ms = holdMs(data);
            if (ms !== null) {
                timer = setTimeout(() => {
                    timer = null;
                    send('update-status', STATUS.LISTENING);
                    if (reconnecting) send('update-status', reconnecting);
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
        reconnecting = null;
    };

    return gatedSend;
}

module.exports = { STATUS, ERROR_PREFIX, SKIPPED_MS, NO_ANSWER_MS, errorStatusText, isConnectionStatus, createStatusGate };
