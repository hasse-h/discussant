// Builds the short "My facts" list from prep materials and past transcripts: things the user really wrote or said.
// shortcut: rule-based and word for word, so it cannot invent facts; use a model if recall on messy transcripts matters.

const MAX_FACTS = 20;
const MAX_FACTS_CHARS = 2500;
const MAX_FACT_CHARS = 220;

const USER_SPEAKER = /^(me|myself|user|candidate|interviewee|hasse(\s+\S+){0,2})$/i;
const TIME = String.raw`[\[(]?\d{1,2}:\d{2}(?::\d{2})?(?:[.,]\d+)?[\])]?`;
// "Hasse: text", "[Hasse]: text", "**Hasse:** text", "00:12 Hasse: text", "Hasse (00:12): text"
const LABELLED = new RegExp(String.raw`^\s*(?:${TIME}\s*-?\s*)?[\[*]*(\p{L}[\p{L}\p{M}.'’ -]{0,39}?)[\]*]*\s*(?:${TIME}\s*)?:\**(?:\s+(.*))?$`, 'u');
// "Hasse Virtanen   0:12" on its own line, the text below it (Teams and Zoom exports)
const SPEAKER_LINE = new RegExp(String.raw`^\s*(\p{L}[\p{L}\p{M}.'’ -]{0,39}?)\s+${TIME}\s*$`, 'u');
const FACTS_HEADING = /^\s*(?:#{1,6}\s*|\*\*)?(my facts|facts about me)\s*:?\s*(?:\*\*)?\s*:?\s*$/i;
const ANY_HEADING = /^\s*(#{1,6}\s|---+\s*$)/;
// This app's own history export: its answers are suggestions, so nothing in it proves what the user said.
const APP_EXPORT = /^\*\*Answer( \(interrupted\))?:\*\*\s*$/m;

const FIRST_PERSON = /\b(I|I['’](ve|m|d)|[Mm]y)\b/;
const FIRST_PERSON_SPOKEN = /\b(I|I['’](ve|m|d)|[Mm]y|[Ww]e|[Ww]e['’]ve|[Oo]ur)\b/;
const EXPERIENCE =
    /\b(built|build|led|lead|designed|developed|shipped|launched|reduced|cut|increased|improved|own|owned|ran|trained|migrated|created|founded|managed|worked|work|wrote|published|studied|responsible|delivered|implemented|introduced|saved|grew|joined|moved|measured|tested)\b/i;

// Wishes, guesses and hypotheticals ("I would like to lead a team", "If I built this again") say nothing about what was done.
const NOT_DONE = /\b(would|could|should|might|maybe|perhaps|if (I|we)|I (think|guess|hope|want|plan))\b|\bI['’]d\b/i;

// First-person text counts only in the user's own papers: the Prep Brief, a file with his name on it, or one whose name
// says nothing but "cv", "notes" and the like. "I" in anna_cv.pdf or an interviewer's profile is somebody else.
const PREP_BRIEF = 'Pre-meeting notes';
const OWN_WORD = /^(my|me|own|about|cv\d*|resume|résumé|notes?|prep|draft|final|v?\d+|en|fi)$/i;
function isOwnPaper(name) {
    if (name === PREP_BRIEF) return true;
    const words = name
        .replace(/\.[^.]+$/, '')
        .split(/[^\p{L}\p{N}]+/u)
        .filter(Boolean);
    return words.some(w => /^hasse/i.test(w)) || words.every(w => OWN_WORD.test(w));
}

const tidy = text =>
    text
        .replace(/^\s*(?:[-*•]|\d+[.)])\s+/, '')
        .replace(/\*\*/g, '')
        .replace(/\s+/g, ' ')
        .trim();
const sentences = text => tidy(text).split(/(?<=[.!?])\s+/);

// Labels that structure notes; they are not people talking.
const NOT_A_SPEAKER = /^(q|a|question|answer|note|notes|goal|example|summary|topic)$/i;

// [{ speaker, text }] when the text is a transcript (two or more speakers, each heard more than once), otherwise null.
function parseTranscript(text) {
    const turns = [];
    for (const line of text.replace(/<v ([^>]+)>/g, '$1: ').split('\n')) {
        const labelled = LABELLED.exec(line);
        const alone = labelled ? null : SPEAKER_LINE.exec(line);
        if (labelled || alone) turns.push({ speaker: (labelled || alone)[1].trim(), text: labelled?.[2] || '' });
        else if (turns.length && line.trim()) turns.at(-1).text += ` ${line.trim()}`;
    }
    const counts = new Map();
    for (const { speaker } of turns) if (!NOT_A_SPEAKER.test(speaker)) counts.set(speaker, (counts.get(speaker) || 0) + 1);
    return [...counts.values()].filter(n => n >= 2).length >= 2 ? turns : null;
}

function explicitFacts(text) {
    const facts = [];
    let inside = false;
    for (const line of text.split('\n')) {
        if (FACTS_HEADING.test(line)) inside = true;
        else if (ANY_HEADING.test(line)) inside = false;
        else if (inside && line.trim()) facts.push(tidy(line));
    }
    return facts;
}

function experienceScore(sentence) {
    return (/\d/.test(sentence) ? 1 : 0) + (EXPERIENCE.test(sentence) ? 2 : 0);
}

// items: [{ name, text }] -> [{ text, source }], explicit facts first, then the most concrete statements.
function extractFacts(items) {
    const explicit = [];
    const found = [];
    for (const { name, text } of items) {
        if (APP_EXPORT.test(text)) continue;
        if (/my[ _-]?facts/i.test(name)) {
            explicit.push(
                ...text
                    .split('\n')
                    .filter(l => l.trim() && !ANY_HEADING.test(l))
                    .map(l => ({ text: tidy(l), source: name }))
            );
            continue;
        }
        const listed = explicitFacts(text);
        explicit.push(...listed.map(t => ({ text: t, source: name })));

        const transcript = parseTranscript(text);
        if (!transcript && !isOwnPaper(name)) continue;
        const own = transcript ? transcript.filter(t => USER_SPEAKER.test(t.speaker)).map(t => t.text) : text.split('\n');
        const firstPerson = transcript ? FIRST_PERSON_SPOKEN : FIRST_PERSON;
        for (const sentence of own.flatMap(sentences)) {
            const score = experienceScore(sentence);
            if (score < 2 || sentence.length < 25 || sentence.endsWith('?') || !firstPerson.test(sentence) || NOT_DONE.test(sentence)) continue;
            found.push({ text: sentence, source: name, score });
        }
    }
    found.sort((a, b) => b.score - a.score); // stable: material order within the same score

    const seen = new Set();
    const facts = [];
    let chars = 0;
    for (const fact of [...explicit, ...found]) {
        const text = fact.text.length > MAX_FACT_CHARS ? `${fact.text.slice(0, MAX_FACT_CHARS - 1).trimEnd()}…` : fact.text;
        const key = text.toLowerCase();
        if (!text || seen.has(key)) continue;
        if (facts.length >= MAX_FACTS || chars + text.length > MAX_FACTS_CHARS) break;
        seen.add(key);
        chars += text.length;
        facts.push({ text, source: fact.source });
    }
    return facts;
}


// Files uploaded to the My Facts card are about the user, whatever their name. First-person statements count, and so do
// third-person or verb-first CV lines ("Led the search team of 12", "Hasse built ..."). Lines in a "My facts" section
// or a file named my-facts come first, as for prep materials.
const THIRD_PERSON = /^(?:(?:he|she|hasse)\b|(?:[a-z]+ed|led|built|ran|wrote|made|won|taught|sold|oversaw|grew|drove)\b)/i;
function extractAboutMeFacts(items) {
    const explicit = [];
    const found = [];
    for (const { name, text } of items) {
        if (APP_EXPORT.test(text)) continue;
        if (/my[ _-]?facts/i.test(name)) {
            explicit.push(...text.split('\n').filter(l => l.trim() && !ANY_HEADING.test(l)).map(l => ({ text: tidy(l), source: name })));
            continue;
        }
        explicit.push(...explicitFacts(text).map(t => ({ text: t, source: name })));
        for (const sentence of text.split('\n').flatMap(sentences)) {
            const score = experienceScore(sentence);
            if (score < 2 || sentence.length < 25 || sentence.endsWith('?') || NOT_DONE.test(sentence)) continue;
            if (!FIRST_PERSON_SPOKEN.test(sentence) && !THIRD_PERSON.test(sentence)) continue;
            found.push({ text: sentence, source: name, score });
        }
    }
    found.sort((a, b) => b.score - a.score);
    const seen = new Set();
    const facts = [];
    for (const fact of [...explicit, ...found]) {
        const text = fact.text.length > MAX_FACT_CHARS ? `${fact.text.slice(0, MAX_FACT_CHARS - 1).trimEnd()}…` : fact.text;
        const key = text.toLowerCase();
        if (!text || seen.has(key)) continue;
        seen.add(key);
        facts.push({ text, source: fact.source });
    }
    return facts;
}

module.exports = { extractAboutMeFacts, PREP_BRIEF, extractFacts, parseTranscript, MAX_FACTS, MAX_FACTS_CHARS, MAX_FACT_CHARS };
