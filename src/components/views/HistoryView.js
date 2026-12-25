import { html, css, LitElement } from '../../assets/lit-core-2.7.4.min.js';
import { unifiedPageStyles } from './sharedPageStyles.js';
import { createDiagramMounter, diagramStyles } from './diagramViewer.js';

export class HistoryView extends LitElement {
    static styles = [
        unifiedPageStyles,
        css`
            .unified-page {
                overflow-y: hidden;
            }

            .unified-wrap {
                height: 100%;
            }

            .search-wrap {
                position: relative;
                max-width: 360px;
            }

            .search-icon {
                position: absolute;
                left: 10px;
                top: 50%;
                transform: translateY(-50%);
                width: 14px;
                height: 14px;
                color: var(--text-muted);
                pointer-events: none;
            }

            .search-wrap .control {
                padding-left: 30px;
            }

            .list-shell {
                border: 1px solid var(--border);
                border-radius: var(--radius-md);
                background: var(--bg-surface);
                overflow: hidden;
                flex: 1;
                display: flex;
                flex-direction: column;
                min-height: 0;
            }

            .sessions-list {
                overflow-y: auto;
                flex: 1;
            }

            .session-card {
                width: 100%;
                border: none;
                border-bottom: 1px solid var(--border);
                background: transparent;
                text-align: left;
                padding: var(--space-sm) var(--space-md);
                cursor: pointer;
                transition: background var(--transition);
                display: flex;
                align-items: center;
                justify-content: space-between;
                gap: var(--space-sm);
            }

            .session-card:hover {
                background: var(--bg-hover);
            }

            .session-left {
                display: flex;
                flex-direction: column;
                gap: 2px;
                min-width: 0;
                flex: 1;
            }

            .session-title {
                color: var(--text-primary);
                font-size: var(--font-size-sm);
                font-weight: 500;
                overflow: hidden;
                text-overflow: ellipsis;
                white-space: nowrap;
            }

            .session-date {
                color: var(--text-muted);
                font-size: var(--font-size-xs);
            }

            .session-right {
                display: flex;
                align-items: center;
                gap: 6px;
                flex-shrink: 0;
            }

            .session-badge {
                color: var(--text-secondary);
                font-size: var(--font-size-xs);
                background: var(--bg-elevated);
                border: 1px solid var(--border);
                border-radius: var(--radius-sm);
                padding: 2px 8px;
                white-space: nowrap;
            }

            .detail-top {
                display: flex;
                align-items: center;
                justify-content: space-between;
                gap: var(--space-sm);
            }

            .detail-top-left {
                display: flex;
                align-items: center;
                gap: var(--space-sm);
                min-width: 0;
                flex: 1;
            }

            .back-btn {
                border: none;
                background: none;
                color: var(--text-muted);
                padding: 0;
                font-size: var(--font-size-sm);
                cursor: pointer;
                display: flex;
                align-items: center;
                flex-shrink: 0;
            }

            .back-btn svg {
                cursor: pointer;
            }

            .back-btn:hover {
                color: var(--text-primary);
            }

            .detail-info {
                color: var(--text-secondary);
                font-size: var(--font-size-sm);
                overflow: hidden;
                text-overflow: ellipsis;
                white-space: nowrap;
            }

            .action-btn {
                border: 1px solid var(--border);
                border-radius: var(--radius-sm);
                background: var(--bg-elevated);
                color: var(--text-primary);
                padding: 4px 10px;
                cursor: pointer;
                font-size: var(--font-size-xs);
                white-space: nowrap;
                flex-shrink: 0;
            }

            .action-btn:hover {
                background: var(--bg-hover);
            }

            .toolbar-row {
                display: flex;
                align-items: center;
                justify-content: space-between;
                gap: var(--space-sm);
                flex-wrap: wrap;
            }

            .tab-row {
                display: flex;
                gap: 6px;
            }

            .tab-btn {
                border: 1px solid var(--border);
                border-radius: var(--radius-sm);
                background: transparent;
                color: var(--text-muted);
                padding: 6px 10px;
                cursor: pointer;
                font-size: var(--font-size-xs);
            }

            .tab-btn:hover {
                color: var(--text-secondary);
            }

            .tab-btn.active {
                color: var(--text-primary);
                border-color: var(--text-secondary);
                background: var(--bg-elevated);
            }

            .details-scroll {
                overflow-y: auto;
                flex: 1;
                min-height: 0;
                display: flex;
                flex-direction: column;
                gap: var(--space-sm);
                padding: var(--space-sm) 0;
            }

            .message-row {
                display: flex;
            }

            .message-row.user {
                justify-content: flex-end;
            }

            .message-row.ai,
            .message-row.screen {
                justify-content: flex-start;
            }

            .message {
                max-width: 82%;
                border-radius: 14px;
                padding: 10px 14px;
                word-break: break-word;
                user-select: text;
                cursor: text;
                font-size: var(--font-size-sm);
                line-height: 1.5;
            }

            .message-body {
                white-space: pre-wrap;
            }

            .markdown-body {
                white-space: normal;
            }

            .markdown-body p {
                margin: 0 0 0.6em 0;
            }

            .markdown-body p:last-child {
                margin-bottom: 0;
            }

            .markdown-body ul,
            .markdown-body ol {
                margin: 0.35em 0 0.6em 0;
                padding-left: 1.4em;
            }

            .markdown-body li {
                margin: 0.2em 0;
            }

            .markdown-body h1,
            .markdown-body h2,
            .markdown-body h3,
            .markdown-body h4 {
                margin: 0.7em 0 0.35em 0;
                font-size: 1em;
                font-weight: 600;
            }

            .markdown-body code {
                font-family: var(--font-mono, monospace);
                font-size: 0.9em;
                background: rgba(255, 255, 255, 0.08);
                padding: 1px 4px;
                border-radius: 4px;
            }

            .markdown-body pre {
                background: rgba(0, 0, 0, 0.35);
                padding: 8px 10px;
                border-radius: 6px;
                overflow-x: auto;
                margin: 0.5em 0;
            }

            .markdown-body pre code {
                background: none;
                padding: 0;
            }

            .markdown-body .katex-display {
                margin: 0.6em 0;
                overflow-x: auto;
                overflow-y: hidden;
            }

            .message-footer {
                display: flex;
                align-items: center;
                justify-content: space-between;
                gap: 8px;
                margin-top: 6px;
            }

            .message-meta {
                font-size: 10px;
                opacity: 0.55;
            }

            .copy-btn {
                border: 1px solid var(--border);
                border-radius: var(--radius-sm);
                background: transparent;
                color: var(--text-muted);
                padding: 2px 7px;
                font-size: 10px;
                cursor: pointer;
            }

            .copy-btn:hover {
                color: var(--text-primary);
                border-color: var(--text-secondary);
            }

            .message-row.user .message {
                background: var(--accent);
                color: var(--bg-app);
                border-bottom-right-radius: 4px;
            }

            .message-row.user .message-footer {
                justify-content: flex-end;
            }

            .message-row.ai .message,
            .message-row.screen .message {
                background: var(--bg-elevated);
                color: var(--text-primary);
                border: 1px solid var(--border);
                border-bottom-left-radius: 4px;
            }

            .context-row {
                display: flex;
                align-items: flex-start;
                gap: var(--space-sm);
                padding: var(--space-sm);
                border: 1px solid var(--border);
                border-radius: var(--radius-sm);
                background: var(--bg-elevated);
            }

            .context-key {
                width: 92px;
                color: var(--text-muted);
                font-size: var(--font-size-xs);
                text-transform: uppercase;
                letter-spacing: 0.4px;
                flex-shrink: 0;
            }

            .context-value {
                color: var(--text-primary);
                font-size: var(--font-size-sm);
                line-height: 1.45;
                white-space: pre-wrap;
                word-break: break-word;
                user-select: text;
                cursor: text;
            }

            .export-status {
                color: var(--text-secondary);
                font-size: var(--font-size-xs);
            }

            .empty {
                color: var(--text-muted);
                font-size: var(--font-size-sm);
                display: flex;
                align-items: center;
                justify-content: center;
                min-height: 120px;
                border: 1px dashed var(--border);
                border-radius: var(--radius-sm);
            }
        `,
        diagramStyles,
    ];

