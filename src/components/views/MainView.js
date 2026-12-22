import { html, css, LitElement } from '../../assets/lit-core-2.7.4.min.js';
import './PrepMaterialsPanel.js';

export class MainView extends LitElement {
    static styles = css`
        * {
            font-family: var(--font);
            cursor: default;
            user-select: none;
            box-sizing: border-box;
        }

        :host {
            height: 100%;
            display: flex;
            flex-direction: column;
            align-items: center;
            justify-content: center;
            padding: var(--space-xl) var(--space-lg);
        }

        .form-wrapper {
            width: 100%;
            max-width: 420px;
            display: flex;
            flex-direction: column;
            gap: var(--space-md);
        }

        .page-title {
            font-size: var(--font-size-xl);
            font-weight: var(--font-weight-semibold);
            color: var(--text-primary);
            margin-bottom: var(--space-xs);
        }

        .page-title .mode-suffix {
            opacity: 0.5;
        }

        .page-subtitle {
            font-size: var(--font-size-sm);
            color: var(--text-muted);
            margin-bottom: var(--space-md);
        }

        .config-section {
            border: 1px solid var(--border);
            border-radius: var(--radius-md);
            background: var(--bg-surface);
            overflow: hidden;
        }

        .vertex-summary {
            display: flex;
            flex-direction: column;
            gap: 4px;
            padding: var(--space-sm) var(--space-md);
        }

        .vertex-summary-row {
            display: flex;
            justify-content: space-between;
            gap: var(--space-md);
            font-size: var(--font-size-sm);
        }

        .vertex-key {
            color: var(--text-muted);
        }

        .vertex-val {
            color: var(--text-primary);
            font-family: var(--font-mono);
            overflow: hidden;
            text-overflow: ellipsis;
            white-space: nowrap;
        }

        .prep-section:empty {
            display: none;
        }

        .form-hint {
            font-size: var(--font-size-xs);
            color: var(--text-muted);
        }

        .form-hint a,
        .form-hint span.link {
            color: var(--accent);
            text-decoration: none;
            cursor: pointer;
        }

        .form-hint span.link:hover {
            text-decoration: underline;
        }

        /* ── Start button ── */

        .start-button {
            position: relative;
            overflow: hidden;
            background: var(--start-button-background, var(--accent));
            color: var(--start-button-color, var(--bg-app));
            border: none;
            padding: 12px var(--space-md);
            border-radius: var(--radius-sm);
            font-size: var(--font-size-base);
            font-weight: var(--font-weight-semibold);
            cursor: pointer;
            width: 100%;
            display: flex;
            align-items: center;
            justify-content: center;
            gap: var(--space-sm);
        }

        .start-button .btn-label {
            position: relative;
            z-index: 2;
            display: flex;
            align-items: center;
            gap: var(--space-sm);
        }

        .start-button {
            transition: opacity 0.12s ease, transform 0.08s ease;
        }

        .start-button:hover:not(:disabled) {
            opacity: 0.9;
        }

        .start-button:active:not(:disabled) {
            transform: scale(0.985);
            opacity: 0.85;
        }

        .start-button:disabled,
        .start-button.disabled {
            opacity: 0.78;
            cursor: wait;
        }

        .start-spinner {
            width: 14px;
            height: 14px;
            border: 2px solid currentColor;
            border-right-color: transparent;
            border-radius: 50%;
            display: inline-block;
            animation: start-spin 0.7s linear 60;
            flex-shrink: 0;
        }

        @keyframes start-spin {
            to {
                transform: rotate(360deg);
            }
        }

        .start-error {
            margin-top: 8px;
            color: var(--error-color);
            font-size: 12px;
        }

        .start-button.disabled {
            opacity: 0.5;
            cursor: not-allowed;
        }

        .start-button.disabled:hover {
            opacity: 0.5;
        }

        .shortcut-hint {
            display: inline-flex;
            align-items: center;
            gap: 2px;
            opacity: 0.5;
            font-family: var(--font-mono);
        }
    `;

    static properties = {
        onStart: { type: Function },
        isInitializing: { type: Boolean },
        startError: { type: String },
        onOpenAiSettings: { type: Function },
        _vertex: { state: true },
    };

    constructor() {
        super();
        this.onStart = () => {};
        this.isInitializing = false;
        this.onOpenAiSettings = () => {};
        this._vertex = { project: '', location: 'global', model: 'gemini-transcribe-live-1 → gemini-helium' };
        this.boundKeydownHandler = this._handleKeydown.bind(this);
        this._loadFromStorage();
    }

