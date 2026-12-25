import { html, css, LitElement } from '../../assets/lit-core-2.7.4.min.js';

const FACTS_SAVE_DELAY_MS = 600;
const ACCEPTED_EXTS = ['txt', 'md', 'markdown', 'html', 'htm', 'pdf', 'docx', 'csv', 'json'];

function formatChars(n) {
    if (n < 1000) return `${n} chars`;
    return `${(n / 1000).toFixed(n < 10000 ? 1 : 0)}k chars`;
}

function ipc() {
    return window.electronAPI;
}

// Its own card on the Home page, styled like the Preparatory materials card.
export class MyFactsPanel extends LitElement {
    static properties = {
        _facts: { state: true },
        _factsText: { state: true },
        _error: { state: true },
        _dragging: { state: true },
        _busy: { state: true },
    };

    static styles = css`
        * {
            box-sizing: border-box;
            font-family: var(--font);
            cursor: default;
        }

        :host {
            display: block;
            width: 100%;
        }

        .panel {
            display: flex;
            flex-direction: column;
            gap: var(--space-sm);
            border: 1px solid var(--border);
            border-radius: var(--radius-md);
            background: var(--bg-surface);
            padding: var(--space-md);
        }

        .header {
            display: flex;
            align-items: center;
            justify-content: space-between;
            gap: var(--space-sm);
        }

        .title {
            color: var(--text-primary);
            font-size: var(--font-size-sm);
            font-weight: var(--font-weight-semibold);
        }

        .summary {
            color: var(--text-secondary);
            font-size: var(--font-size-xs);
            background: var(--bg-elevated);
            border: 1px solid var(--border);
            border-radius: 999px;
            padding: 2px 8px;
            white-space: nowrap;
            margin-left: auto;
        }

        button {
            cursor: pointer;
            font-size: var(--font-size-xs);
            color: var(--text-primary);
            background: var(--bg-elevated);
            border: 1px solid var(--border-strong);
            border-radius: var(--radius-sm);
            padding: 4px 10px;
            transition: background var(--transition);
        }

        button:hover:not(:disabled) {
            background: var(--bg-hover);
        }

        .remove {
            border: none;
            background: transparent;
            color: var(--text-muted);
            padding: 0 4px;
            font-size: var(--font-size-sm);
            line-height: 1;
        }

        .remove:hover:not(:disabled) {
            color: var(--danger);
            background: transparent;
        }

        textarea {
            width: 100%;
            min-height: 72px;
            resize: vertical;
            background: var(--bg-app);
            color: var(--text-primary);
            border: 1px solid var(--border);
            border-radius: var(--radius-sm);
            padding: var(--space-sm);
            font-size: var(--font-size-xs);
            line-height: var(--line-height);
            cursor: text;
            user-select: text;
        }

        textarea:focus {
            outline: none;
            border-color: var(--accent);
        }

        textarea::placeholder {
            color: var(--text-muted);
        }

        .hint {
            color: var(--text-secondary);
            font-size: var(--font-size-xs);
        }

        .body {
            display: flex;
            flex-direction: column;
            gap: 6px;
        }

        .facts-list {
            list-style: none;
            margin: 0;
            padding: 0;
            display: flex;
            flex-direction: column;
            gap: 2px;
            max-height: 180px;
            overflow-y: auto;
        }

        .fact {
            display: flex;
            align-items: flex-start;
            gap: var(--space-sm);
            padding: 3px 0;
            font-size: var(--font-size-xs);
            color: var(--text-primary);
        }

        .fact.left-out .fact-text {
            color: var(--text-muted);
        }

        .fact-text {
            flex: 1;
            min-width: 0;
            line-height: var(--line-height);
            user-select: text;
        }

        .fact-source {
            color: var(--text-muted);
            font-size: 10px;
            max-width: 140px;
            overflow: hidden;
            text-overflow: ellipsis;
            white-space: nowrap;
            border: 1px solid var(--border);
            border-radius: 999px;
            padding: 1px 7px;
            flex-shrink: 0;
        }

        .fact button {
            padding: 2px 8px;
            flex-shrink: 0;
        }

        .facts-footer {
            display: flex;
            align-items: center;
            justify-content: space-between;
            gap: var(--space-sm);
        }

        .link-btn {
            border: none;
            background: transparent;
            color: var(--text-secondary);
            padding: 0;
            text-decoration: underline;
        }

        .actions {
            display: flex;
            gap: var(--space-xs);
        }

        button:disabled {
            opacity: 0.5;
            cursor: not-allowed;
        }

        .dropzone {
            border: 1px dashed var(--border-strong);
            border-radius: var(--radius-sm);
            padding: var(--space-sm) var(--space-md);
            color: var(--text-muted);
            font-size: var(--font-size-xs);
            text-align: center;
            transition:
                border-color var(--transition),
                background var(--transition);
        }

        .dropzone.dragging {
            border-color: var(--accent);
            background: var(--bg-elevated);
            color: var(--text-secondary);
        }

        .file-list {
            list-style: none;
            margin: 0;
            padding: 0;
            display: flex;
            flex-direction: column;
            gap: 2px;
            max-height: 160px;
            overflow-y: auto;
        }

        .file {
            display: flex;
            align-items: center;
            gap: var(--space-sm);
            padding: 4px 0;
            border-radius: var(--radius-sm);
            font-size: var(--font-size-xs);
        }

        .file:hover {
            background: var(--bg-hover);
        }

        .badge {
            font-family: var(--font-mono);
            font-size: 10px;
            text-transform: uppercase;
            color: var(--accent);
            border: 1px solid var(--border-strong);
            border-radius: var(--radius-sm);
            width: 54px;
            height: 22px;
            padding: 0;
            display: inline-flex;
            align-items: center;
            justify-content: center;
            flex-shrink: 0;
        }

        .name {
            color: var(--text-primary);
            flex: 1;
            min-width: 0;
            overflow: hidden;
            text-overflow: ellipsis;
            white-space: nowrap;
        }

        .chars {
            color: var(--text-muted);
            white-space: nowrap;
        }

        .truncated {
            color: var(--warning);
        }

        .error {
            display: flex;
            align-items: flex-start;
            justify-content: space-between;
            gap: var(--space-sm);
            color: var(--danger);
            font-size: var(--font-size-xs);
            background: color-mix(in srgb, var(--danger) 10%, transparent);
            border-radius: var(--radius-sm);
            padding: 4px 8px;
            white-space: pre-line;
        }
    `;