    static properties = {
        sessions: { type: Array },
        selectedSession: { type: Object },
        selectedSessionId: { type: String },
        loading: { type: Boolean },
        activeTab: { type: String },
        conversationMode: { type: String },
        searchQuery: { type: String },
        copiedIndex: { type: Number },
        exportStatus: { type: String },
    };

    constructor() {
        super();
        this.sessions = [];
        this.selectedSession = null;
        this.selectedSessionId = null;
        this.loading = true;
        this.activeTab = 'conversation';
        this.conversationMode = 'qa';
        this.searchQuery = '';
        this.copiedIndex = -1;
        this.exportStatus = '';
        this._copyTimer = null;
        this._exportTimer = null;
        this.loadSessions();
    }

    disconnectedCallback() {
        super.disconnectedCallback();
        clearTimeout(this._copyTimer);
        clearTimeout(this._exportTimer);
    }

    async loadSessions() {
        try {
            this.loading = true;
            this.sessions = await cheatingDaddy.storage.getAllSessions();
        } catch (error) {
            console.error('Error loading sessions:', error);
            this.sessions = [];
        } finally {
            this.loading = false;
            this.requestUpdate();
        }
    }

    async openSession(sessionId) {
        try {
            const session = await cheatingDaddy.storage.getSession(sessionId);
            if (session) {
                this.selectedSession = session;
                this.selectedSessionId = sessionId;
                this.activeTab = 'conversation';
                this.conversationMode = 'qa';
                this.exportStatus = '';
                this.requestUpdate();
            }
        } catch (error) {
            console.error('Error loading session:', error);
        }
    }

