const test = require('node:test');
const assert = require('node:assert/strict');
const katex = require('../src/assets/katex/katex.min.js');
const marked = require('../src/assets/marked-4.3.0.min.js');
const { prepareMath, restoreMath, renderMarkdownWithMath, KATEX_LIMITS } = require('../src/utils/mathMarkdown');

const render = md => renderMarkdownWithMath(md, { marked, sanitize: html => html, katex });

test('A5a: a formula inside a link target is not spliced into the attribute', () => {
    const html = render('[link](http://a.example/$y$) and $x^2$');
    assert.match(html, /<a href="http:\/\/a\.example\/\$y\$">link<\/a>/, 'the original URL is restored in the attribute');
    assert.ok(!html.includes('DISCUSSANTMATHPLACEHOLDER'));
    assert.equal((html.match(/class="katex"/g) || []).length, 1, 'only the text-position formula is rendered');
    const attrs = html.match(/<a [^>]*>/)[0];
    assert.ok(!attrs.includes('katex'));
});

test('A5a: titles and alt text with formulas keep valid attributes', () => {
    const html = render('![chart $a$](http://x/img.png "cost $b$")');
    assert.ok(!html.includes('DISCUSSANTMATHPLACEHOLDER'));
    const tag = html.match(/<img [^>]*>/)[0];
    assert.match(tag, /alt="chart \$a\$"/);
    assert.match(tag, /title="cost \$b\$"/);
    assert.doesNotMatch(tag, /katex/);
});

test('A5a: restoreMath escapes a source that contains quotes', () => {
    const out = restoreMath('<a title="DISCUSSANTMATHPLACEHOLDER0END">t</a>', { blocks: ['<b>x</b>'], sources: ['$a"b$'] });
    assert.equal(out, '<a title="$a&quot;b$">t</a>');
});

test('A5b: KaTeX is called with size and expansion limits', () => {
    assert.deepEqual(KATEX_LIMITS, { maxSize: 10, maxExpand: 100, trust: false, strict: 'ignore' });
    const html = render('$\\rule{999em}{999em}$');
    assert.doesNotMatch(html, /height:\s*999em/);
    const seen = [];
    prepareMath('$x$', { renderToString: (expr, opts) => (seen.push(opts), 'x') });
    assert.equal(seen[0].maxSize, 10);
    assert.equal(seen[0].maxExpand, 100);
    assert.equal(seen[0].trust, false);
    assert.equal(seen[0].strict, 'ignore');
});

test('A5c: math inside ``` and ~~~ fences stays untouched', () => {
    for (const fence of ['```', '~~~']) {
        const md = `Before $a$\n\n${fence}js\nconst price = '$x$ and $y$';\n${fence}\n\nAfter`;
        const { text, blocks } = prepareMath(md, katex);
        assert.equal(blocks.length, 1, fence);
        assert.ok(text.includes("const price = '$x$ and $y$';"), fence);
    }
});

test('A5c: an unterminated fence (streaming) protects the rest of the text', () => {
    const { text, blocks } = prepareMath('Intro $a$\n\n```python\nx = "$b$"\nprint($c$)', katex);
    assert.equal(blocks.length, 1);
    assert.ok(text.includes('x = "$b$"\nprint($c$)'));
    const tilde = prepareMath('~~~\n$b$', katex);
    assert.equal(tilde.blocks.length, 0);
});

test('A5c: indented code blocks are protected, list continuations are not', () => {
    const code = prepareMath('Example:\n\n    cost = $5 + $6\n    f($x$)\n\nThen $y$.', katex);
    assert.equal(code.blocks.length, 1, 'only the $y$ outside the code block');
    assert.ok(code.text.includes('    f($x$)'));
    const list = prepareMath('- item\n\n    continues with $z$', katex);
    assert.equal(list.blocks.length, 1, 'indented text inside a list is a paragraph, math applies');
});

test('A5c: tilde fences render as code in the final HTML, formulas outside still render', () => {
    const html = render('~~~\n$not math$\n~~~\n\nInline $x$');
    assert.match(html, /<pre><code>\$not math\$\n<\/code><\/pre>/);
    assert.equal((html.match(/class="katex"/g) || []).length, 1);
});

test('currency is left alone; display math renders', () => {
    const { blocks } = prepareMath('It costs $50 and $100K today.', katex);
    assert.equal(blocks.length, 0);
    assert.equal(prepareMath('$$a^2+b^2$$ and \\(c\\) and \\[d\\]', katex).blocks.length, 3);
});
