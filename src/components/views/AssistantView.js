import { html, css, LitElement } from '../../assets/lit-core-2.7.4.min.js';
import { createDiagramMounter, diagramStyles } from './diagramViewer.js';

export class AssistantView extends LitElement {
    static styles = css`
        :host {
            height: 100%;
            display: flex;
            flex-direction: column;
        }

        * {
            font-family: var(--font);
            cursor: default;
        }

        /* ── Status bar ── */

        .status-bar {
            display: flex;
            align-items: center;
            gap: var(--space-sm);
            padding: 6px var(--space-md);
            border-bottom: 1px solid var(--border);
            background: var(--bg-app);
            font-size: var(--font-size-xs);
            color: var(--text-secondary);
            font-family: var(--font-mono);
            white-space: nowrap;
        }

        .live-dot {
            width: 8px;
            height: 8px;
            border-radius: 50%;
            background: var(--text-muted);
            flex-shrink: 0;
        }

        .live-dot.on {
            background: #22c55e;
            box-shadow: 0 0 0 3px rgba(34, 197, 94, 0.25);
        }

        .live-dot.err {
            background: var(--danger, #ef4444);
        }

        .spinner {
            width: 10px;
            height: 10px;
            border: 2px solid var(--border-strong);
            border-top-color: var(--warning, #d4a017);
            border-radius: 50%;
            flex-shrink: 0;
            animation: spin 0.8s linear 60; /* longer than an answer may take (ANSWER_TIMEOUT_MS) */
        }

        @keyframes spin {
            to {
                transform: rotate(360deg);
            }
        }

        .no-audio {
            color: var(--danger, #ef4444);
            font-weight: var(--font-weight-semibold);
        }

        .meter {
            width: 48px;
            height: 6px;
            border-radius: 3px;
            background: var(--bg-hover);
            overflow: hidden;
            flex-shrink: 0;
        }

        .meter-fill {
            display: block;
            height: 100%;
            background: #22c55e;
        }

        .badge {
            border: 1px solid var(--border);
            border-radius: 999px;
            padding: 1px 8px;
            color: var(--text-primary);
            overflow: hidden;
            text-overflow: ellipsis;
        }

        .connection {
            border: 1px solid var(--warning, #d4a017);
            border-radius: 999px;
            padding: 1px 8px;
            color: var(--warning, #d4a017);
        }

        .spacer {
            flex: 1;
        }

        /* ── Latest question ── */

        .question {
            padding: var(--space-sm) var(--space-md);
            border-bottom: 1px solid var(--border);
            background: var(--bg-surface);
        }

        .question-label {
            font-size: var(--font-size-xs);
            text-transform: uppercase;
            letter-spacing: 0.06em;
            color: var(--text-muted);
            margin-bottom: 2px;
        }

        .question-text {
            font-size: 1.05em;
            font-weight: var(--font-weight-semibold);
            color: var(--text-primary);
            line-height: 1.35;
            user-select: text;
            cursor: text;
            display: -webkit-box;
            -webkit-box-orient: vertical;
            -webkit-line-clamp: 2;
            overflow: hidden;
        }

        /* ── Newest line heard, while it has no answer of its own ── */

        .heard {
            display: flex;
            align-items: center;
            gap: var(--space-sm);
            padding: var(--space-xs) var(--space-md);
            border-top: 1px solid var(--border);
            background: var(--bg-surface);
            font-size: var(--font-size-sm);
            color: var(--text-muted);
        }

        .heard .question-label {
            margin: 0;
            flex-shrink: 0;
        }

        .heard-text {
            overflow: hidden;
            text-overflow: ellipsis;
            white-space: nowrap;
        }

        .skipped-chip {
            flex-shrink: 0;
            border: 1px solid var(--border-strong);
            border-radius: 999px;
            padding: 0 8px;
            font-size: var(--font-size-xs);
            color: var(--text-muted);
            text-transform: none;
            letter-spacing: normal;
        }

        /* ── Action bar ── */

        .action-bar {
            display: flex;
            align-items: center;
            gap: 2px;
            padding: var(--space-xs) var(--space-md);
            border-top: 1px solid var(--border);
            background: var(--bg-app);
        }

        .action-btn {
            background: none;
            border: 1px solid transparent;
            color: var(--text-secondary);
            cursor: pointer;
            padding: 3px 8px;
            border-radius: var(--radius-sm);
            font-size: var(--font-size-xs);
            font-family: var(--font);
            transition:
                color var(--transition),
                border-color var(--transition);
        }

        .action-btn:hover:not(:disabled) {
            color: var(--text-primary);
            border-color: var(--border);
        }

        .action-btn:disabled {
            opacity: 0.3;
            cursor: default;
        }

        .action-btn.danger:hover:not(:disabled) {
            color: var(--danger, #ef4444);
        }

        /* ── Response area ── */

        .response-container {
            flex: 1;
            overflow-y: auto;
            font-size: var(--response-font-size, 15px);
            line-height: var(--line-height);
            background: var(--bg-app);
            padding: 0 var(--space-md) var(--space-sm);
            font-weight: 500;
            letter-spacing: 0.005em;
            scroll-behavior: smooth;
            user-select: text;
            cursor: text;
            color: var(--text-primary);
        }

        .response-container * {
            user-select: text;
            cursor: text;
        }

        .response-container a {
            cursor: pointer;
        }

        .response-container [data-word] {
            display: inline-block;
        }

        /* ── Markdown ── */

        .response-container h1,
        .response-container h2,
        .response-container h3,
        .response-container h4,
        .response-container h5,
        .response-container h6 {
            margin: 1em 0 0.5em 0;
            color: var(--text-primary);
            font-weight: var(--font-weight-semibold);
        }

        .response-container h1 {
            font-size: 1.5em;
        }
        .response-container h2 {
            font-size: 1.3em;
        }
        .response-container h3 {
            font-size: 1.15em;
        }
        .response-container h4 {
            font-size: 1.05em;
        }
        .response-container h5,
        .response-container h6 {
            font-size: 1em;
        }

        .response-container p {
            margin: 0.6em 0;
            color: var(--text-primary);
        }

        .response-container .headline {
            position: sticky;
            top: 0;
            z-index: 1;
            margin: 0 calc(-1 * var(--space-md));
            padding: var(--space-sm) var(--space-md);
            background: var(--bg-app);
            border-bottom: 1px solid var(--border-strong);
        }

        /* The headline's own border is the first divider. */
        .response-container .headline + hr {
            display: none;
        }

        .response-container ul,
        .response-container ol {
            margin: 0.6em 0;
            padding-left: 1.5em;
            color: var(--text-primary);
        }

        .response-container li {
            margin: 0.3em 0;
        }

        .response-container blockquote {
            margin: 0.8em 0;
            padding: 0.5em 1em;
            border-left: 2px solid var(--border-strong);
            background: var(--bg-surface);
            border-radius: 0 var(--radius-sm) var(--radius-sm) 0;
        }

        .response-container code {
            background: var(--bg-elevated);
            padding: 0.15em 0.4em;
            border-radius: var(--radius-sm);
            font-family: var(--font-mono);
            font-size: 0.85em;
        }

        .response-container pre {
            background: var(--bg-surface);
            border: 1px solid var(--border);
            border-radius: var(--radius-md);
            padding: var(--space-md);
            overflow-x: auto;
            margin: 0.8em 0;
        }

        .response-container pre code {
            background: none;
            padding: 0;
        }

        .response-container a {
            color: var(--accent);
            text-decoration: underline;
            text-underline-offset: 2px;
        }

        .response-container strong,
        .response-container b {
            font-weight: var(--font-weight-semibold);
        }

        .response-container hr {
            border: none;
            border-top: 1px solid var(--border-strong);
            margin: 0.9em 0;
        }

        .response-container table {
            border-collapse: collapse;
            width: 100%;
            margin: 0.8em 0;
        }

        .response-container th,
        .response-container td {
            border: 1px solid var(--border);
            padding: var(--space-sm);
            text-align: left;
        }

        .response-container th {
            background: var(--bg-surface);
            font-weight: var(--font-weight-semibold);
        }

        .response-container::-webkit-scrollbar {
            width: 6px;
        }

        .response-container::-webkit-scrollbar-track {
            background: transparent;
        }

        .response-container::-webkit-scrollbar-thumb {
            background: var(--border-strong);
            border-radius: 3px;
        }

        .response-container::-webkit-scrollbar-thumb:hover {
            background: #444444;
        }

        .response-counter {
            font-size: var(--font-size-xs);
            color: var(--text-muted);
            font-family: var(--font-mono);
            min-width: 40px;
            text-align: center;
        }

        /* ── Bottom input bar ── */

        .input-bar {
            display: flex;
            align-items: center;
            gap: var(--space-sm);
            padding: var(--space-md);
            background: var(--bg-app);
        }

        .input-bar-inner {
            display: flex;
            align-items: center;
            flex: 1;
            background: var(--bg-elevated);
            border: 1px solid var(--border);
            border-radius: 100px;
            padding: 0 var(--space-md);
            height: 32px;
            transition: border-color var(--transition);
        }

        .input-bar-inner:focus-within {
            border-color: var(--accent);
        }

        .input-bar-inner input {
            flex: 1;
            background: none;
            color: var(--text-primary);
            border: none;
            padding: 0;
            font-size: var(--font-size-sm);
            font-family: var(--font);
            height: 100%;
            outline: none;
        }

        .input-bar-inner input::placeholder {
            color: var(--text-muted);
        }

        .analyze-btn {
            position: relative;
            background: var(--bg-elevated);
            border: 1px solid var(--border);
            color: var(--text-primary);
            cursor: pointer;
            font-size: var(--font-size-xs);
            font-family: var(--font-mono);
            white-space: nowrap;
            padding: var(--space-xs) var(--space-md);
            border-radius: 100px;
            height: 32px;
            display: flex;
            align-items: center;
            gap: 4px;
            transition:
                border-color 0.4s ease,
                background var(--transition);
            flex-shrink: 0;
            overflow: hidden;
        }

        .analyze-btn:hover:not(.analyzing) {
            border-color: var(--accent);
            background: var(--bg-surface);
        }

        .analyze-btn.analyzing {
            cursor: default;
            border-color: transparent;
        }

        .analyze-btn-content {
            display: flex;
            align-items: center;
            gap: 4px;
            transition: opacity 0.4s ease;
            z-index: 1;
            position: relative;
        }

        .analyze-btn.analyzing .analyze-btn-content {
            opacity: 0.4;
        }

        ${diagramStyles}
    `;

