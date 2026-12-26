// Mermaid diagrams in answers: finding the blocks, rendering with one repair attempt, zoom and export sizes. No DOM here;
// components/views/diagramViewer.js draws them.
// Classic script in the renderer (window.DiscussantDiagrams) and CommonJS for the main process and unit tests.
(function (root, factory) {
    if (typeof module === 'object' && module.exports) module.exports = factory();
    else root.DiscussantDiagrams = factory();
})(typeof self !== 'undefined' ? self : this, function () {
    const FONT = '"Inter", -apple-system, BlinkMacSystemFont, system-ui, sans-serif'; // --font: labels are measured with the font they are shown in
    const BACKGROUND = '#121212';
    const MERMAID_CONFIG = {
        startOnLoad: false,
        securityLevel: 'strict', // model output is untrusted: no scripts, click handlers or HTML in labels
        suppressErrorRendering: true,
        theme: 'dark',
        fontFamily: FONT,
        // Labels as SVG text instead of HTML: exported files then open everywhere and can be drawn on a canvas.
        htmlLabels: false,
        flowchart: { htmlLabels: false },
        themeVariables: {
            darkMode: true,
            background: BACKGROUND,
            fontFamily: FONT,
            fontSize: '15px',
            primaryColor: '#1e293b',
            primaryTextColor: '#f5f5f5',
            primaryBorderColor: '#60a5fa',
            secondaryColor: '#27272a',
            secondaryTextColor: '#f5f5f5',
            tertiaryColor: '#1a1a1a',
            tertiaryTextColor: '#f5f5f5',
            textColor: '#f5f5f5',
            lineColor: '#a3a3a3',
            edgeLabelBackground: '#262626',
            clusterBkg: '#1a1a1a',
            clusterBorder: '#525252',
            titleColor: '#f5f5f5',
        },
    };
    const MIN_ZOOM = 0.1;
    const MAX_ZOOM = 8;
    const PNG_SCALE = 3;
    const MAX_CANVAS_SIDE = 8192;
    const MAX_FIX_CHARS = 20000;

    const normalise = source =>
        String(source ?? '')
            .replace(/\r\n?/g, '\n')
            .trim();

    // ---- Labels are drawn as plain SVG text: LaTeX in them would show as "\\frac{1}{N}", so it is written out ----

    const SYMBOLS = {
        cdot: '·', times: '×', div: '÷', pm: '±', sum: '∑', prod: '∏', int: '∫', partial: '∂', nabla: '∇', infty: '∞',
        leq: '≤', le: '≤', geq: '≥', ge: '≥', neq: '≠', ne: '≠', approx: '≈', sim: '~', propto: '∝', in: '∈',
        to: '→', rightarrow: '→', leftarrow: '←', Rightarrow: '⇒', ldots: '…', dots: '…', cdots: '…',
        mid: ' given ', ell: 'l', lvert: '|', rvert: '|', lbrace: '', rbrace: '', quad: ' ', qquad: ' ', left: '', right: '',
        alpha: 'α', beta: 'β', gamma: 'γ', delta: 'δ', epsilon: 'ε', varepsilon: 'ε', eta: 'η', theta: 'θ', kappa: 'κ', lambda: 'λ', mu: 'μ',
        pi: 'π', rho: 'ρ', sigma: 'σ', tau: 'τ', phi: 'φ', varphi: 'φ', chi: 'χ', psi: 'ψ', omega: 'ω',
        Gamma: 'Γ', Delta: 'Δ', Theta: 'Θ', Lambda: 'Λ', Pi: 'Π', Sigma: 'Σ', Phi: 'Φ', Psi: 'Ψ', Omega: 'Ω',
    }; // prettier-ignore
    const WRAPPERS = 'text|textbf|textit|mathrm|mathbf|mathit|mathsf|mathcal|mathbb|boldsymbol|operatorname|hat|bar|tilde|vec|overline|underline';
    const LATEX_COMMAND = new RegExp(`\\\\(${WRAPPERS}|[dt]?frac|sqrt|${Object.keys(SYMBOLS).join('|')})(?![a-zA-Z])`);
    const grouped = t => (/[\s+\-·×/=]/.test(t.trim()) ? `(${t.trim()})` : t.trim());

    function plainMath(latex) {
        let t = latex.replace(/\\\\(?=[a-zA-Z,;:!{}|])/g, '\\'); // models escape the backslash inside a quoted label
        for (let before = ''; before !== t;) {
            before = t;
            t = t
                .replace(new RegExp(`\\\\(?:${WRAPPERS})\\s*\\{([^{}]*)\\}`, 'g'), '$1')
                .replace(/([_^])\{([^{}]*)\}/g, (_, mark, inner) => mark + grouped(inner))
                .replace(/\\[dt]?frac\s*\{([^{}]*)\}\s*\{([^{}]*)\}/g, (_, a, b) => `(${grouped(a)} / ${grouped(b)})`)
                .replace(/\\sqrt\s*\{([^{}]*)\}/g, (_, a) => `√(${a.trim()})`);
        }
        return t
            .replace(/\\([{}|])/g, '$1')
            .replace(/\\[,;:!]/g, ' ')
            .replace(/\\([a-zA-Z]+)/g, (_, name) => SYMBOLS[name] ?? (new RegExp(`^(${WRAPPERS})$`).test(name) ? '' : name))
            .replace(/[{}]/g, '')
            .replace(/ {2,}/g, ' ')
            .trim()
            .replace(/^\(([^()]*)\)$/, '$1'); // a fraction that stands alone needs no brackets
    }

    // As in Markdown maths: no space inside the dollars and no digit behind them, so "$5 to $10" stays an amount of money.
    const INLINE_MATH = /\$\$([^$"\n]+)\$\$|\$(?!\s)([^$"\n]*[^$"\s])\$(?!\d)|\\{1,2}\(([^"\n]+?)\\{1,2}\)/g;

    function plainLabels(source) {
        return String(source ?? '')
            .replace(INLINE_MATH, (whole, display, inline, paren) => {
                const latex = display ?? inline ?? paren;
                return latex.includes('--') || latex.includes('->') ? whole : plainMath(latex);
            })
            .replace(/"[^"\n]*"/g, label => (LATEX_COMMAND.test(label) ? `"${plainMath(label.slice(1, -1))}"` : label));
    }

    // Every ```mermaid block: { source, closed, start, end } with start/end as line numbers of its content. A block that is
    // not closed yet is what a streaming answer looks like halfway through a diagram.
    function extractMermaidBlocks(markdown) {
        const lines = String(markdown ?? '').split('\n');
        const blocks = [];
        for (let i = 0; i < lines.length; i++) {
            const open = /^ {0,3}(`{3,}|~{3,})\s*([^\s`]*)/.exec(lines[i]);
            if (!open) continue;
            const closing = new RegExp(`^ {0,3}\\${open[1][0]}{${open[1].length},}\\s*$`);
            let end = i + 1;
            while (end < lines.length && !closing.test(lines[end])) end++;
            if (/^mermaid$/i.test(open[2])) {
                blocks.push({ source: normalise(lines.slice(i + 1, end).join('\n')), closed: end < lines.length, start: i + 1, end });
            }
            i = end;
        }
        return blocks;
    }

    // Swaps the source of one diagram; everything else stays as it is.
    function replaceDiagram(markdown, broken, fixed) {
        const wanted = normalise(broken);
        const lines = String(markdown ?? '').split('\n');
        for (const block of extractMermaidBlocks(markdown).reverse()) {
            if (block.source === wanted) lines.splice(block.start, block.end - block.start, ...normalise(fixed).split('\n'));
        }
        return lines.join('\n');
    }

    // fixes: Map of broken source -> fixed source.
    function applyDiagramFixes(markdown, fixes) {
        let out = markdown;
        if (typeof out === 'string' && fixes) for (const [broken, fixed] of fixes) out = replaceDiagram(out, broken, fixed);
        return out;
    }

    const errorText = error => String(error?.message ?? error ?? 'Unknown error').slice(0, 2000);

    /**
     * getMermaid() -> mermaid, requestFix({ source, error }) -> Promise<{ success, source }>, onFixed?(broken, fixed).
     * render(source) resolves to { ok: true, svg, source } or { ok: false, source, error }. A diagram that does not render is
     * sent to the model once; the result is kept, so re-rendering the answer never asks again.
     */
    function createDiagramRenderer({ getMermaid, requestFix, onFixed = () => {} }) {
        const results = new Map();
        let initialised = false;
        let nextId = 0;

        async function draw(source) {
            const mermaid = getMermaid();
            if (!mermaid) throw new Error('Mermaid is not loaded');
            if (!initialised) {
                mermaid.initialize(MERMAID_CONFIG);
                initialised = true;
            }
            const { svg } = await mermaid.render(`whitsun-diagram-${++nextId}`, source);
            return svg;
        }

        async function drawWithRepair(source) {
            const plain = plainLabels(source);
            let firstError;
            try {
                return { ok: true, source: plain, svg: await draw(plain) };
            } catch (error) {
                firstError = error;
            }
            try {
                const reply = await requestFix({ source: plain, error: errorText(firstError) });
                const fixed = plainLabels(normalise(reply?.success ? reply.source : ''));
                if (fixed && fixed !== plain) {
                    const svg = await draw(fixed);
                    const result = { ok: true, source: fixed, svg };
                    results.set(fixed, Promise.resolve(result)); // the answer is rendered again with this source
                    onFixed(source, fixed);
                    return result;
                }
            } catch (error) {
                console.warn('The repaired diagram could not be rendered:', errorText(error));
            }
            return { ok: false, source, error: errorText(firstError) };
        }

        return {
            render(raw) {
                const source = normalise(raw);
                if (!results.has(source)) results.set(source, drawWithRepair(source));
                return results.get(source);
            },
        };
    }

    const clampZoom = zoom => Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, zoom));

    // The view { zoom, x, y } that shows a whole diagram, centred, enlarged at most to maxZoom.
    function fitView(size, viewport, maxZoom = 1) {
        const zoom = clampZoom(Math.min(maxZoom, viewport.width / size.width, viewport.height / size.height));
        return { zoom, x: (viewport.width - size.width * zoom) / 2, y: (viewport.height - size.height * zoom) / 2 };
    }

    // Zooms by `factor` and keeps the point under the pointer where it is.
    function zoomAt(view, factor, point) {
        const zoom = clampZoom(view.zoom * factor);
        const ratio = zoom / view.zoom;
        return { zoom, x: point.x - (point.x - view.x) * ratio, y: point.y - (point.y - view.y) * ratio };
    }

    // Pixels for a PNG: sharp on a high-density screen, within what a canvas can hold.
    function pngSize({ width, height }, scale = PNG_SCALE) {
        const s = Math.min(scale, MAX_CANVAS_SIDE / width, MAX_CANVAS_SIDE / height);
        return { width: Math.max(1, Math.round(width * s)), height: Math.max(1, Math.round(height * s)) };
    }

    return {
        BACKGROUND,
        MERMAID_CONFIG,
        MAX_FIX_CHARS,
        plainLabels,
        extractMermaidBlocks,
        replaceDiagram,
        applyDiagramFixes,
        createDiagramRenderer,
        clampZoom,
        fitView,
        zoomAt,
        pngSize,
    };
});
