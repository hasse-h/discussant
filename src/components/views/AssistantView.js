import { html, css, LitElement } from '../../assets/lit-core-2.7.4.min.js';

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

        .badge {
            border: 1px solid var(--border);
            border-radius: 999px;
            padding: 1px 8px;
            color: var(--text-primary);
            overflow: hidden;
            text-overflow: ellipsis;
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
            padding: var(--space-sm) var(--space-md);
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
        isAnalyzing: { type: Boolean, state: true },
        _model: { state: true },
        _memoryTurns: { state: true },
        _lastQuestion: { state: true },
        _heard: { state: true },
        _copied: { state: true },
    };

    constructor() {
        super();
        this.responses = [];
        this.currentResponseIndex = -1;
        this.selectedProfile = 'discussant';
        this.onSendText = () => {};
        this.statusText = '';
        this.isAnalyzing = false;
        this._model = '';
        this._memoryTurns = null; // null until the backend reports memory
        this._lastQuestion = '';
        this._heard = ''; // cascade mode: live transcript of the other party
        this._copied = false;
        this._stickToBottom = true;
        this._lastScrollTop = 0;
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

    async _clearMemory() {
        if (!window.electronAPI) return;
        if (!window.confirm('Clear discussion memory? White Sun will forget everything said so far in this meeting.')) return;
        try {
            await window.electronAPI.invoke('discussion-memory:clear');
            this._memoryTurns = 0;
            this._lastQuestion = '';
            this._heard = '';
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
        this._stickToBottom = true;
        if (this.currentResponseIndex !== this.responses.length - 1) {
            this.currentResponseIndex = this.responses.length - 1;
            this.dispatchEvent(new CustomEvent('response-index-changed', { detail: { index: this.currentResponseIndex } }));
        }
        this.scrollToBottom();
    }

    _onScroll(e) {
        const el = e.target;
        const atBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 24;
        // Only an upward scroll pauses auto-scroll; programmatic smooth scrolling only moves down.
        if (el.scrollTop < this._lastScrollTop - 2 && !atBottom) this._stickToBottom = false;
        else if (atBottom) this._stickToBottom = true;
        this._lastScrollTop = el.scrollTop;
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

    getCurrentResponse() {
        const profileNames = this.getProfileNames();
        return this.responses.length > 0 && this.currentResponseIndex >= 0
            ? this.responses[this.currentResponseIndex]
            : `Listening to your ${profileNames[this.selectedProfile] || 'session'}...`;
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
            } else if (node.nodeType === Node.ELEMENT_NODE && !tagsToSkip.includes(node.tagName) && !node.classList?.contains('katex') && !node.classList?.contains('katex-display')) {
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
                api.on('discussion-memory-update', (_, data) => this._applyMemory(data)),
                api.on('transcript-update', (_, data) => (this._heard = data && typeof data.text === 'string' ? data.text : '')),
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

    scrollToBottom() {
        setTimeout(() => {
            const container = this.shadowRoot.querySelector('.response-container');
            if (container) {
                container.scrollTop = container.scrollHeight;
            }
        }, 0);
    }

    firstUpdated() {
        super.firstUpdated();
        this.updateResponseContent();
    }

    updated(changedProperties) {
        super.updated(changedProperties);
        if (changedProperties.has('responses') || changedProperties.has('currentResponseIndex')) {
            const indexChanged = changedProperties.has('currentResponseIndex');
            this.updateResponseContent();
            const container = this.shadowRoot.querySelector('#responseContainer');
            const onLatest = this.currentResponseIndex === this.responses.length - 1;
            if (container && indexChanged && !onLatest) {
                container.scrollTop = 0;
                this._lastScrollTop = 0;
            } else if (onLatest && this._stickToBottom) {
                this.scrollToBottom();
            }
        }
    }

    updateResponseContent() {
        const container = this.shadowRoot.querySelector('#responseContainer');
        if (container) {
            const currentResponse = this.getCurrentResponse();
            const renderedResponse = this.renderMarkdown(currentResponse);
            container.innerHTML = renderedResponse;
            if (this.shouldAnimateResponse) {
                this.dispatchEvent(new CustomEvent('response-animation-complete', { bubbles: true, composed: true }));
            }
        }
    }

    _renderStatusBar() {
        const status = (this.statusText || '').toLowerCase();
        const isErr = status.includes('error');
        const isLive = !isErr && (status.includes('live') || status.includes('listening'));
        const label = isErr ? 'Error' : status.includes('live') ? 'Live' : this.statusText || 'Connecting';
        return html`
            <div class="status-bar" role="status" aria-live="polite">
                <span class="live-dot ${isLive ? 'on' : isErr ? 'err' : ''}"></span>
                <span>${label}</span>
                ${this._model ? html`<span class="badge" title="Active model">${this._model}</span>` : ''}
                <span class="spacer"></span>
                <span title="Turns kept in discussion memory">Memory: ${this._memoryTurns === null ? '–' : `${this._memoryTurns} turns`}</span>
            </div>
        `;
    }

    render() {
        const count = this.responses.length;
        const idx = this.currentResponseIndex;
        const hasResponse = count > 0 && idx >= 0;

        const currentMeta = Array.isArray(this.responseMeta) ? this.responseMeta[idx] : null;
        const isChatSource = currentMeta?.source === 'chat';
        const chatLabel = currentMeta?.sender ? `Chat · ${currentMeta.sender}` : 'Chat';
        const questionText = (isChatSource && currentMeta?.question) || this._heard || this._lastQuestion;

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
            ${
                questionText
                    ? html`
                          <div class="question">
                              <div class="question-label" style="display:flex;align-items:center;gap:6px;">
                                  ${
                                      isChatSource
                                          ? html`<span
                                                style="font-size:10px;font-weight:600;padding:1px 6px;border-radius:4px;background:rgba(99,102,241,0.2);color:#a5b4fc;text-transform:uppercase;letter-spacing:0.03em;"
                                                >${chatLabel}</span
                                            >`
                                          : this._heard
                                            ? 'They said'
                                            : 'They asked'
                                  }
                              </div>
                              <div class="question-text">${questionText}</div>
                          </div>
                      `
                    : ''
            }

            <div class="response-container" id="responseContainer" @scroll=${this._onScroll}></div>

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