    static properties = {
        responses: { type: Array },
        responseMeta: { type: Array },
        chatAccessibilityMissing: { type: Boolean },
        currentResponseIndex: { type: Number },
        selectedProfile: { type: String },
        onSendText: { type: Function },
        shouldAnimateResponse: { type: Boolean },
        statusText: { type: String },
        connectionNotice: { type: String },
        isAnalyzing: { type: Boolean, state: true },
        _model: { state: true },
        _memoryTurns: { state: true },
        _lastQuestion: { state: true },
        _heard: { state: true },
        _heardSkipped: { state: true },
        _copied: { state: true },
        _audio: { state: true },
    };

    constructor() {
        super();
        this.responses = [];
        this.currentResponseIndex = -1;
        this.selectedProfile = 'discussant';
        this.onSendText = () => {};
        this.statusText = '';
        this.connectionNotice = '';
        this.isAnalyzing = false;
        this._model = '';
        this._memoryTurns = null; // null until the backend reports memory
        this._lastQuestion = '';
        this._heard = ''; // cascade mode: newest line of the other party, as long as no answer belongs to it
        this._heardSkipped = false; // it was decided that this line gets no answer
        this._copied = false;
        this._audio = null; // { state, level, reason } from the main process while a session runs
        this._loadModel();
    }

