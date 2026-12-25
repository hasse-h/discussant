// Names and domain terms the speech recogniser should expect, taken from My Facts and the prep materials, plus a small
// correction for the ways it still mishears the user's name.

const DEFAULT_TERMS = ['Hasse', 'Hallström', 'QuTwo', 'Synderesis', 'Zalando', 'twoday', 'Mehiläinen', 'Whitsun'];
const MAX_TERMS = 100;
const MAX_TERM_CHARS = 40;
const MAX_NAME_WORDS = 3;

// Lower-case jargon has no capital to recognise it by; listed terms are used only when the materials mention them.
const DOMAIN_TERMS = [
    'pgvector', 'embeddings', 'reranking', 'query expansion', 'inverse propensity scoring', 'propensity', 'counterfactual', 'off-policy', 'doubly robust',
    'learning to rank', 'position bias', 'selection bias', 'hybrid search', 'vector search', 'semantic search', 'retrieval', 'recall', 'precision',
    'transformer', 'self-attention', 'tokenizer', 'fine-tuning', 'quantization', 'distillation', 'guardrails', 'observability', 'idempotency',
    'sharding', 'autoscaling', 'data residency', 'human oversight',
]; // prettier-ignore

// Capitalised for their position, not because they are names.
const COMMON = new Set(
    (
        'a an the and or but so because if when while that this these those there here what which who whose whom why how where ' +
        'i me my we our us you your he she it its they their his her as at by for from in into of on to with without about over under after before ' +
        'is are was were be been am do does did have has had can could would will should may might must not no yes ok okay ' +
        'also then than now just more most many much some any all both each every other another such same only very too ' +
        'built build led lead designed developed shipped launched reduced cut increased improved own owned ran run trained migrated created founded ' +
        'managed worked work wrote published studied responsible delivered implemented introduced saved grew joined moved measured tested used use using ' +
        'add ask avoid check choose combine compare consider describe discuss explain find fix focus give keep know let make mention prepare read say see show start tell think try watch ' +
        'question questions answer answers example examples note notes summary topic topics goal goals agenda overview background experience education skills projects project ' +
        'facts role team company interview meeting notes prep first second third last next new old good best main key today tomorrow yesterday ' +
        'monday tuesday wednesday thursday friday saturday sunday january february march april june july august september october november december ' +
        'source name date time page chapter section figure table hi hello thanks dear'
    ).split(' ')
);