    closeSession() {
        this.selectedSession = null;
        this.selectedSessionId = null;
        this.activeTab = 'conversation';
        this.exportStatus = '';
    }

    handleSearchInput(e) {
        this.searchQuery = e.target.value;
    }

    formatDate(timestamp) {
        const date = new Date(timestamp);
        return date.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
    }

    formatTime(timestamp) {
        const date = new Date(timestamp);
        return date.toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit' });
    }

    // Time to the first words of an answer; sessions from before it was measured have none.
    formatLatency(ms) {
        return Number.isFinite(ms) ? ` · ${(ms / 1000).toFixed(1)}s` : '';
    }

    formatDuration(ms) {
        const totalSec = Math.max(0, Math.round((Number(ms) || 0) / 1000));
        if (totalSec < 60) return `${totalSec}s`;
        const hours = Math.floor(totalSec / 3600);
        const mins = Math.floor((totalSec % 3600) / 60);
        if (hours > 0) return `${hours}h ${mins}m`;
        return `${mins}m`;
    }

    getProfileNames() {
        return {
            discussant: 'Meeting Q&A',
            interview: 'Job Interview',
            sales: 'Sales Call',
            meeting: 'Business Meeting',
            presentation: 'Presentation',
            negotiation: 'Negotiation',
            exam: 'Exam Assistant',
        };
    }

    _getProfileLabel(session) {
        if (session?.profile) {
            const names = this.getProfileNames();
            return names[session.profile] || session.profile;
        }
        return 'Session';
    }

    _getSessionTitle(session) {
        if (session?.title && String(session.title).trim()) return session.title;
        return `${this._getProfileLabel(session)} · ${this.formatDate(session.createdAt)}`;
    }

    getSessionPreview(session) {
        const parts = [];
        if (session.messageCount > 0) parts.push(`${session.messageCount} messages`);
        if (session.screenAnalysisCount > 0) parts.push(`${session.screenAnalysisCount} screen`);
        if (session.profile) {
            const profileNames = this.getProfileNames();
            parts.push(profileNames[session.profile] || session.profile);
        }
        return parts.length > 0 ? parts.join(' · ') : 'Empty session';
    }

    getFilteredSessions() {
        if (!this.searchQuery.trim()) return this.sessions;
        const q = this.searchQuery.trim().toLowerCase();
        return this.sessions.filter(session => {
            const title = this._getSessionTitle(session).toLowerCase();
            const preview = this.getSessionPreview(session).toLowerCase();
            const date = this.formatDate(session.createdAt).toLowerCase();
            const fullText = (session.searchText || '').toLowerCase();
            return title.includes(q) || preview.includes(q) || date.includes(q) || fullText.includes(q);
        });
    }