    async _loadModel() {
        try {
            const prefs = await cheatingDaddy.storage.getPreferences();
            this._model = prefs.vertexMode === 'live' ? prefs.vertexModel || 'gemini-3.8-live' : prefs.vertexCascadeModel || 'gemini-helium';
        } catch (e) {
            // badge stays empty
        }
    }

    _applyMemory(data) {
        if (!data || typeof data !== 'object') return;
        if (Number.isFinite(data.turnCount)) this._memoryTurns = data.turnCount;
        if (typeof data.lastQuestion === 'string') this._lastQuestion = data.lastQuestion;
        if (typeof data.model === 'string' && data.model) this._model = data.model;
    }

    _onTranscript(data) {
        const text = typeof data?.text === 'string' ? data.text : '';
        if (data?.skipped) {
            // The decision can come after the next line was heard. A joined turn ends with the line on screen.
            if (this._heard && text.endsWith(this._heard)) this._heardSkipped = true;
            return;
        }
        this._heard = text;
        this._heardSkipped = false;
    }

    // An answer is about to be shown: its question moves into the header, and a skipped line is no longer the newest thing.
    _onAnswerStart(meta) {
        if (this._heardSkipped || (meta?.question || '').endsWith(this._heard)) this._onTranscript(null);
    }

    async _clearMemory() {
        if (!window.electronAPI) return;
        if (!window.confirm('Clear discussion memory? Whitsun will forget everything said so far in this meeting.')) return;
        try {
            await window.electronAPI.invoke('discussion-memory:clear');
            this._memoryTurns = 0;
            this._lastQuestion = '';
            this._onTranscript(null);
        } catch (e) {
            console.error('Failed to clear discussion memory:', e);
        }
    }

