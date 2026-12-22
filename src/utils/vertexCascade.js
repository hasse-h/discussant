// Vertex Frontier Cascade: streaming STT (Live API transcribe model) -> frontier answer LLM (generateContentStream).
// Pure logic with injected I/O so it is testable without Electron or network.
const { isQuestion } = require('./discussionMemory');

const CASCADE_MODELS = ['gemini-helium', 'gemini-4-hydrogen', 'gemini-4-neon'];
const STT_MODELS = ['gemini-transcribe-live-1', 'gemini-3.5-transcribe-live'];
const THINKING_LEVELS = ['MINIMAL', 'LOW', 'MEDIUM', 'HIGH', 'XHIGH'];
const END_OF_TURN_MS = 700;

const CHALLENGE =
    /\b(explain|elaborate|convince|justify|prove|clarify|walk us through|tell us|concern(ed)?|worried|disagree|not sure|push back|what about)\b/i;

function defaultThinkingLevel(model) {
    return /helium/i.test(model || '') ? 'MINIMAL' : 'LOW';
}

function resolveThinkingLevel(model, level) {
    return THINKING_LEVELS.includes(level) ? level : defaultThinkingLevel(model);
}

// Questions and challenges get an answer; small talk and statements only go to memory.
function shouldAnswer(text) {
    const t = (text || '').trim();
    return t.length > 0 && (isQuestion(t) || CHALLENGE.test(t));
}

function buildCascadeRequest({ model, thinkingLevel, systemPrompt, transcript, question, abortSignal }) {
    const prompt = [
        transcript ? `Full meeting transcript so far (oldest first):\n${transcript}` : 'The meeting has just started.',
        `The other party just said:\n"${question}"`,
        'Respond with what the user should say right now.',
    ].join('\n\n');
    const config = { systemInstruction: systemPrompt, thinkingConfig: { thinkingLevel: resolveThinkingLevel(model, thinkingLevel) } };
    if (abortSignal) config.abortSignal = abortSignal;
    return { model, contents: [{ role: 'user', parts: [{ text: prompt }] }], config };
}

// Joins finalized STT fragments until the speaker pauses for END_OF_TURN_MS, so multi-clause questions stay whole.
class TurnBatcher {
    constructor(onTurn, delayMs = END_OF_TURN_MS) {
        this.onTurn = onTurn;
        this.delayMs = delayMs;
        this.parts = [];
        this.timer = null;
    }
    push(text) {
        const t = (text || '').trim();
        if (!t) return;
        this.parts.push(t);
        clearTimeout(this.timer);
        this.timer = setTimeout(() => this.flush(), this.delayMs);
    }
    pending() {
        return this.parts.join(' ');
    }
    flush() {
        clearTimeout(this.timer);
        this.timer = null;
        const text = this.parts.join(' ').trim();
        this.parts = [];
        if (text) this.onTurn(text);
    }
    cancel() {
        clearTimeout(this.timer);
        this.timer = null;
        this.parts = [];
    }
}

// gemini-transcribe-live-1 ends an utterance with generationComplete (+ voiceActivity ACTIVITY_END), never finished/turnComplete.
function isUtteranceEnd(message) {
    const sc = message?.serverContent;
    return Boolean(
        sc?.inputTranscription?.finished || sc?.turnComplete || sc?.generationComplete || message?.voiceActivity?.voiceActivityType === 'ACTIVITY_END'
    );
}

function chunkText(chunk) {
    const parts = chunk?.candidates?.[0]?.content?.parts;
    if (!Array.isArray(parts)) return typeof chunk?.text === 'string' ? chunk.text : '';
    return parts.map(p => (p.text && !p.thought ? p.text : '')).join('');
}

/**
 * deps: { getClient(), getSettings() -> { cascadeModel, thinkingLevel }, getSystemPrompt(), memory,
 *         send(channel, payload), saveTurn(question, answer) }
 */
function createCascade(deps) {
    let generation = 0;
    let controller = null;

    const emitMemory = () => {
        const { cascadeModel } = deps.getSettings();
        deps.send('discussion-memory-update', { ...deps.memory.getStatus(), mode: 'cascade', model: cascadeModel });
    };

    // Newest question wins: the previous stream is aborted and its late chunks are dropped.
    async function answer(question) {
        const q = (question || '').trim();
        if (!q) return { success: false, error: 'Empty question' };
        if (controller) controller.abort();
        const ctrl = (controller = new AbortController());
        const gen = ++generation;
        const { cascadeModel, thinkingLevel } = deps.getSettings();
        const transcript = deps.memory.buildTranscript();
        const request = buildCascadeRequest({
            model: cascadeModel,
            thinkingLevel,
            systemPrompt: deps.getSystemPrompt(),
            transcript,
            question: q,
            abortSignal: ctrl.signal,
        });
        let full = '';
        try {
            deps.send('update-status', 'Answering...');
            const stream = await deps.getClient().models.generateContentStream(request);
            for await (const chunk of stream) {
                if (gen !== generation) return { success: false, superseded: true };
                const t = chunkText(chunk);
                if (!t) continue;
                deps.send(full ? 'update-response' : 'new-response', (full += t));
            }
        } catch (e) {
            if (gen !== generation || ctrl.signal.aborted) return { success: false, superseded: true };
            deps.send('update-status', 'Answer error: ' + e.message);
            return { success: false, error: e.message };
        } finally {
            if (controller === ctrl) controller = null;
        }
        if (gen !== generation) return { success: false, superseded: true };
        if (full) {
            deps.memory.addAssistantAnswer(q, full);
            deps.saveTurn(q, full);
        }
        emitMemory();
        deps.send('update-status', 'Listening...');
        return { success: true, text: full };
    }

    const batcher = new TurnBatcher(text => {
        deps.memory.addOtherPartyUtterance(text);
        deps.send('transcript-update', { text, final: true });
        emitMemory();
        if (shouldAnswer(text)) answer(text);
    });

    return {
        answer,
        emitMemory,
        batcher,
        stop() {
            batcher.cancel();
            generation++;
            if (controller) controller.abort();
            controller = null;
        },
    };
}

module.exports = {
    isUtteranceEnd,
    CASCADE_MODELS,
    STT_MODELS,
    THINKING_LEVELS,
    END_OF_TURN_MS,
    defaultThinkingLevel,
    resolveThinkingLevel,
    shouldAnswer,
    buildCascadeRequest,
    TurnBatcher,
    createCascade,
};