    async _loadFromStorage() {
        try {
            const prefs = await cheatingDaddy.storage.getPreferences();
            const live = prefs.vertexMode === 'live';
            this._vertex = {
                project: prefs.vertexProject || '',
                location: live ? prefs.vertexSttLocation : `${prefs.vertexSttLocation} → ${prefs.vertexLocation}`,
                model: live ? prefs.vertexModel : `${prefs.vertexSttModel} → ${prefs.vertexCascadeModel} (${prefs.vertexThinkingLevel})`,
            };
        } catch (e) {
            console.error('Error loading MainView storage:', e);
        }
    }

    connectedCallback() {
        super.connectedCallback();
        document.addEventListener('keydown', this.boundKeydownHandler);
    }

    disconnectedCallback() {
        super.disconnectedCallback();
        document.removeEventListener('keydown', this.boundKeydownHandler);
    }

    _handleKeydown(e) {
        const isMac = navigator.platform.toUpperCase().indexOf('MAC') >= 0;
        if ((isMac ? e.metaKey : e.ctrlKey) && e.key === 'Enter') {
            e.preventDefault();
            this._handleStart();
        }
    }

    _handleStart() {
        if (this.isInitializing) return;
        this.onStart();
    }

    // ── Render helpers ──

    _renderStartButton() {
        const isMac = navigator.platform.toUpperCase().indexOf('MAC') >= 0;

        const cmdIcon = html`<svg
            xmlns="http://www.w3.org/2000/svg"
            width="12"
            height="12"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            stroke-width="3"
            stroke-linecap="round"
            stroke-linejoin="round"
        >
            <path
                d="M18 3a3 3 0 0 0-3 3v12a3 3 0 0 0 3 3 3 3 0 0 0 3-3 3 3 0 0 0-3-3H6a3 3 0 0 0-3 3 3 3 0 0 0 3 3 3 3 0 0 0 3-3V6a3 3 0 0 0-3-3 3 3 0 0 0-3 3 3 3 0 0 0 3 3h12a3 3 0 0 0 3-3 3 3 0 0 0-3-3z"
            />
        </svg>`;
        const ctrlIcon = html`<svg
            xmlns="http://www.w3.org/2000/svg"
            width="12"
            height="12"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            stroke-width="3"
            stroke-linecap="round"
            stroke-linejoin="round"
        >
            <path d="M6 15l6-6 6 6" />
        </svg>`;
        const enterIcon = html`<svg
            xmlns="http://www.w3.org/2000/svg"
            width="12"
            height="12"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            stroke-width="3"
            stroke-linecap="round"
            stroke-linejoin="round"
        >
            <path d="M9 10l-5 5 5 5" />
            <path d="M20 4v7a4 4 0 0 1-4 4H4" />
        </svg>`;

        return html`
            <button
                class="start-button ${this.isInitializing ? 'disabled' : ''}"
                ?disabled=${this.isInitializing}
                aria-busy=${this.isInitializing ? 'true' : 'false'}
                @click=${() => this._handleStart()}
            >
                <span class="btn-label">
                    ${this.isInitializing
                        ? html`<span class="start-spinner" aria-hidden="true"></span>Starting…`
                        : html`Start Listening <span class="shortcut-hint">${isMac ? cmdIcon : ctrlIcon}${enterIcon}</span>`}
                </span>
            </button>
        `;
    }

    _renderVertexMode() {
        const v = this._vertex;
        return html`
            <div class="config-section vertex-summary">
                <div class="vertex-summary-row">
                    <span class="vertex-key">Project</span><span class="vertex-val">${v.project || 'auto-detect (gcloud)'}</span>
                </div>
                <div class="vertex-summary-row"><span class="vertex-key">Region</span><span class="vertex-val">${v.location}</span></div>
                <div class="vertex-summary-row"><span class="vertex-key">Model</span><span class="vertex-val">${v.model}</span></div>
                <div class="form-hint"><span class="link" @click=${() => this.onOpenAiSettings()}>Open AI Settings</span></div>
            </div>

            <section class="prep-section">
                <prep-materials-panel></prep-materials-panel>
            </section>

            ${this._renderStartButton()} ${this.startError ? html`<div class="start-error" role="alert">${this.startError}</div>` : ''}
        `;
    }

    render() {
        return html`
            <div class="form-wrapper">
                <div class="page-title">Discussant <span class="mode-suffix">Vertex AI</span></div>
                <div class="page-subtitle">Real-time meeting Q&A powered by Vertex AI Gemini Live</div>
                ${this._renderVertexMode()}
            </div>
        `;
    }
}

customElements.define('main-view', MainView);
