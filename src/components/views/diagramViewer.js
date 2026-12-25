import { css } from '../../assets/lit-core-2.7.4.min.js';

const COPIED_MS = 1200;
const WHEEL_STEP = 1.0015; // zoom per wheel pixel
const BUTTON_STEP = 1.25;
const SVG_NS = 'http://www.w3.org/2000/svg';

export const diagramStyles = css`
    .diagram {
        margin: 0.8em 0;
        border: 1px solid var(--border-strong);
        border-radius: var(--radius-md);
        overflow: hidden;
        background: #121212;
    }

    .diagram-toolbar {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: 4px;
        padding: 4px 6px;
        background: var(--bg-surface);
        border-bottom: 1px solid var(--border);
    }

    .diagram-toolbar button {
        background: none;
        border: 1px solid var(--border);
        border-radius: var(--radius-sm);
        color: var(--text-secondary);
        cursor: pointer;
        font-family: var(--font);
        font-size: var(--font-size-xs);
        line-height: 1.4;
        padding: 2px 8px;
        user-select: none;
    }

    .diagram-toolbar button:hover {
        color: var(--text-primary);
        border-color: var(--text-muted);
    }

    .diagram-toolbar .gap {
        flex: 1;
    }

    .diagram-viewport {
        position: relative;
        height: 320px;
        overflow: hidden;
        cursor: grab;
        touch-action: none;
        user-select: none;
        /* Labels were measured with these values; what the answer text inherits would make them overflow. */
        font-weight: 400;
        letter-spacing: normal;
        line-height: normal;
    }

    .diagram-viewport.dragging {
        cursor: grabbing;
    }

    .diagram-viewport svg {
        position: absolute;
        top: 0;
        left: 0;
        display: block;
    }

    .diagram-viewport svg * {
        cursor: inherit;
        font-family: inherit;
        user-select: none;
    }

    .diagram-note {
        padding: 6px 10px;
        color: var(--text-secondary);
        font-size: var(--font-size-xs);
    }

    .diagram-note.error {
        color: var(--danger, #ef4444);
    }

    .diagram pre {
        margin: 0;
        border: none;
        border-radius: 0;
        max-height: 320px;
        overflow: auto;
    }

    dialog.diagram-full {
        width: 100vw;
        height: 100vh;
        max-width: none;
        max-height: none;
        margin: 0;
        /* The top strip belongs to the native window controls. */
        padding: 38px 0 0;
        border: none;
        background: #121212;
        -webkit-app-region: no-drag;
    }

    dialog.diagram-full[open] {
        display: flex;
        flex-direction: column;
    }

    dialog.diagram-full .diagram-viewport {
        flex: 1;
        height: auto;
    }
`;

const lib = () => window.DiscussantDiagrams;

function element(tag, className, text = '') {
    const el = document.createElement(tag);
    el.className = className;
    el.textContent = text;
    return el;
}

function button(label, title, onClick) {
    const el = element('button', '', label);
    el.type = 'button';
    el.title = title;
    el.setAttribute('aria-label', title);
    el.addEventListener('click', onClick);
    return el;
}

// Mermaid sizes its SVG to the page; this gives it the natural size from its viewBox.
function parseSvg(svgText) {
    const template = document.createElement('template');
    template.innerHTML = window.DOMPurify.sanitize(svgText, {
        USE_PROFILES: { svg: true, svgFilters: true, html: true },
        ADD_TAGS: ['foreignObject'],
        ADD_ATTR: ['dominant-baseline'],
        HTML_INTEGRATION_POINTS: { foreignobject: true },
    });
    const svg = template.content.querySelector('svg');
    if (!svg) throw new Error('Mermaid returned no SVG');
    const [, , width, height] = (svg.getAttribute('viewBox') || '').split(/[\s,]+/).map(Number);
    const size = { width: width || parseFloat(svg.getAttribute('width')) || 800, height: height || parseFloat(svg.getAttribute('height')) || 600 };
    svg.style.maxWidth = 'none';
    return { svg, size };
}