    async _copyAnswer() {
        const text = this.responses[this.currentResponseIndex];
        if (!text) return;
        try {
            await navigator.clipboard.writeText(text);
            this._copied = true;
            setTimeout(() => (this._copied = false), 1200);
        } catch (e) {
            console.error('Copy failed:', e);
        }
    }

    jumpToLatest() {
        if (this.responses.length === 0) return;
        if (this.currentResponseIndex !== this.responses.length - 1) {
            this.currentResponseIndex = this.responses.length - 1;
            this.dispatchEvent(new CustomEvent('response-index-changed', { detail: { index: this.currentResponseIndex } }));
        }
        this.scrollToTop();
    }

    getProfileNames() {
        return {
            discussant: 'Meeting Q&A',
            interview: 'Job Interview',
            sales: 'Sales Call',
            meeting: 'Business Meeting',
            presentation: 'Presentation',
            negotiation: 'Negotiation',
        };
    }

    _isThinking() {
        return (this.statusText || '').startsWith('Thinking');
    }

    getCurrentResponse() {
        const profileNames = this.getProfileNames();
        if (this.responses.length > 0 && this.currentResponseIndex >= 0) return this.responses[this.currentResponseIndex];
        return this._isThinking() ? 'Thinking…' : `Listening to your ${profileNames[this.selectedProfile] || 'session'}...`;
    }

    renderMarkdown(content) {
        const md = window.DiscussantMarkdown;
        if (window.marked && window.DOMPurify && md) {
            try {
                // Model output is untrusted (it can echo the other party's speech or prep files): sanitized before innerHTML.
                const rendered = md.renderMarkdownWithMath(content, {
                    marked: window.marked,
                    sanitize: html => window.DOMPurify.sanitize(html),
                    katex: window.katex,
                });
                return this.wrapWordsInSpans(rendered);
            } catch (error) {
                console.warn('Error parsing markdown:', error);
            }
        }
        return this.escapeHtml(content);
    }

    escapeHtml(text) {
        const div = document.createElement('div');
        div.textContent = String(text ?? '');
        return div.innerHTML;
    }

    wrapWordsInSpans(html) {
        const parser = new DOMParser();
        const doc = parser.parseFromString(html, 'text/html');
        const tagsToSkip = ['PRE'];

        function wrap(node) {
            if (node.nodeType === Node.TEXT_NODE && node.textContent.trim() && !tagsToSkip.includes(node.parentNode.tagName)) {
                const words = node.textContent.split(/(\s+)/);
                const frag = document.createDocumentFragment();
                words.forEach(word => {
                    if (word.trim()) {
                        const span = document.createElement('span');
                        span.setAttribute('data-word', '');
                        span.textContent = word;
                        frag.appendChild(span);
                    } else {
                        frag.appendChild(document.createTextNode(word));
                    }
                });
                node.parentNode.replaceChild(frag, node);
            } else if (
                node.nodeType === Node.ELEMENT_NODE &&
                !tagsToSkip.includes(node.tagName) &&
                !node.classList?.contains('katex') &&
                !node.classList?.contains('katex-display')
            ) {
                Array.from(node.childNodes).forEach(wrap);
            }
        }
        Array.from(doc.body.childNodes).forEach(wrap);
        return doc.body.innerHTML;
    }

    navigateToPreviousResponse() {
        if (this.currentResponseIndex > 0) {
            this.currentResponseIndex--;
            this.dispatchEvent(
                new CustomEvent('response-index-changed', {
                    detail: { index: this.currentResponseIndex },
                })
            );
            this.requestUpdate();
        }
    }

    navigateToNextResponse() {
        if (this.currentResponseIndex < this.responses.length - 1) {
            this.currentResponseIndex++;
            this.dispatchEvent(
                new CustomEvent('response-index-changed', {
                    detail: { index: this.currentResponseIndex },
                })
            );
            this.requestUpdate();
        }
    }