    collectConversation(session, mode = this.conversationMode) {
        const messages = [];
        const history = session?.conversationHistory || [];
        history.forEach(turn => {
            const hasAnswer = Boolean(turn.ai_response && String(turn.ai_response).trim());
            if (mode === 'qa' && !hasAnswer) return;
            if (turn.transcription) {
                messages.push({
                    type: 'user',
                    content: turn.transcription,
                    timestamp: turn.timestamp,
                    source: turn.source || 'audio',
                    sender: turn.sender || '',
                });
            }
            if (hasAnswer)
                messages.push({
                    type: 'ai',
                    content: turn.ai_response,
                    timestamp: turn.timestamp,
                    interrupted: Boolean(turn.interrupted),
                    ttfwMs: turn.ttfwMs,
                });
        });
        return messages;
    }

    updated(changedProperties) {
        super.updated(changedProperties);
        this.mountDiagrams();
    }

    // Lit leaves an unchanged answer alone, so a diagram that is drawn stays until the answer or the session changes.
    mountDiagrams() {
        if (!window.DiscussantDiagrams) return;
        const root = this.shadowRoot;
        for (const body of root.querySelectorAll('.markdown-body')) {
            if (!body.querySelector('code.language-mermaid')) continue;
            this._diagrams ??= createDiagramMounter({ onFixed: (broken, fixed) => this.storeDiagramFix(broken, fixed) });
            this._diagrams.mount(body, root);
        }
    }

    // The page keeps showing the drawn diagram; the saved session, Copy and the export get the corrected source.
    async storeDiagramFix(broken, fixed) {
        const sessionId = this.selectedSessionId;
        try {
            const result = await window.electronAPI.invoke('diagram:store-fix', { sessionId, broken, fixed });
            if (!result?.success) throw new Error(result?.error);
            if (this.selectedSessionId === sessionId) this.selectedSession = await cheatingDaddy.storage.getSession(sessionId);
        } catch (e) {
            console.error('Saving the repaired diagram failed:', e);
        }
    }

    escapeHtml(text) {
        const div = document.createElement('div');
        div.textContent = String(text ?? '');
        return div.innerHTML;
    }

    renderMarkdown(content) {
        const md = window.DiscussantMarkdown;
        if (window.marked && window.DOMPurify && md) {
            try {
                return md.renderMarkdownWithMath(content, {
                    marked: window.marked,
                    sanitize: html => window.DOMPurify.sanitize(html),
                    katex: window.katex,
                });
            } catch (error) {
                console.warn('Error parsing history markdown:', error);
            }
        }
        return this.escapeHtml(content);
    }

    async copyAnswer(content, index) {
        try {
            await navigator.clipboard.writeText(String(content ?? ''));
            this.copiedIndex = index;
            clearTimeout(this._copyTimer);
            this._copyTimer = setTimeout(() => {
                this.copiedIndex = -1;
            }, 1500);
        } catch (error) {
            console.error('Failed to copy answer:', error);
        }
    }

    async exportSessionMarkdown() {
        if (!this.selectedSessionId) return;
        try {
            const res = await cheatingDaddy.storage.exportSessionMarkdown(this.selectedSessionId);
            if (!res?.success) throw new Error(res?.error || 'Export failed');
            if (res.data?.canceled) return;
            this.exportStatus = 'Exported .md';
            clearTimeout(this._exportTimer);
            this._exportTimer = setTimeout(() => {
                this.exportStatus = '';
            }, 3000);
        } catch (error) {
            console.error('Export failed:', error);
            this.exportStatus = 'Export failed';
            clearTimeout(this._exportTimer);
            this._exportTimer = setTimeout(() => {
                this.exportStatus = '';
            }, 3000);
        }
    }