// Zoom by buttons and mouse wheel, pan by dragging. The SVG is resized rather than scaled, so it stays sharp.
function createViewport({ svg, size }, { fitHeight = false, maxZoom = 1 } = {}) {
    const box = element('div', 'diagram-viewport');
    box.appendChild(svg);
    let view = null;
    let touched = false; // once the user has moved the diagram, a resize no longer re-centres it

    const apply = next => {
        view = next;
        svg.setAttribute('width', size.width * view.zoom);
        svg.setAttribute('height', size.height * view.zoom);
        svg.style.width = `${size.width * view.zoom}px`;
        svg.style.height = `${size.height * view.zoom}px`;
        svg.style.transform = `translate(${view.x}px, ${view.y}px)`;
    };
    const reset = () => {
        touched = false;
        if (!box.clientWidth) return;
        if (fitHeight) {
            // As tall as the diagram needs at this width, within limits.
            const natural = size.height * Math.min(1, box.clientWidth / size.width);
            box.style.height = `${Math.round(Math.min(Math.max(natural + 16, 120), Math.max(240, window.innerHeight * 0.6)))}px`;
        }
        apply(lib().fitView(size, { width: box.clientWidth, height: box.clientHeight }, maxZoom));
    };
    const zoom = (factor, point = { x: box.clientWidth / 2, y: box.clientHeight / 2 }) => {
        if (!view) return;
        touched = true;
        apply(lib().zoomAt(view, factor, point));
    };

    box.addEventListener(
        'wheel',
        e => {
            e.preventDefault();
            const rect = box.getBoundingClientRect();
            zoom(WHEEL_STEP ** -e.deltaY, { x: e.clientX - rect.left, y: e.clientY - rect.top });
        },
        { passive: false }
    );
    let drag = null;
    box.addEventListener('pointerdown', e => {
        if (e.button !== 0 || !view) return;
        drag = { x: e.clientX - view.x, y: e.clientY - view.y };
        box.setPointerCapture(e.pointerId);
        box.classList.add('dragging');
    });
    box.addEventListener('pointermove', e => {
        if (!drag) return;
        touched = true;
        apply({ ...view, x: e.clientX - drag.x, y: e.clientY - drag.y });
    });
    for (const type of ['pointerup', 'pointercancel']) {
        box.addEventListener(type, () => {
            drag = null;
            box.classList.remove('dragging');
        });
    }
    // Also gives the first fit: the diagram is drawn before it is in the page.
    new ResizeObserver(() => touched || reset()).observe(box);
    return { box, zoom, reset };
}

const zoomButtons = viewport => [
    button('−', 'Zoom out', () => viewport.zoom(1 / BUTTON_STEP)),
    button('+', 'Zoom in', () => viewport.zoom(BUTTON_STEP)),
    button('Reset', 'Reset zoom', () => viewport.reset()),
];

function copyButton(source) {
    const el = button('Copy source', 'Copy the Mermaid source', async () => {
        try {
            await navigator.clipboard.writeText(source);
            el.textContent = 'Copied';
            setTimeout(() => (el.textContent = 'Copy source'), COPIED_MS);
        } catch (e) {
            console.error('Copying the diagram source failed:', e);
        }
    });
    return el;
}

// A stand-alone SVG file: natural size, dark background, well-formed XML.
function exportableSvg({ svg, size }) {
    const copy = svg.cloneNode(true);
    copy.removeAttribute('style');
    copy.setAttribute('xmlns', SVG_NS);
    copy.setAttribute('width', size.width);
    copy.setAttribute('height', size.height);
    const [x = 0, y = 0] = (copy.getAttribute('viewBox') || '').split(/[\s,]+/).map(Number);
    const background = document.createElementNS(SVG_NS, 'rect');
    for (const [name, value] of Object.entries({ x, y, width: size.width, height: size.height, style: `fill:${lib().BACKGROUND};stroke:none` }))
        background.setAttribute(name, value);
    copy.insertBefore(background, copy.firstChild);
    return new XMLSerializer().serializeToString(copy);
}