    scrollResponseUp() {
        const container = this.shadowRoot.querySelector('.response-container');
        if (container) {
            const scrollAmount = container.clientHeight * 0.3;
            container.scrollTop = Math.max(0, container.scrollTop - scrollAmount);
        }
    }

    scrollResponseDown() {
        const container = this.shadowRoot.querySelector('.response-container');
        if (container) {
            const scrollAmount = container.clientHeight * 0.3;
            container.scrollTop = Math.min(container.scrollHeight - container.clientHeight, container.scrollTop + scrollAmount);
        }
    }

    connectedCallback() {
        super.connectedCallback();

        const api = window.electronAPI;
        if (api) {
            this._unsubscribers = [
                api.on('navigate-previous-response', () => this.navigateToPreviousResponse()),
                api.on('navigate-next-response', () => this.navigateToNextResponse()),
                api.on('scroll-response-up', () => this.scrollResponseUp()),
                api.on('scroll-response-down', () => this.scrollResponseDown()),
                api.on('audio-status', (_, data) => (this._audio = data)),
                api.on('discussion-memory-update', (_, data) => this._applyMemory(data)),
                api.on('transcript-update', (_, data) => this._onTranscript(data)),
                api.on('question-meta', (_, meta) => this._onAnswerStart(meta)),
            ];
            // Snapshot for when the view mounts mid-meeting; ignored if the backend lacks the handler.
            api.invoke('discussion-memory:get')
                .then(snap => this._applyMemory(snap && { turnCount: snap.turnCount, lastQuestion: snap.lastQuestion }))
                .catch(() => {});
        }
    }

    disconnectedCallback() {
        super.disconnectedCallback();

        (this._unsubscribers || []).forEach(off => off());
        this._unsubscribers = [];
    }

    async handleSendText() {
        const textInput = this.shadowRoot.querySelector('#textInput');
        if (textInput && textInput.value.trim()) {
            const message = textInput.value.trim();
            textInput.value = '';
            await this.onSendText(message);
        }
    }

    handleTextKeydown(e) {
        if (e.key === 'Enter' && !e.shiftKey) {
            e.preventDefault();
            this.handleSendText();
        }
    }

    async handleScreenAnswer() {
        if (this.isAnalyzing || !window.captureManualScreenshot) return;
        this.isAnalyzing = true;
        try {
            await window.captureManualScreenshot();
        } catch (error) {
            console.error('Screen analysis failed:', error);
        } finally {
            // Early returns (cancelled picker, empty frame) and silent replies add no response card, so never wait for one.
            this.isAnalyzing = false;
        }
    }

    scrollToTop() {
        const container = this.shadowRoot.querySelector('#responseContainer');
        if (container) container.scrollTo({ top: 0, behavior: 'instant' }); // the CSS smooth scroll would lag behind the stream
    }

    firstUpdated() {
        super.firstUpdated();
        this.updateResponseContent();
    }

    updated(changedProperties) {
        super.updated(changedProperties);
        if (changedProperties.has('responses') || changedProperties.has('currentResponseIndex')) {
            this.updateResponseContent();
            // Every answer starts at its headline and stays where the reader is; streaming never scrolls it away.
            if (changedProperties.has('currentResponseIndex')) this.scrollToTop();
        } else if (changedProperties.has('statusText') && (!this.responses.length || this._diagramUnfinished)) {
            this.updateResponseContent(); // the placeholder text, or a diagram whose answer ended before its closing fence
        }
    }

    updateResponseContent() {
        const container = this.shadowRoot.querySelector('#responseContainer');
        if (container) {
            const currentResponse = this.getCurrentResponse();
            const renderedResponse = this.renderMarkdown(this.limitHeadline(currentResponse));
            container.innerHTML = renderedResponse;
            this.pinHeadline(container);
            this.mountDiagrams(container, currentResponse);
            if (this.shouldAnimateResponse) {
                this.dispatchEvent(new CustomEvent('response-animation-complete', { bubbles: true, composed: true }));
            }
        }
    }