    constructor() {
        super();
        this._facts = null;
        this._factsText = '';
        this._error = '';
        this._dragging = false;
        this._busy = false;
        this._factsTimer = null;
        this._factsSaving = null;
        this._factsVersion = 0;
        this._errorTimer = null;
        // Start (button or Cmd+Enter) asks every panel to finish saving before the prompt is built.
        this._onFlushRequest = e => {
            if (!Array.isArray(e.detail?.pending)) return;
            const facts = this._pendingFactsSave();
            if (facts) e.detail.pending.push(facts);
        };
        // Prep files, packs or the Prep Brief changed: the extracted facts may have changed.
        this._onPrepChanged = () => this._loadFacts();
        this._onWindowFocus = () => this._loadFacts();
    }

    connectedCallback() {
        super.connectedCallback();
        this._loadFacts();
        window.addEventListener('focus', this._onWindowFocus);
        window.addEventListener('discussant:flush-prep', this._onFlushRequest);
        window.addEventListener('prep-changed', this._onPrepChanged);
    }

    disconnectedCallback() {
        super.disconnectedCallback();
        window.removeEventListener('focus', this._onWindowFocus);
        window.removeEventListener('discussant:flush-prep', this._onFlushRequest);
        window.removeEventListener('prep-changed', this._onPrepChanged);
        if (this._factsTimer) this._flushFacts();
        clearTimeout(this._errorTimer);
    }