    renderTabContent() {
        if (!this.selectedSession) return html`<div class="empty">Select a session.</div>`;

        if (this.activeTab === 'conversation') {
            const messages = this.collectConversation(this.selectedSession, this.conversationMode);
            if (!messages.length) {
                return html`<div class="empty">${this.conversationMode === 'qa' ? 'No Q&A answers in this session.' : 'No conversation data.'}</div>`;
            }
            return messages.map((msg, idx) =>
                msg.type === 'ai'
                    ? html`
                          <div class="message-row ai">
                              <div class="message">
                                  <div class="markdown-body" .innerHTML=${this.renderMarkdown(msg.content)}></div>
                                  <div class="message-footer">
                                      <span class="message-meta" title=${Number.isFinite(msg.ttfwMs) ? 'Time to the first words of the answer' : ''}
                                          >${this.formatTime(msg.timestamp)}${msg.interrupted ? ' · Interrupted' : ''}${this.formatLatency(msg.ttfwMs)}</span
                                      >
                                      <button class="copy-btn" @click=${() => this.copyAnswer(msg.content, idx)}>
                                          ${this.copiedIndex === idx ? 'Copied' : 'Copy'}
                                      </button>
                                  </div>
                              </div>
                          </div>
                      `
                    : html`
                          <div class="message-row user">
                              <div class="message">
                                  <div class="message-body">${msg.content}</div>
                                  <div class="message-footer">
                                      <span class="message-meta">${this.formatTime(msg.timestamp)}</span>
                                  </div>
                              </div>
                          </div>
                      `
            );
        }

        if (this.activeTab === 'screen') {
            const screen = this.selectedSession.screenAnalysisHistory || [];
            if (!screen.length) return html`<div class="empty">No screen analysis data.</div>`;
            return screen.map(
                (entry, idx) => html`
                    <div class="message-row screen">
                        <div class="message">
                            <div class="markdown-body" .innerHTML=${this.renderMarkdown(entry.response || '')}></div>
                            <div class="message-footer">
                                <span class="message-meta">${this.formatTime(entry.timestamp)}</span>
                                <button class="copy-btn" @click=${() => this.copyAnswer(entry.response || '', 10000 + idx)}>
                                    ${this.copiedIndex === 10000 + idx ? 'Copied' : 'Copy'}
                                </button>
                            </div>
                        </div>
                    </div>
                `
            );
        }

        const profile = this.selectedSession.profile;
        const prompt = this.selectedSession.customPrompt;
        const prepFiles = this.selectedSession.prepFiles || [];
        const model = this.selectedSession.model;
        const durationMs =
            typeof this.selectedSession.durationMs === 'number'
                ? this.selectedSession.durationMs
                : Math.max(0, (this.selectedSession.lastUpdated || this.selectedSession.createdAt) - this.selectedSession.createdAt);

        if (!profile && !prompt && !prepFiles.length && !model) {
            return html`<div class="empty">No context saved for this session.</div>`;
        }

        return html`
            ${
                profile
                    ? html`
                          <div class="context-row">
                              <span class="context-key">Profile</span>
                              <span class="context-value">${this.getProfileNames()[profile] || profile}</span>
                          </div>
                      `
                    : ''
            }
            <div class="context-row">
                <span class="context-key">Duration</span>
                <span class="context-value">${this.formatDuration(durationMs)}</span>
            </div>
            ${
                model
                    ? html`
                          <div class="context-row">
                              <span class="context-key">Model</span>
                              <span class="context-value">${model}</span>
                          </div>
                      `
                    : ''
            }
            ${
                prepFiles.length
                    ? html`
                          <div class="context-row">
                              <span class="context-key">Prep Files</span>
                              <span class="context-value">${prepFiles.join(', ')}</span>
                          </div>
                      `
                    : ''
            }
            ${
                prompt
                    ? html`
                          <div class="context-row">
                              <span class="context-key">Prompt</span>
                              <span class="context-value">${prompt}</span>
                          </div>
                      `
                    : ''
            }
        `;
    }