async function toPng(drawing) {
    const { width, height } = lib().pngSize(drawing.size);
    const image = new Image();
    image.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(exportableSvg(drawing))}`;
    await image.decode();
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    canvas.getContext('2d').drawImage(image, 0, 0, width, height);
    return canvas.toDataURL('image/png').split(',')[1];
}

function exportButton(format, drawing) {
    const label = `Export ${format.toUpperCase()}`;
    const el = button(label, `Save the diagram as ${format.toUpperCase()}`, async () => {
        try {
            const data = format === 'png' ? await toPng(drawing) : exportableSvg(drawing);
            const result = await window.electronAPI.invoke('diagram:save', { format, data });
            if (!result?.success) throw new Error(result?.error || 'unknown error');
            if (!result.data?.canceled) el.textContent = 'Saved';
        } catch (e) {
            console.error(`${label} failed:`, e);
            el.textContent = 'Export failed';
        }
        setTimeout(() => (el.textContent = label), COPIED_MS);
    });
    return el;
}

// The dialog lives beside the answer, not in it: a streaming answer replaces its own content.
function openFullSize(drawing, source, root) {
    const dialog = element('dialog', 'diagram-full');
    const viewport = createViewport({ svg: drawing.svg.cloneNode(true), size: drawing.size }, { maxZoom: 2 });
    const toolbar = element('div', 'diagram-toolbar');
    toolbar.append(
        ...zoomButtons(viewport),
        element('span', 'gap'),
        copyButton(source),
        button('Close', 'Close full size (Esc)', () => dialog.close())
    );
    dialog.append(toolbar, viewport.box);
    dialog.addEventListener('close', () => dialog.remove()); // Escape closes a modal dialog by itself
    root.appendChild(dialog);
    dialog.showModal();
}

function showDiagram(host, { svg: svgText, source }, root) {
    const drawing = parseSvg(svgText);
    const viewport = createViewport(drawing, { fitHeight: true });
    const toolbar = element('div', 'diagram-toolbar');
    toolbar.append(
        ...zoomButtons(viewport),
        button('Full size', 'Show the diagram full size', () => openFullSize(drawing, source, root)),
        element('span', 'gap'),
        copyButton(source),
        exportButton('svg', drawing),
        exportButton('png', drawing)
    );
    host.replaceChildren(toolbar, viewport.box);
}

function showFailure(host, { source, error }) {
    const toolbar = element('div', 'diagram-toolbar');
    toolbar.append(element('span', 'gap'), copyButton(source));
    const note = element('div', 'diagram-note error', 'Diagram syntax could not be rendered');
    note.title = error;
    const pre = document.createElement('pre');
    pre.appendChild(element('code', '', source));
    host.replaceChildren(toolbar, note, pre);
}

/**
 * Draws the Mermaid blocks of rendered answers. One instance per view: it keeps every drawn diagram, so an answer that is
 * still streaming can be rendered again without redrawing it or losing its zoom.
 * onFixed(broken, fixed): the model corrected a diagram that did not parse.
 */
export function createDiagramMounter({ onFixed }) {
    const hosts = new Map(); // source -> element
    const renderer = lib().createDiagramRenderer({
        getMermaid: () => window.mermaid,
        requestFix: request => window.electronAPI.invoke('diagram:repair', request),
        onFixed,
    });

    function hostFor(source, root) {
        // The same diagram twice on one page needs two elements.
        const existing = hosts.get(source);
        if (existing && !existing.isConnected) return existing;
        const host = element('div', 'diagram');
        host.appendChild(element('div', 'diagram-note', 'Drawing the diagram…'));
        renderer
            .render(source)
            .then(result => {
                if (!result.ok) return showFailure(host, result);
                showDiagram(host, result, root);
            })
            .catch(error => showFailure(host, { source, error: error.message }));
        hosts.set(source, host);
        return host;
    }

    return {
        // Replaces the code blocks in `container`. unfinished: the last block is still being written.
        mount(container, root, { unfinished = false } = {}) {
            const blocks = [...container.querySelectorAll('pre > code.language-mermaid')];
            blocks.forEach((code, i) => {
                const pending = unfinished && i === blocks.length - 1;
                const source = code.textContent.trim();
                if (!pending && !source) return;
                const host = pending ? element('div', 'diagram') : hostFor(source, root);
                if (pending) host.appendChild(element('div', 'diagram-note', 'Drawing the diagram…'));
                code.parentNode.replaceWith(host);
            });
        },
    };
}