    _showError(message) {
        this._error = message;
        clearTimeout(this._errorTimer);
        this._errorTimer = setTimeout(() => (this._error = ''), 8000);
    }

    async _loadFacts() {
        const version = this._factsVersion;
        try {
            const res = await ipc().invoke('my-facts:get');
            if (!res?.success) throw new Error(res?.error || 'Could not load My Facts');
            this._applyFacts(res.data, { keepText: version !== this._factsVersion });
        } catch (err) {
            this._showError(err.message);
        }
    }

    async _addFiles(channel, ...args) {
        this._busy = true;
        try {
            const res = await ipc().invoke(channel, ...args);
            if (!res?.success) throw new Error(res?.error || 'Could not add files');
            this._applyFacts(res.data);
            if (res.data?.errors?.length) this._showError(res.data.errors.map(e => `${e.name}: ${e.error}`).join('\n'));
        } catch (err) {
            this._showError(err.message);
        } finally {
            this._busy = false;
        }
    }

    _pickFiles() {
        return this._addFiles('my-facts:pick-files');
    }

    _removeFile(id) {
        return this._addFiles('my-facts:remove-file', id);
    }

    _onDragOver(e) {
        e.preventDefault();
        e.dataTransfer.dropEffect = 'copy';
        this._dragging = true;
    }

    _onDragLeave(e) {
        if (!e.currentTarget.contains(e.relatedTarget)) this._dragging = false;
    }

    async _onDrop(e) {
        e.preventDefault();
        this._dragging = false;
        const paths = [];
        const rejected = [];
        for (const file of e.dataTransfer?.files || []) {
            const ext = file.name.split('.').pop().toLowerCase();
            const filePath = window.electronAPI.getPathForFile(file);
            if (!ACCEPTED_EXTS.includes(ext) || !filePath) rejected.push(file.name);
            else paths.push(filePath);
        }
        if (rejected.length) this._showError(`Unsupported file${rejected.length > 1 ? 's' : ''}: ${rejected.join(', ')}`);
        if (paths.length) await this._addFiles('my-facts:add-files', paths);
    }

    _applyFacts(state, { keepText = false } = {}) {
        if (!state) return;
        this._facts = state;
        if (!keepText && !this._factsTimer && !this._factsSaving) this._factsText = state.text || '';
    }

    _onFactsInput(e) {
        this._factsText = e.target.value;
        this._factsVersion++;
        clearTimeout(this._factsTimer);
        this._factsTimer = setTimeout(() => this._flushFacts(), FACTS_SAVE_DELAY_MS);
    }

    _flushFacts() {
        clearTimeout(this._factsTimer);
        this._factsTimer = null;
        const version = this._factsVersion;
        const save = (async () => {
            try {
                const res = await ipc().invoke('my-facts:set-text', this._factsText);
                if (!res?.success) throw new Error(res?.error || 'Could not save My Facts');
                this._applyFacts(res.data, { keepText: version !== this._factsVersion });
            } catch (err) {
                this._showError(err.message);
            }
        })();
        this._factsSaving = save;
        save.finally(() => {
            if (this._factsSaving === save) this._factsSaving = null;
        });
        return save;
    }

    _pendingFactsSave() {
        return this._factsTimer ? this._flushFacts() : this._factsSaving;
    }

    async _factAction(channel, text) {
        // Save what is typed first, so Keep adds to the latest list.
        const pending = this._pendingFactsSave();
        if (pending) await pending;
        try {
            const res = await ipc().invoke(channel, ...(text === undefined ? [] : [text]));
            if (!res?.success) throw new Error(res?.error || 'Could not update My Facts');
            this._applyFacts(res.data);
        } catch (err) {
            this._showError(err.message);
        }
    }