const isDistinctive = word => /\p{L}.*\p{Lu}|\p{Lu}.*\d|\p{L}+\d/u.test(word) && !/^\d/.test(word); // QuTwo, BM25, NDCG
const isCapitalised = word => /^\p{Lu}[\p{L}\p{M}'’&.-]*\p{L}$/u.test(word);
const bare = word => word.replace(/['’]s$/u, '');
const fold = text => text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();

function texts(source) {
    const list = Array.isArray(source) ? source : [source];
    return list.map(item => (typeof item === 'string' ? item : item?.text)).filter(text => typeof text === 'string' && text);
}

// Names in one text, each counted once per mention. A capital that only opens a sentence counts if the word is written that way elsewhere too.
function properNouns(text) {
    const counts = new Map();
    const openers = new Map();
    const add = (map, term) => map.set(term, (map.get(term) || 0) + 1);

    for (const sentence of text.replace(/[*_`#>|]+/g, ' ').split(/(?<=[.!?:;])\s+|\n+|\s[-–—•]\s|["“”()[\]]/u)) {
        const words = sentence.trim().split(/\s+/).filter(Boolean);
        let name = [];
        const flush = () => {
            if (name.length) add(counts, name.join(' '));
            name = [];
        };
        words.forEach((raw, i) => {
            const word = bare(raw.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, ''));
            const endsHere = /[^\p{L}\p{N}]$/u.test(raw);
            const named = word.length > 1 && !COMMON.has(word.toLowerCase()) && (isDistinctive(word) || isCapitalised(word));
            if (!named) return flush();
            if (i === 0 && !isDistinctive(word)) {
                const next = words[1]?.replace(/[^\p{L}\p{N}]+$/u, '');
                const startsName = !endsHere && next && !COMMON.has(next.toLowerCase()) && isCapitalised(next);
                if (!startsName) return void add(openers, word);
            }
            if (name.length === MAX_NAME_WORDS) flush();
            name.push(word);
            if (endsHere) flush();
        });
        flush();
    }
    const known = new Set([...counts.keys()].flatMap(term => term.split(' ')));
    for (const [word, n] of openers) if (n > 1 || known.has(word)) counts.set(word, (counts.get(word) || 0) + n);
    return counts;
}

function rankedNames(list) {
    const total = new Map();
    for (const text of list) for (const [term, n] of properNouns(text)) total.set(term, (total.get(term) || 0) + n);
    return [...total].sort((a, b) => b[1] - a[1]).map(([term]) => term);
}

/**
 * myFacts, prepMaterials: a string, or a list of strings or { text }. Returns the terms, most important first: built-in and extra
 * terms, names from My Facts, names from the prep materials (most mentioned first), then domain terms the materials use.
 */
function extractSttGlossary({ myFacts = [], prepMaterials = [], extraTerms = [] } = {}) {
    const facts = texts(myFacts);
    const prep = texts(prepMaterials);
    const everything = [...facts, ...prep].join('\n').toLowerCase();
    const domain = DOMAIN_TERMS.filter(term => everything.includes(term));

    const seen = new Set();
    const glossary = [];
    for (const raw of [...DEFAULT_TERMS, ...extraTerms, ...rankedNames(facts), ...rankedNames(prep), ...domain]) {
        const term = String(raw ?? '')
            .replace(/\s+/g, ' ')
            .trim();
        const key = term.toLowerCase();
        if (!term || term.length > MAX_TERM_CHARS || seen.has(key)) continue;
        seen.add(key);
        glossary.push(term);
        if (glossary.length === MAX_TERMS) break;
    }
    return glossary;
}

// How "Hasse" comes out of the recogniser. `odd` forms are no English words; `words` are, so they need a clear form of address.
const MISHEARD = { Hasse: { odd: 'hase|haas|haase|hasa|hassa|hassah|hassy', words: 'has|haze|hus' } };
const GREETING = 'hi|hello|hey|hej|hei|moi|thanks|thank you|welcome|good (?:morning|afternoon|evening)|goodbye|bye|dear';

function addressRules(name, { odd, words }) {
    const end = String.raw`(?=\s*(?:[,.!?;]|$))`;
    return [
        // "Hi Hase, nice to meet you", "Hi Hase nice to ..."
        [new RegExp(String.raw`\b((?:${GREETING}),?\s+)(?:${odd})\b(?!['’])`, 'giu'), `$1${name}`],
        // "Hi has, good evening" but not "Hi, has anyone ..."
        [new RegExp(String.raw`\b((?:${GREETING})\s+)(?:${words})\b${end}`, 'giu'), `$1${name}`],
        // "That's all for today, Hase." and "Hase, what do you think?"
        [new RegExp(String.raw`((?:^|[,.!?;]\s)\s*)(?:${odd.replace(/\b[a-z]/g, c => c.toUpperCase())}|Has)${end}`, 'gu'), `$1${name}`],
    ];
}
const RULES = Object.fromEntries(Object.entries(MISHEARD).map(([name, forms]) => [name, addressRules(name, forms)]));

// Returns text => corrected text. Changes only what cannot be ordinary English: a misheard name used to address someone, and
// the spelling of glossary words that have an accent or an inner capital ("hallstrom" -> "Hallström", "qutwo" -> "QuTwo").
function createNameCorrector(glossary) {
    const rules = glossary.flatMap(term => RULES[term] || []);
    const spelling = new Map();
    for (const word of glossary.flatMap(term => term.split(' '))) {
        if (word.length < 5 || !/^\p{L}+$/u.test(word)) continue;
        const hasAccent = fold(word) !== word.toLowerCase();
        const hasInnerCapital = /\p{Ll}\p{Lu}/u.test(word);
        if (hasAccent || hasInnerCapital) spelling.set(fold(word), word);
    }
    if (glossary.includes('QuTwo')) rules.push([/\b(?:cue|qu|queue)[ -]two\b/gi, 'QuTwo']);
    return text => {
        let out = String(text ?? '');
        for (const [pattern, replacement] of rules) out = out.replace(pattern, replacement);
        return spelling.size ? out.replace(/\p{L}[\p{L}\p{M}]*/gu, word => spelling.get(fold(word)) ?? word) : out;
    };
}

module.exports = { DEFAULT_TERMS, MAX_TERMS, extractSttGlossary, createNameCorrector };