    renderListView() {
        const filteredSessions = this.getFilteredSessions();
        return html`
            <div class="page-title">History</div>

            <div class="search-wrap">
                <svg
                    class="search-icon"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    stroke-width="2"
                    stroke-linecap="round"
                    stroke-linejoin="round"
                >
                    <circle cx="11" cy="11" r="8" />
                    <line x1="21" y1="21" x2="16.65" y2="16.65" />
                </svg>
                <input
                    class="control"
                    type="text"
                    placeholder="Search titles, questions, answers..."
                    .value=${this.searchQuery}
                    @input=${this.handleSearchInput}
                />
            </div>

            <section class="list-shell">
                <div class="sessions-list">
                    ${this.loading ? html`<div class="empty" style="margin:var(--space-md);">Loading sessions...</div>` : ''}
                    ${!this.loading && filteredSessions.length === 0 ? html`<div class="empty" style="margin:var(--space-md);">No matching sessions.</div>` : ''}
                    ${
                        !this.loading
                            ? filteredSessions.map(
                                  session => html`
                                      <button class="session-card" @click=${() => this.openSession(session.sessionId)}>
                                          <div class="session-left">
                                              <span class="session-title">${this._getSessionTitle(session)}</span>
                                              <span class="session-date"
                                                  >${this.formatDate(session.createdAt)} · ${this.formatTime(session.createdAt)} ·
                                                  ${this._getProfileLabel(session)}${session.durationMs ? ` · ${this.formatDuration(session.durationMs)}` : ''}</span
                                              >
                                          </div>
                                          <div class="session-right">
                                              ${session.messageCount > 0 ? html`<span class="session-badge">${session.messageCount} turns</span>` : ''}
                                          </div>
                                      </button>
                                  `
                              )
                            : ''
                    }
                </div>
            </section>
        `;
    }

    renderDetailView() {
        const qaCount = this.collectConversation(this.selectedSession, 'qa').length;
        const fullCount = this.collectConversation(this.selectedSession, 'full').length;
        const screenCount = this.selectedSession?.screenAnalysisHistory?.length || 0;

        return html`
            <div class="page-title">${this._getSessionTitle(this.selectedSession)}</div>
            <div class="detail-top">
                <div class="detail-top-left">
                    <button class="back-btn" @click=${this.closeSession}>
                        <svg
                            width="20"
                            height="20"
                            viewBox="0 0 24 24"
                            fill="none"
                            stroke="currentColor"
                            stroke-width="2"
                            stroke-linecap="round"
                            stroke-linejoin="round"
                        >
                            <polyline points="15 18 9 12 15 6" />
                        </svg>
                    </button>
                    <span class="detail-info"
                        >${this._getProfileLabel(this.selectedSession)} · ${this.formatDate(this.selectedSession.createdAt)} ·
                        ${this.formatTime(this.selectedSession.createdAt)}</span
                    >
                </div>
                ${this.exportStatus ? html`<span class="export-status">${this.exportStatus}</span>` : ''}
                <button class="action-btn" @click=${this.exportSessionMarkdown}>Export .md</button>
            </div>
            <div class="toolbar-row">
                <div class="tab-row">
                    <button
                        class="tab-btn ${this.activeTab === 'conversation' ? 'active' : ''}"
                        @click=${() => {
                            this.activeTab = 'conversation';
                        }}
                    >
                        Conversation (${fullCount})
                    </button>
                    <button
                        class="tab-btn ${this.activeTab === 'screen' ? 'active' : ''}"
                        @click=${() => {
                            this.activeTab = 'screen';
                        }}
                    >
                        Screen (${screenCount})
                    </button>
                    <button
                        class="tab-btn ${this.activeTab === 'context' ? 'active' : ''}"
                        @click=${() => {
                            this.activeTab = 'context';
                        }}
                    >
                        Context
                    </button>
                </div>
                ${
                    this.activeTab === 'conversation'
                        ? html`
                              <div class="tab-row">
                                  <button
                                      class="tab-btn ${this.conversationMode === 'qa' ? 'active' : ''}"
                                      @click=${() => {
                                          this.conversationMode = 'qa';
                                      }}
                                  >
                                      Q&amp;A only (${qaCount})
                                  </button>
                                  <button
                                      class="tab-btn ${this.conversationMode === 'full' ? 'active' : ''}"
                                      @click=${() => {
                                          this.conversationMode = 'full';
                                      }}
                                  >
                                      Full transcript (${fullCount})
                                  </button>
                              </div>
                          `
                        : ''
                }
            </div>
            <section class="details-scroll">${this.renderTabContent()}</section>
        `;
    }

    render() {
        return html`
            <link rel="stylesheet" href="assets/katex/katex.min.css" />
            <div class="unified-page">
                <div class="unified-wrap">${this.selectedSession ? this.renderDetailView() : this.renderListView()}</div>
            </div>
        `;
    }
}

customElements.define('history-view', HistoryView);
