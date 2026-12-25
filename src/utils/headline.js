// Keeps the headline of an answer within its word limit when it is shown. The stored answer is never changed.
// Classic script in the renderer (window.DiscussantHeadline) and CommonJS for unit tests.
(function (root, factory) {
    if (typeof module === 'object' && module.exports) module.exports = factory();
    else root.DiscussantHeadline = factory();
})(typeof self !== 'undefined' ? self : this, function () {
    const MAX_HEADLINE_WORDS = 20;
    const MIN_CLAUSE_WORDS = 10; // a cut at a comma must leave at least this much of the headline
    const SHORT_BOLD_WORDS = 4; // "**Yes**, because ...": fewer bold words than this only open the headline sentence
    // Words that cannot end a headline ("... because it is the").
    const DANGLING =
        /^(?:a|an|the|and|or|but|so|because|since|as|of|to|in|on|at|by|for|from|with|without|over|than|that|which|when|while|if|is|are|was|were|be|its?|their|our|my|your|not|into|per|via)$/i;

    // The other profiles answer in one to three ready-to-say sentences, which have no headline.
    const hasHeadlineLimit = profile => profile === 'discussant' || profile === 'interview' || !profile;

    const wordsOf = text => text.trim().split(/\s+/).filter(Boolean);
    // An odd number of $ or ` means the cut went through a formula or code, which would break the rendering.
    const isBalanced = text => ['$', '`', '**'].every(mark => (text.split(mark).length - 1) % 2 === 0);

    // At most `max` words, ending at a clause if there is a late enough one. null when no clean cut exists.
    function trimWords(text, max) {
        const kept = wordsOf(text).slice(0, max);
        for (let i = kept.length; i >= MIN_CLAUSE_WORDS; i--) {
            if (/[,;:.!?]$/.test(kept[i - 1]) && isBalanced(kept.slice(0, i).join(' '))) {
                kept.length = i;
                break;
            }
        }
        while (kept.length && (DANGLING.test(kept.at(-1)) || /^[-–—]+$/.test(kept.at(-1)) || !isBalanced(kept.join(' ')))) kept.pop();
        if (!kept.length) return null;
        return `${kept.join(' ').replace(/[\s,;:.!?–—-]+$/, '')}…`;
    }

    // Shortens the bold opening of a Markdown answer to maxWords. Works on a half-streamed answer too: the cut depends only
    // on the first maxWords words, so the headline does not change while the rest arrives.
    function capHeadline(markdown, maxWords = MAX_HEADLINE_WORDS) {
        if (typeof markdown !== 'string') return markdown;
        const opening = /^(\s*(?:#{1,6}[ \t]+)?)\*\*(?!\*)([^\n]*?)(\*\*|\n|$)/.exec(markdown);
        if (!opening) return markdown;
        const [matched, lead, bold, end] = opening;
        const rest = markdown.slice(matched.length);

        if (end !== '**' || wordsOf(bold).length >= SHORT_BOLD_WORDS) {
            if (wordsOf(bold).length <= maxWords) return markdown;
            const short = trimWords(bold, maxWords);
            return short === null ? markdown : `${lead}**${short}**${end === '**' ? rest : end + rest}`;
        }

        const line = markdown.slice(lead.length).split('\n', 1)[0];
        const sentence = /^.*?[.!?](?=\s|$)/.exec(line)?.[0] ?? line;
        if (wordsOf(sentence).length <= maxWords) return markdown;
        const short = trimWords(sentence, maxWords);
        return short === null ? markdown : lead + short + markdown.slice(lead.length + sentence.length);
    }

    return { MAX_HEADLINE_WORDS, hasHeadlineLimit, capHeadline };
});