    mountDiagrams(container, answer) {
        if (!window.DiscussantDiagrams) return;
        const blocks = window.DiscussantDiagrams.extractMermaidBlocks(answer);
        const streaming = this.currentResponseIndex === this.responses.length - 1 && (this.statusText || '').startsWith('Answering');
        this._diagramUnfinished = streaming && blocks.at(-1)?.closed === false;
        if (!blocks.length) return;
        this._diagrams ??= createDiagramMounter({
            onFixed: (broken, fixed) => {
                window.electronAPI
                    ?.invoke('diagram:store-fix', { broken, fixed })
                    .catch(e => console.error('Saving the repaired diagram failed:', e));
                this.dispatchEvent(new CustomEvent('diagram-fixed', { detail: { broken, fixed } }));
            },
        });
        this._diagrams.mount(container, this.shadowRoot, { unfinished: this._diagramUnfinished });
    }

    // Display only: history, memory and Copy keep the answer as the model wrote it.
    limitHeadline(answer) {
        return window.DiscussantHeadline?.hasHeadlineLimit(this.selectedProfile) ? window.DiscussantHeadline.capHeadline(answer) : answer;
    }

    // Gives the bold opening words their own block, which CSS keeps at the top while the rest scrolls.
    pinHeadline(container) {
        const first = container.firstElementChild;
        if (!first) return;
        if (/^H[1-6]$/.test(first.tagName)) return first.classList.add('headline');
        const strong = first.firstChild;
        if (first.tagName !== 'P' || strong?.nodeName !== 'STRONG') return;
        // A short bold word ("**Yes**, because ...") is only the start of its sentence: pin the paragraph, do not split it.
        // A long paragraph is not pinned: it would cover the answer.
        if (strong.textContent.trim().split(/\s+/).length < 4) {
            if (first.textContent.length <= 240) first.classList.add('headline');
            return;
        }
        const headline = document.createElement('p');
        headline.className = 'headline';
        headline.appendChild(strong);
        container.insertBefore(headline, first);
        if (!first.textContent.trim()) first.remove();
    }

    _renderAudioMeter() {
        if (!this._audio || this._audio.state === 'idle') return '';
        const percent = Math.round(this._audio.level * 100);
        return html`
            <span
                class="meter"
                role="meter"
                aria-label="Input level"
                aria-valuemin="0"
                aria-valuemax="100"
                aria-valuenow=${percent}
                title="Input level"
            >
                <span class="meter-fill" style="width: ${percent}%"></span>
            </span>
        `;
    }

    _renderStatusBar() {
        const status = (this.statusText || '').toLowerCase();
        const noAudio = this._audio?.state === 'lost';
        const paused = this._audio?.state === 'paused';
        const isThinking = !paused && !noAudio && this._isThinking();
        const noAnswer = status.startsWith('answer error') ? 'No answer (error)' : status.startsWith('no answer') ? this.statusText : '';
        const isErr = !paused && (noAudio || Boolean(noAnswer) || status.includes('error'));
        const reconnecting = (this.connectionNotice || '').startsWith('Reconnecting');
        const isLive = !isErr && !paused && !reconnecting && (status.includes('live') || status.includes('listening'));
        const label = paused
            ? this._audio.reason
            : noAudio
              ? 'No audio'
              : isErr
                ? noAnswer || 'Error'
                : status.includes('live')
                  ? 'Live'
                  : this.statusText || 'Connecting';
        return html`
            <div class="status-bar" role="status" aria-live="polite">
                ${isThinking ? html`<span class="spinner"></span>` : html`<span class="live-dot ${isLive ? 'on' : isErr ? 'err' : ''}"></span>`}
                <span class=${noAudio ? 'no-audio' : ''} title=${noAudio ? this._audio.reason : noAnswer ? this.statusText : ''}>${label}</span>
                ${this.connectionNotice ? html`<span class="connection">${this.connectionNotice}</span>` : ''} ${this._renderAudioMeter()}
                ${this._model ? html`<span class="badge" title="Active model">${this._model}</span>` : ''}
                <span class="spacer"></span>
                <span title="Turns kept in discussion memory">Memory: ${this._memoryTurns === null ? '–' : `${this._memoryTurns} turns`}</span>
            </div>
        `;
    }

