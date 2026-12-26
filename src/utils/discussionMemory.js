// Running memory of the whole meeting: transcript, Q&A pairs, and a budgeted reconnect context.
// shortcut: summary is extractive (truncated earlier turns), not LLM-written; upgrade if long meetings need better recall.

// English-only gate (owner preference). Auxiliary verbs count only when a subject follows ("Do you...", "Have you..."),
// so imperatives and fillers ("Do not worry", "Will do", "May be") stay statements.
const WH_START = /^(who|what|when|where|why|how|which|whose|whom)\b/i;
const AUX_START =
    /^(is|are|was|were|do|does|did|can|could|would|will|should|shall|may|might|have|has|had)(n't)?\s+(you|we|i|they|he|she|it|there|this|that|these|those|the|your|our|their|my|his|her|its|any|anyone|anybody|someone|somebody|everyone|everybody|people|a|an)\b/i;
const ASK_START =
    /^(please )?(tell me|tell us|explain|describe|walk me|walk us|talk me|talk us|take me|take us|run me|run us|give me|give us|talk about|let's (talk about|discuss|say)|imagine|suppose|i'd (like|love) to (hear|know|understand)|i (would|'d) be (curious|interested))\b/i;
const LEAD_FILLER = /^(so|and|but|ok(ay)?|well|right|also|then|alright|um+|uh+|now|just)\b[\s,]*/i;
// Whole-utterance social phrases and acknowledgments; never questions even with a trailing '?'.
const SOCIAL =
    /^(have (a|an) (good|great|nice|lovely|wonderful|safe|fun|productive|happy)\b[^?]*|have fun\b[^?]*|have a good one|do(n't| not) worry\b[^?]*|do let me know\b[^?]*|let me know\b[^?]*|sounds (good|great|fine|perfect)|will do|can do|may ?be|is that so|is it|really|right|okay|ok|sure|cool|got it|i see|thanks?( you)?( so much)?|thank you( very much)?|you too|same to you|no worries)[\s.!?,]*$/i;
// Short check-ins about the call itself ("Can you hear both of us okay?"). Each must match the whole clause, so
// "Can you hear the difference between the two samples?" stays a real question.
const OK = '(ok|okay|alright|all right|fine|good|clear|clearly|well|properly|now)';
const CHECK_IN = new RegExp(
    `^(${[
        `(can|could|do|did) (you|everyone|everybody) (all |both |guys |still |also )*(hear|see|catch)( and (hear|see))?( (me|us|us both|us all|that|this|him|her|both of us|all of us|everyone|(my|our|the) (screen|slides?|video)))?( ${OK})*`,
        `(am i|are we) (still )?(audible|visible|muted|on mute|coming through|breaking up|${OK})( ${OK})*`,
        `is (my|our|the) (audio|sound|mic|microphone|video|camera|connection|line|screen) (still )?(audible|visible|working|coming through|${OK})( ${OK})*`,
        `are you (all |both |still )*(there|here|with (me|us)|ready|muted|on mute|back|comfortable|${OK})( to (start|begin|go|continue))?`,
        `(how are you|how('s| is) it going|how are things)( doing)?( today| so far)?`,
        `(shall|should|can|may) (we|i) (start|begin|get started|kick off|continue|move on|go on|go ahead)( now| then)?`,
        `is (that|this|it|everything) ${OK}( (with|for) you)?`,
        `is (this|now) (still )?a good time`,
        `does (that|this) (make sense|work( for you)?|sound ${OK})`,
        `(do you need|do you want|would you like) (a|some|another) (minute|moment|second|break|water|coffee|glass of water)`,
        `(just )?(give me |give us )?(a|one|just a) (second|sec|moment|minute)( please)?`,
        `(please )?bear with (me|us)( for)?( a (second|moment|minute))?`,
        `hello|hi|hey`,
    ].join('|')})[\\s.!?,]*$`,
    'i'
);
// Greetings, goodbyes and questions about the weekend or the trip. Each must match the whole clause here, too.
const OCCASION =
    '(christmas|xmas|holidays?|new year|easter|midsummer|weekend|week|break|vacation|summer|trip|flight|journey|day|morning|afternoon|evening)( eve| break| holidays?)?';
const NICE = '(good|nice|great|lovely|pleasant|relaxing|quiet|merry|fun|safe)';
const TAIL = '( (with (the |your )?(family|kids|children|friends)|so far|today|off|over there|there|here|at home))*';
const SOCIAL_TALK = new RegExp(
    `^(${[
        `((it's|it is) )?((so|very|really) )?(nice|good|great|lovely|(a )?pleasure) to (meet|see|have) you( (all|both|again|too|here|today))*`,
        `(many )?(thanks|thank you)( (so much|very much|a lot|again))? for (making (the |some )?time|(your|the) time|taking (the |some )?time|joining( us)?|coming( in)?|waiting|your patience|having (me|us))( (today|tonight))?`,
        `(i|we) hope (you are|you're|you) (doing |keeping )?(well|okay|fine)`,
        `((i|we) hope you had|did you have|have you had|had) (a |an )?(${NICE} )?${OCCASION}${TAIL}`,
        `did you enjoy (the|your) ${OCCASION}${TAIL}`,
        `how (was|were|is|are) (the|your) (${OCCASION}|weather|family|kids)${TAIL}`,
        `how's (the|your) (${OCCASION}|weather|family)${TAIL}`,
        `(do you have )?any (${NICE} |big )?plans for (the |your )?${OCCASION}`,
        `did you (get|do) (up to )?anything (${NICE}|special)( (over|for|at|on) (the )?${OCCASION})?`,
        `did you find (the|our) (office|building|place|link|address)( (okay|ok|alright|easily))?`,
        `where are you (calling|joining|dialling|dialing)( in)? from( today)?`,
        `(merry christmas|happy (new year|holidays|easter))( to you)?( (all|both|too))?`,
        `(that's|that is) (all|it|everything)( from (us|me|our side|my side))?( for)?( (today|now))?`,
        `(we'll|we will|i'll|i will) be in touch( (soon|shortly))?`,
        `(good)?bye( bye)?( for now)?|see you( (soon|later|then))?|take care`,
    ].join('|')})[\\s.!?,]*$`,
    'i'
);
// Case matters: "Hi Hasse" is a greeting, "Hi explain that" is not.
const GREETING =
    /^([Hh]i|[Hh]ello|[Hh]ey|[Gg]ood (morning|afternoon|evening|day))( (there|all|both|everyone|everybody|again|\p{Lu}\p{L}+)){0,3}[\s.!?,]*$/u;
const NAME_ONLY = /^\p{Lu}\p{L}+[.,!]*$/u;

// SOCIAL has open endings ("let me know ..."), which can hide a request in a longer clause.
const MAX_SOCIAL_WORDS = 5;
const isSocialClause = clause =>
    CHECK_IN.test(clause) ||
    (SOCIAL.test(clause) && clause.trim().split(/\s+/).length <= MAX_SOCIAL_WORDS) ||
    SOCIAL_TALK.test(clause) ||
    GREETING.test(clause);

// A whole turn of small talk: nothing in it is about the meeting's subject. One other clause makes it a normal turn.
function isSmallTalkTurn(text) {
    const clauses = (text || '')
        .replace(/[\u2018\u2019]/g, "'")
        .trim()
        .split(/(?<=[,;.!?])\s+/)
        .filter(Boolean);
    let social = 0;
    for (const clause of clauses) {
        const rest = clause.replace(LEAD_FILLER, '');
        if (isSocialClause(clause) || (rest && isSocialClause(rest))) social++;
        else if (rest && !NAME_ONLY.test(clause)) return false;
    }
    return social > 0;
}

const isSmallTalk = clause => SOCIAL.test(clause) || CHECK_IN.test(clause);

function isQuestionClause(clause) {
    let t = clause.trim();
    if (!t || isSmallTalk(t)) return false;
    const asked = t.includes('?');
    for (let i = 0; i < 3 && LEAD_FILLER.test(t); i++) t = t.replace(LEAD_FILLER, '');
    if (isSmallTalk(t)) return false;
    if (asked) return true;
    return WH_START.test(t) || AUX_START.test(t) || ASK_START.test(t);
}

// A turn is a question if any clause is ("Have a good one, but what about pricing?").
function isQuestion(text) {
    const t = (text || '').replace(/[\u2018\u2019]/g, "'");
    return t.split(/(?<=[,;.!?])\s+/).some(isQuestionClause);
}

// Speech recognition starts every sentence with a capital, so a lowercase start means the beginning was not heard
// ("through a ranking project you've led."). Short reactions are left out, whatever their case.
const REACTION =
    /^(yes|yeah|yep|yup|no|nope|ok|okay|sure|right|great|good|nice|cool|perfect|fine|thanks|thank|sorry|um+|uh+|hmm+|mm+|hi|hello|hey|bye)\b/i;
const MIN_FRAGMENT_WORDS = 3;

function isMidSentence(text) {
    const t = (text || '').trim();
    return /^\p{Ll}/u.test(t) && !REACTION.test(t) && !isSmallTalk(t) && t.split(/\s+/).length >= MIN_FRAGMENT_WORDS;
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

// Suggestions are what the app proposed, not what the user said: the label keeps the model from quoting them as facts.
const SUGGESTED_LABEL = 'AI answer: suggested, possibly not spoken';
const LABELS = { other_party: 'Other party', user: 'User', assistant: SUGGESTED_LABEL };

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

    // What "Answer last heard" answers: the other party's most recent run of turns, since a prompt is often split over a few.
    getLastHeard({ maxTurns = 3, windowMs = 45000 } = {}) {
        const heard = [];
        for (let i = this.transcript.length - 1; i >= 0 && heard.length < maxTurns; i--) {
            const e = this.transcript[i];
            if (e.speaker === 'assistant' && heard.length) break;
            if (e.speaker !== 'other_party') continue;
            if (heard.length && heard[0].ts - e.ts > windowMs) break;
            heard.unshift(e);
        }
        return heard.map(e => e.text).join(' ');
    }

    getRecentQA(limit = 5) {
        return limit > 0 ? this.qa.slice(-limit) : [];
    }

    // Earlier turns compressed to one line each, newest kept when over budget.
    _buildSummary(entries, maxChars) {
        const lines = [];
        for (const e of entries) {
            if (e.speaker === 'assistant') lines.push(`- ${SUGGESTED_LABEL}: ${firstSentence(e.text, 160)}`);
            else lines.push(`- ${LABELS[e.speaker]}${isQuestion(e.text) ? ' asked' : ' said'}: ${clip(e.text, 200)}`);
        }
        let total = 0;
        let i = lines.length;
        while (i > 0 && total + lines[i - 1].length + 1 <= maxChars) total += lines[--i].length + 1;
        const kept = lines.slice(i);
        if (i > 0) kept.unshift(`- (${i} earlier points omitted)`);
        return kept.join('\n');
    }

    // Newest turns verbatim within recentShare of the budget, earlier turns compressed into a summary.
    _window(maxChars, recentShare) {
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
        return { summary, recent };
    }

    // Cascade transcript: verbatim while it fits (append-only, so the prompt prefix stays cacheable), budgeted after.
    buildTranscriptWindow({ maxChars = 120000 } = {}) {
        const full = this.buildTranscript();
        if (full.length <= maxChars) return full;
        const { summary, recent } = this._window(maxChars, 0.7);
        return [summary && `Summary of earlier discussion:\n${summary}`, `Most recent turns (verbatim):\n${recent.join('\n')}`]
            .filter(Boolean)
            .join('\n\n');
    }

    // maxChars ~ 4 chars/token; default stays far below the 128K-token context.
    buildReconnectContext({ maxChars = 24000, recentShare = 0.6 } = {}) {
        if (this.transcript.length === 0) {
            this._lastSummaryLength = 0;
            return '';
        }
        const { summary, recent } = this._window(maxChars, recentShare);
        this._lastSummaryLength = summary.length;

        const parts = [
            `Session reconnected mid-meeting. Stay consistent with what was said below; do not answer these past questions again. Lines marked "suggested, possibly not spoken" are your own earlier suggestions, not statements by the user.`,
        ];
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

module.exports = { DiscussionMemory, discussionMemory, isQuestion, isSmallTalkTurn, isMidSentence, SUGGESTED_LABEL };