    render() {
        const f = this._facts;
        const extracted = f?.extracted || [];
        return html`
            <div class="panel">
                <div class="header">
                    <span class="title">My Facts</span>
                    ${
                        f
                            ? html`<span class="summary" title="Facts used when a question is about you">
                                  ${f.files?.length ? `${f.files.length} file${f.files.length === 1 ? '' : 's'} · ` : ''}${f.count} of ${f.maxFacts} facts
                              </span>`
                            : ''
                    }
                    <div class="actions">
                        <button ?disabled=${this._busy} @click=${this._pickFiles}>${this._busy ? 'Loading…' : 'Add Files'}</button>
                    </div>
                </div>

                <div class="body">
                    <textarea
                        aria-label="My Facts"
                        maxlength="20000"
                        placeholder="One fact per line, e.g. I led the search relevance team at ..."
                        .value=${this._factsText}
                        @input=${this._onFactsInput}
                        @blur=${() => this._factsTimer && this._flushFacts()}
                    ></textarea>
                    <div
                        class="dropzone ${this._dragging ? 'dragging' : ''}"
                        @dragover=${this._onDragOver}
                        @dragleave=${this._onDragLeave}
                        @drop=${this._onDrop}
                    >
                        Drop your CV, LinkedIn export or bio here (.txt, .md, .html, .pdf, .docx, .csv or .json)
                    </div>
                    ${
                        f?.files?.length
                            ? html`<ul class="file-list">
                                  ${f.files.map(
                                      file =>
                                          html`<li class="file" title=${file.preview || ''}>
                                              <span class="badge">${file.ext}</span>
                                              <span class="name">${file.name}</span>
                                              <span
                                                  class="chars ${file.truncated ? 'truncated' : ''}"
                                                  title=${file.truncated ? 'Truncated to fit the size limit' : ''}
                                                  >${formatChars(file.charCount)}${file.truncated ? ' (truncated)' : ''}</span
                                              >
                                              <button
                                                  class="remove"
                                                  aria-label="Remove ${file.name}"
                                                  ?disabled=${this._busy}
                                                  @click=${() => this._removeFile(file.id)}
                                              >
                                                  ×
                                              </button>
                                          </li>`
                                  )}
                              </ul>`
                            : ''
                    }
                    <span class="hint">Facts about you, one per line. Whitsun uses these first when a question is about you.</span>
                    ${
                        extracted.length
                            ? html`<span class="hint">Found in your files and transcripts:</span>
                                  <ul class="facts-list">
                                      ${extracted.map(
                                          fact => html`<li class="fact ${fact.included ? '' : 'left-out'}">
                                              <span class="fact-text">${fact.text}</span>
                                              <span class="fact-source" title=${fact.source}>${fact.source}</span>
                                              ${!fact.included ? html`<span class="fact-source">Over the limit</span>` : ''}
                                              <button
                                                  title="Add to your own facts"
                                                  aria-label="Keep: ${fact.text}"
                                                  @click=${() => this._factAction('my-facts:keep', fact.text)}
                                              >
                                                  Keep
                                              </button>
                                              <button
                                                  class="remove"
                                                  title="Remove this fact"
                                                  aria-label="Dismiss: ${fact.text}"
                                                  @click=${() => this._factAction('my-facts:dismiss', fact.text)}
                                              >
                                                  ×
                                              </button>
                                          </li>`
                                      )}
                                  </ul>`
                            : ''
                    }
                    ${
                        f
                            ? html`<div class="facts-footer">
                                  <span class="hint">
                                      ${f.count} of ${f.maxFacts} facts · ${formatChars(f.chars)} of ${formatChars(f.maxChars)} used
                                  </span>
                                  ${
                                      f.dismissedCount
                                          ? html`<button class="link-btn" @click=${() => this._factAction('my-facts:restore-dismissed')}>
                                                Restore ${f.dismissedCount} dismissed
                                            </button>`
                                          : ''
                                  }
                              </div>`
                            : ''
                    }
                </div>

                ${
                    this._error
                        ? html`<div class="error" role="alert">
                              <span>${this._error}</span>
                              <button class="remove" aria-label="Dismiss" @click=${() => (this._error = '')}>×</button>
                          </div>`
                        : ''
                }
            </div>
        `;
    }
}

customElements.define('my-facts-panel', MyFactsPanel);