    // The header above an answer is the question of that answer, never a newer line. Before the first answer it is what is heard.
    _renderQuestion(hasResponse) {
        const meta = hasResponse ? this.responseMeta?.[this.currentResponseIndex] : null;
        const question = hasResponse ? meta?.question : this._heard || this._lastQuestion;
        if (!question && meta?.source !== 'screen') return '';
        const labels = { chat: meta?.sender ? `Chat · ${meta.sender}` : 'Chat', user: 'You asked', screen: 'Screen analysis' };
        const label = labels[meta?.source] || (!hasResponse && this._heard ? 'They said' : 'They asked');
        return html`
            <div class="question">
                <div class="question-label" style="display:flex;align-items:center;gap:6px;">
                    ${
                        meta?.source === 'chat'
                            ? html`<span
                                  style="font-size:10px;font-weight:600;padding:1px 6px;border-radius:4px;background:rgba(99,102,241,0.2);color:#a5b4fc;text-transform:uppercase;letter-spacing:0.03em;"
                                  >${label}</span
                              >`
                            : label
                    }
                    ${!hasResponse && this._heard ? this._renderSkippedChip() : ''}
                </div>
                ${question ? html`<div class="question-text" title=${question}>${question}</div>` : ''}
            </div>
        `;
    }

    _renderSkippedChip() {
        return this._heardSkipped ? html`<span class="skipped-chip">Skipped</span>` : '';
    }

    // Below the answer, so that it cannot be read as the question of that answer.
    _renderHeard() {
        if (!this._heard) return '';
        return html`
            <div class="heard">
                <span class="question-label">They said</span>
                <span class="heard-text" title=${this._heard}>${this._heard}</span>
                ${this._renderSkippedChip()}
            </div>
        `;
    }

    render() {
        const count = this.responses.length;
        const idx = this.currentResponseIndex;
        const hasResponse = count > 0 && idx >= 0;

        return html`
            <link rel="stylesheet" href="assets/katex/katex.min.css" />
            ${this._renderStatusBar()}
            ${
                this.chatAccessibilityMissing
                    ? html`
                          <div
                              class="accessibility-banner"
                              style="display:flex;align-items:center;justify-content:space-between;gap:8px;padding:6px 10px;margin-bottom:8px;border-radius:6px;background:rgba(255,193,7,0.12);border:1px solid rgba(255,193,7,0.35);font-size:12px;"
                          >
                              <span>Accessibility permission needed to read meeting chat.</span>
                              <button
                                  class="action-btn"
                                  style="white-space:nowrap;"
                                  @click=${() => window.electronAPI?.invoke('open-accessibility-settings')}
                              >
                                  Open Accessibility Settings
                              </button>
                          </div>
                      `
                    : ''
            }
            ${this._renderQuestion(hasResponse)}

            <div class="response-container" id="responseContainer"></div>
            ${hasResponse ? this._renderHeard() : ''}

            <div class="action-bar">
                <button class="action-btn" @click=${this._copyAnswer} ?disabled=${!hasResponse} title="Copy answer">
                    ${this._copied ? 'Copied' : 'Copy'}
                </button>
                <button
                    class="action-btn"
                    @click=${this.navigateToPreviousResponse}
                    ?disabled=${idx <= 0}
                    title="Previous answer"
                    aria-label="Previous answer"
                >
                    &#8249; Prev
                </button>
                <span class="response-counter">${hasResponse ? `${idx + 1}/${count}` : '0/0'}</span>
                <button
                    class="action-btn"
                    @click=${this.navigateToNextResponse}
                    ?disabled=${idx >= count - 1}
                    title="Next answer"
                    aria-label="Next answer"
                >
                    Next &#8250;
                </button>
                <button class="action-btn" @click=${this.jumpToLatest} ?disabled=${!hasResponse} title="Jump to latest answer">Latest</button>
                <span class="spacer"></span>
                <button class="action-btn danger" @click=${this._clearMemory} title="Clear discussion memory">Reset memory</button>
            </div>

            <div class="input-bar">
                <div class="input-bar-inner">
                    <input type="text" id="textInput" placeholder="Type a message..." @keydown=${this.handleTextKeydown} />
                </div>
                <button class="analyze-btn ${this.isAnalyzing ? 'analyzing' : ''}" @click=${this.handleScreenAnswer}>
                    <span class="analyze-btn-content">
                        <svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24">
                            <path
                                fill="none"
                                stroke="currentColor"
                                stroke-linecap="round"
                                stroke-linejoin="round"
                                stroke-width="2"
                                d="M13 3v7h6l-8 11v-7H5z"
                            />
                        </svg>
                        Analyze Screen
                    </span>
                </button>
            </div>
        `;
    }
}

customElements.define('assistant-view', AssistantView);
