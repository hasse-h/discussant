// Running memory of the whole meeting: transcript, Q&A pairs, and a budgeted reconnect context.
// shortcut: summary is extractive (truncated earlier turns), not LLM-written; upgrade if long meetings need better recall.

const QUESTION_START =
    /^(who|what|when|where|why|how|which|whose|whom|is|are|was|were|do|does|did|can|could|would|will|should|shall|may|might|have|has|had|tell me|explain|describe|walk me|give me|share|talk about)\b/i;

function isQuestion(text) {
    const t = text.trim();
    return t.includes('?') || QUESTION_START.test(t);
}

function clip(text, max) {
    const t = text.replace(/\s+/g, ' ').trim();
    return t.length <= max ? t : t.slice(0, max - 1).trimEnd() + '…';
}

function firstSentence(text, max) {
    const t = text.replace(/\s+/g, ' ').trim();
    const m = t.match(/^.+?[.!?](\s|$)/);
    return clip(m ? m[0] : t, max);
}

const LABELS = { other_party: 'Other party', user: 'User', assistant: 'Your suggested answer' };

class DiscussionMemory {
    constructor() {
        this.reset();
    }

    reset() {
        this.startedAt = Date.now();
        this.transcript = [];
        this.qa = [];
        this.lastQuestion = null;
        this._lastSummaryLength = 0;
    }

    _add(speaker, text) {
        const clean = typeof text === 'string' ? text.trim() : '';
        if (!clean) return null;
        const entry = { ts: Date.now(), speaker, text: clean };
        this.transcript.push(entry);
        return entry;
    }

    addOtherPartyUtterance(text) {
        const entry = this._add('other_party', text);
        if (entry && isQuestion(entry.text)) this.lastQuestion = entry.text;
        return entry;
    }

    addUserUtterance(text) {
        return this._add('user', text);
    }

    addAssistantAnswer(question, answer) {
        const entry = this._add('assistant', answer);
        if (!entry) return null;
        const q = (typeof question === 'string' && question.trim()) || this.lastQuestion || '';
        this.qa.push({ ts: entry.ts, question: q, answer: entry.text });
        return entry;
    }

    getTurnCount() {
        return this.transcript.length;
    }

    // Whole meeting verbatim, for large-context answer models (cascade mode).
    buildTranscript() {
        return this.transcript.map(e => `[${LABELS[e.speaker]}]: ${e.text}`).join('\n');
    }

    getRecentQA(limit = 5) {
        return limit > 0 ? this.qa.slice(-limit) : [];
    }

    // Earlier turns compressed to one line each, newest kept when over budget.
    _buildSummary(entries, maxChars) {
        const lines = [];
        for (const e of entries) {
            if (e.speaker === 'assistant') lines.push(`- Answered: ${firstSentence(e.text, 160)}`);
            else lines.push(`- ${LABELS[e.speaker]}${isQuestion(e.text) ? ' asked' : ' said'}: ${clip(e.text, 200)}`);
        }
        let total = 0;
        let i = lines.length;
        while (i > 0 && total + lines[i - 1].length + 1 <= maxChars) total += lines[--i].length + 1;
        const kept = lines.slice(i);
        if (i > 0) kept.unshift(`- (${i} earlier points omitted)`);
        return kept.join('\n');
    }

    // maxChars ~ 4 chars/token; default stays far below the 128K-token context.
    buildReconnectContext({ maxChars = 24000, recentShare = 0.6 } = {}) {
        if (this.transcript.length === 0) {
            this._lastSummaryLength = 0;
            return '';
        }
        const recentBudget = Math.floor(maxChars * recentShare);
        const recent = [];
        let used = 0;
        for (let i = this.transcript.length - 1; i >= 0; i--) {
            const e = this.transcript[i];
            const line = `[${LABELS[e.speaker]}]: ${e.text}`;
            if (used + line.length + 1 > recentBudget) {
                if (recent.length === 0) recent.unshift(clip(line, recentBudget)); // always keep the latest turn
                break;
            }
            used += line.length + 1;
            recent.unshift(line);
        }
        const earlier = this.transcript.slice(0, this.transcript.length - recent.length);
        const summary = earlier.length ? this._buildSummary(earlier, maxChars - used - 400) : '';
        this._lastSummaryLength = summary.length;

        const parts = ['Session reconnected mid-meeting. Stay consistent with everything below; do not answer these past questions again.'];
        if (summary) parts.push(`Summary of earlier discussion:\n${summary}`);
        parts.push(`Most recent turns (verbatim):\n${recent.join('\n')}`);
        if (this.lastQuestion) parts.push(`Last question from the other party: ${clip(this.lastQuestion, 300)}`);
        parts.push('Continue listening and answer the next question from the other party.');
        return parts.join('\n\n');
    }

    getSnapshot() {
        return {
            startedAt: this.startedAt,
            turnCount: this.transcript.length,
            lastQuestion: this.lastQuestion,
            summaryLength: this._lastSummaryLength,
            transcript: this.transcript.map(e => ({ ...e })),
            qa: this.qa.map(e => ({ ...e })),
        };
    }

    getStatus() {
        this.buildReconnectContext(); // refreshes summaryLength; O(turns), cheap per turn
        return { turnCount: this.transcript.length, lastQuestion: this.lastQuestion, summaryLength: this._lastSummaryLength };
    }
}

const discussionMemory = new DiscussionMemory();

module.exports = { DiscussionMemory, discussionMemory, isQuestion };
