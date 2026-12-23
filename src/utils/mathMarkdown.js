// Markdown + KaTeX rendering shared by the answer view and the history view.
// Classic script in the renderer (window.DiscussantMarkdown) and CommonJS for unit tests.
(function (root, factory) {
    if (typeof module === 'object' && module.exports) module.exports = factory();
    else root.DiscussantMarkdown = factory();
})(typeof self !== 'undefined' ? self : this, function () {
    // Untrusted model output: bound what a formula may expand to or draw.
    const KATEX_LIMITS = { maxSize: 10, maxExpand: 100, trust: false, strict: 'ignore' };
    const MATH_RE = /DISCUSSANTMATHPLACEHOLDER(\d+)END/g;

    const escapeHtml = text => String(text ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    const escapeAttr = text => escapeHtml(text).replace(/"/g, '&quot;');

    const isBlank = line => !line.trim();
    const isIndentedCode = line => /^( {4}|\t)/.test(line) && !isBlank(line);

    // Replaces fenced (``` and ~~~, also unterminated) and indented code blocks with placeholders.
    function protectBlocks(text, keep) {
        const lines = text.split('\n');
        const out = [];
        let prevBlank = true;
        let inList = false;
        let i = 0;
        while (i < lines.length) {
            const line = lines[i];
            const fence = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
            if (fence && !(fence[1][0] === '`' && fence[2].includes('`'))) {
                const mark = fence[1][0];
                let end = i + 1;
                const closing = new RegExp(`^ {0,3}\\${mark}{${fence[1].length},}\\s*$`);
                while (end < lines.length && !closing.test(lines[end])) end++;
                // An unterminated fence runs to the end of the text, which is how a streaming answer looks mid-block.
                const last = Math.min(end, lines.length - 1);
                out.push(keep(lines.slice(i, last + 1).join('\n')));
                i = last + 1;
                prevBlank = false;
                continue;
            }
            if (isIndentedCode(line) && prevBlank && !inList) {
                let end = i;
                while (end + 1 < lines.length && (isIndentedCode(lines[end + 1]) || (isBlank(lines[end + 1]) && end + 2 < lines.length && isIndentedCode(lines[end + 2])))) end++;
                out.push(keep(lines.slice(i, end + 1).join('\n')));
                i = end + 1;
                prevBlank = false;
                continue;
            }
            if (/^ {0,3}([-*+]|\d{1,9}[.)])\s/.test(line)) inList = true;
            else if (!isBlank(line) && !/^\s/.test(line)) inList = false;
            prevBlank = isBlank(line);
            out.push(line);
            i++;
        }
        return out.join('\n');
    }

    // Returns { text, blocks, sources }: text with every formula replaced by a placeholder, the rendered KaTeX
    // for each, and the original source of each (used if a placeholder ends up inside an HTML attribute).
    function prepareMath(content, katex) {
        const text = String(content ?? '');
        if (!katex) return { text, blocks: [], sources: [] };
        const blocks = [];
        const sources = [];
        const stash = (expr, displayMode, raw) => {
            const idx = blocks.length;
            try {
                blocks.push(katex.renderToString(expr.trim(), { displayMode, throwOnError: false, output: 'html', ...KATEX_LIMITS }));
            } catch {
                blocks.push(escapeHtml(expr));
            }
            sources.push(raw);
            return `DISCUSSANTMATHPLACEHOLDER${idx}END`;
        };

        const codeStash = [];
        const keepCode = code => {
            codeStash.push(code);
            return `DISCUSSANTCODEPLACEHOLDER${codeStash.length - 1}END`;
        };
        let out = protectBlocks(text, keepCode);
        out = out.replace(/(``[^\n]+?``(?!`)|`[^`\n]+`)/g, keepCode);
        out = out.replace(/\$\$([\s\S]+?)\$\$/g, (m, e) => stash(e, true, m));
        out = out.replace(/\\\[([\s\S]+?)\\\]/g, (m, e) => stash(e, true, m));
        out = out.replace(/\\\(([\s\S]+?)\\\)/g, (m, e) => stash(e, false, m));
        // Inline $...$: avoid matching plain currency like $50 or $100K
        out = out.replace(/(^|[^\\$])\$(?!\s)([^$\n]+?)(?<!\s)\$(?!\d)/g, (m, pre, expr) => {
            if (/^[\d,]+(?:\.\d+)?[kKmMbB]?$/.test(expr.trim())) return m;
            return pre + stash(expr, false, m.slice(pre.length));
        });
        out = out.replace(/DISCUSSANTCODEPLACEHOLDER(\d+)END/g, (_, i) => codeStash[Number(i)]);
        return { text: out, blocks, sources };
    }

    // Puts the rendered formulas into sanitized HTML. Only text positions get KaTeX markup; a placeholder inside a
    // tag (a link target or title containing "$...$") gets its original source back, so no attribute is ever broken.
    function restoreMath(html, { blocks, sources }) {
        if (!blocks.length) return html;
        return String(html)
            .split(/(<(?:"[^"]*"|'[^']*'|[^>"'])*>)/)
            .map((part, i) =>
                i % 2
                    ? part.replace(MATH_RE, (_, n) => escapeAttr(sources[Number(n)] ?? ''))
                    : part.replace(MATH_RE, (_, n) => blocks[Number(n)] ?? '')
            )
            .join('');
    }

    // markdown -> math placeholders -> marked -> sanitize -> KaTeX. `sanitize` must be DOMPurify.sanitize or equivalent.
    function renderMarkdownWithMath(content, { marked, sanitize, katex }) {
        marked.setOptions({ breaks: true, gfm: true });
        const prepared = prepareMath(content, katex);
        return restoreMath(sanitize(marked.parse(prepared.text)), prepared);
    }

    return { KATEX_LIMITS, prepareMath, restoreMath, renderMarkdownWithMath };
});
