import { html, css, LitElement } from '../../assets/lit-core-2.7.4.min.js';
import { unifiedPageStyles } from './sharedPageStyles.js';

const VERTEX_MODES = [
    { value: 'cascade', label: 'Frontier Cascade: live transcription + answer LLM — Default' },
    { value: 'live', label: 'Native Live audio model' },
];

// Answer LLM region (gemini-helium is served from global or us).
const VERTEX_LOCATIONS = [
    { value: 'global', label: 'Global (global) — Default' },
    { value: 'us', label: 'US multi-region (us)' },
    { value: 'us-central1', label: 'US Central (us-central1)' },
    { value: 'eu', label: 'Europe multi-region (eu)' },
];

// Region for Live API sessions: streaming STT in cascade mode, the whole model in native live mode.
const VERTEX_STT_LOCATIONS = [
    { value: 'us-central1', label: 'US Central (us-central1) — Default' },
    { value: 'us', label: 'US multi-region (us)' },
    { value: 'eu', label: 'Europe multi-region (eu)' },
];

const VERTEX_CASCADE_MODELS = [
    { value: 'gemini-helium', label: 'Gemini Helium — Default (1M context)' },
    { value: 'gemini-4-hydrogen', label: 'Gemini 4 Hydrogen' },
    { value: 'gemini-4-neon', label: 'Gemini 4 Neon' },
];

const VERTEX_STT_MODELS = [
    { value: 'gemini-transcribe-live-1', label: 'Gemini Transcribe Live 1 — Default' },
    { value: 'gemini-3.5-transcribe-live', label: 'Gemini 3.5 Transcribe Live' },
];

const THINKING_LEVELS = ['MINIMAL', 'LOW', 'MEDIUM', 'HIGH', 'XHIGH'];

const VERTEX_MODELS = [
    { value: 'gemini-3.8-live', label: 'Gemini 3.8 Live — Default' },
    { value: 'gemini-live-2.5-flash-native-audio', label: 'Gemini 2.5 Flash Live Native Audio' },
];

const AUTH_MODES = [
    { value: 'adc', label: 'Google Cloud ADC (gcloud) — Default' },
    { value: 'service_account', label: 'Service account JSON file' },
    { value: 'access_token', label: 'Manual OAuth2 access token' },
];

const PROVIDERS = [
    { value: 'vertex', label: 'Vertex AI (Recommended)' },
    { value: 'byok', label: 'Own API keys (Gemini / Groq)' },
    { value: 'local', label: 'Local AI' },
];

const isPreset = (list, value) => list.some(o => o.value === value);

export class AICustomizeView extends LitElement {
    static styles = [
        unifiedPageStyles,
        css`
            .unified-page {
                height: 100%;
                overflow-y: auto;
            }
            section.context {
                flex: 1;
                display: flex;
                flex-direction: column;
            }
            .context .form-grid {
                flex: 1;
                display: flex;
                flex-direction: column;
            }
            .context .form-group.vertical {
                flex: 1;
                display: flex;
                flex-direction: column;
            }
            textarea.control {
                flex: 1;
                resize: none;
                overflow-y: auto;
                min-height: 120px;
            }
            .inline {
                display: flex;
                gap: var(--space-sm);
                align-items: center;
            }
            .btn {
                border: 1px solid var(--border);
                border-radius: var(--radius-sm);
                padding: 8px 10px;
                background: var(--bg-elevated);
                color: var(--text-primary);
                font-size: var(--font-size-sm);
                cursor: pointer;
                white-space: nowrap;
            }
            .btn:hover:not(:disabled) {
                border-color: var(--accent);
            }
            .btn:disabled {
                opacity: 0.5;
                cursor: default;
            }
            .custom-input {
                margin-top: 6px;
            }
            .auth-status {
                display: flex;
                align-items: center;
                gap: var(--space-sm);
                font-size: var(--font-size-sm);
                color: var(--text-secondary);
            }
            .dot {
                width: 8px;
                height: 8px;
                border-radius: 50%;
                background: var(--text-muted);
                flex-shrink: 0;
            }
            .dot.ok {
                background: #22c55e;
            }
            .dot.warn {
                background: #f59e0b;
            }
        `,
    ];

    static properties = {
        selectedProfile: { type: String },
        onProfileChange: { type: Function },
        _context: { state: true },
        _provider: { state: true },
        _vertex: { state: true },
        _accessToken: { state: true },
        _custom: { state: true },
        _busy: { state: true },
        _authStatus: { state: true },
    };

    constructor() {
        super();
        this.selectedProfile = 'discussant';
        this.onProfileChange = () => {};
        this._context = '';
        this._provider = 'vertex';
        this._vertex = {
            project: '',
            mode: 'cascade',
            location: 'global',
            sttLocation: 'us-central1',
            model: 'gemini-3.8-live',
            sttModel: 'gemini-transcribe-live-1',
            cascadeModel: 'gemini-helium',
            thinkingLevel: 'MINIMAL',
            authMode: 'adc',
            serviceAccountPath: '',
        };
        this._accessToken = '';
        this._custom = {}; // field -> true when "Custom…" is chosen
        this._busy = '';
        this._authStatus = null; // { ok: boolean, message: string }
        this._loadFromStorage();
    }

    _ipc() {
        return window.require ? window.require('electron').ipcRenderer : null;
    }

    async _loadFromStorage() {
        try {
            const [prefs, creds] = await Promise.all([
                cheatingDaddy.storage.getPreferences(),
                cheatingDaddy.storage.getCredentials().catch(() => ({})),
            ]);
            this._context = prefs.customPrompt || '';
            this._provider = prefs.providerMode && prefs.providerMode !== 'cloud' ? prefs.providerMode : 'vertex';
            const v = this._vertex;
            for (const field of Object.keys(v)) {
                const key = 'vertex' + field[0].toUpperCase() + field.slice(1);
                if (prefs[key]) v[field] = prefs[key];
            }
            this._vertex = { ...v };
            this._accessToken = creds.vertexAccessToken || '';
            this._custom = {
                location: !isPreset(VERTEX_LOCATIONS, v.location),
                sttLocation: !isPreset(VERTEX_STT_LOCATIONS, v.sttLocation),
                model: !isPreset(VERTEX_MODELS, v.model),
                sttModel: !isPreset(VERTEX_STT_MODELS, v.sttModel),
                cascadeModel: !isPreset(VERTEX_CASCADE_MODELS, v.cascadeModel),
            };
        } catch (error) {
            console.error('Error loading AI customize storage:', error);
        }
    }

    _handleProfileChange(e) {
        this.onProfileChange(e.target.value);
    }

    async _saveContext(val) {
        this._context = val;
        await cheatingDaddy.storage.updatePreference('customPrompt', val);
    }

    async _saveProvider(val) {
        this._provider = val;
        await cheatingDaddy.storage.updatePreference('providerMode', val);
    }

    // field: project | mode | location | ... -> pref key vertexProject, vertexMode, vertexLocation, ...
    async _saveVertex(field, value) {
        this._vertex = { ...this._vertex, [field]: value };
        this._authStatus = null;
        const key = 'vertex' + field[0].toUpperCase() + field.slice(1);
        await cheatingDaddy.storage.updatePreference(key, value);
    }

    async _saveAccessToken(value) {
        this._accessToken = value;
        this._authStatus = null;
        const creds = await cheatingDaddy.storage.getCredentials().catch(() => ({}));
        await cheatingDaddy.storage.setCredentials({ ...creds, vertexAccessToken: value });
    }

    _selectPreset(field, value) {
        this._custom = { ...this._custom, [field]: value === 'custom' };
        if (value === 'custom') return;
        this._saveVertex(field, value);
        // Helium is tuned for MINIMAL thinking, Hydrogen/Neon for LOW; still editable afterwards.
        if (field === 'cascadeModel') this._saveVertex('thinkingLevel', /helium/i.test(value) ? 'MINIMAL' : 'LOW');
    }

    async _detectDefaults() {
        const ipc = this._ipc();
        if (!ipc) return;
        this._busy = 'detect';
        try {
            const res = (await ipc.invoke('vertex:detect-defaults')) || {};
            const project = res.project || res.projectId;
            // Locations are not taken from gcloud: Helium needs 'global'/'us' and Live STT its own region.
            if (project) await this._saveVertex('project', project);
            this._authStatus = project
                ? { ok: true, message: `Detected project ${project} from gcloud.` }
                : { ok: false, message: 'No active gcloud project found. Run: gcloud config set project <PROJECT_ID>' };
        } catch (err) {
            this._authStatus = { ok: false, message: 'Auto-detect failed: ' + (err && err.message ? err.message : 'unknown error') };
        } finally {
            this._busy = '';
        }
    }

    async _checkAuth() {
        const ipc = this._ipc();
        if (!ipc) return;
        this._busy = 'auth';
        try {
            const res = (await ipc.invoke('vertex:check-auth', { ...this._vertex })) || {};
            const ok = Boolean(res.ok ?? res.authenticated ?? res.success);
            // Backend returns a human-readable status only; never render raw tokens here.
            this._authStatus = { ok, message: res.message || res.status || res.error || (ok ? 'Authenticated' : 'Not authenticated') };
        } catch (err) {
            this._authStatus = { ok: false, message: 'Auth check failed: ' + (err && err.message ? err.message : 'unknown error') };
        } finally {
            this._busy = '';
        }
    }

    _renderPresetSelect(field, list, placeholder) {
        const value = this._vertex[field];
        const custom = !!this._custom[field];
        return html`
            <div>
                <select class="control" .value=${custom ? 'custom' : value} @change=${e => this._selectPreset(field, e.target.value)}>
                    ${list.map(o => html`<option value=${o.value} ?selected=${!custom && o.value === value}>${o.label}</option>`)}
                    <option value="custom" ?selected=${custom}>Custom…</option>
                </select>
                ${
                    custom
                        ? html`<input
                              class="control custom-input"
                              type="text"
                              placeholder=${placeholder}
                              .value=${value}
                              @change=${e => this._saveVertex(field, e.target.value.trim())}
                          />`
                        : ''
                }
            </div>
        `;
    }

    _renderVertex() {
        const v = this._vertex;
        const status = this._authStatus;
        return html`
            <section class="surface">
                <div class="surface-title">Vertex AI (Recommended)</div>
                <div class="surface-subtitle">Gemini on Google Cloud. Credentials stay on this Mac and are never shown here.</div>
                <div class="form-grid">
                    <div class="form-group">
                        <label class="form-label">GCP Project ID</label>
                        <div class="inline">
                            <input
                                class="control"
                                type="text"
                                placeholder="my-gcp-project"
                                .value=${v.project}
                                @change=${e => this._saveVertex('project', e.target.value.trim())}
                            />
                            <button class="btn" ?disabled=${!!this._busy} @click=${this._detectDefaults}>
                                ${this._busy === 'detect' ? 'Detecting…' : 'Auto-detect from gcloud'}
                            </button>
                        </div>
                    </div>

                    <div class="form-group">
                        <label class="form-label">Mode</label>
                        <select class="control" .value=${v.mode} @change=${e => this._saveVertex('mode', e.target.value)}>
                            ${VERTEX_MODES.map(o => html`<option value=${o.value} ?selected=${o.value === v.mode}>${o.label}</option>`)}
                        </select>
                    </div>

                    ${
                        v.mode === 'live'
                            ? html`
                                  <div class="form-group">
                                      <label class="form-label">Live model</label>
                                      ${this._renderPresetSelect('model', VERTEX_MODELS, 'Vertex model ID')}
                                  </div>
                              `
                            : html`
                                  <div class="form-group">
                                      <label class="form-label">Transcription model</label>
                                      ${this._renderPresetSelect('sttModel', VERTEX_STT_MODELS, 'Vertex model ID')}
                                  </div>
                                  <div class="form-group">
                                      <label class="form-label">Answer model</label>
                                      ${this._renderPresetSelect('cascadeModel', VERTEX_CASCADE_MODELS, 'Vertex model ID')}
                                  </div>
                                  <div class="form-group">
                                      <label class="form-label">Thinking level</label>
                                      <select
                                          class="control"
                                          .value=${v.thinkingLevel}
                                          @change=${e => this._saveVertex('thinkingLevel', e.target.value)}
                                      >
                                          ${THINKING_LEVELS.map(l => html`<option value=${l} ?selected=${l === v.thinkingLevel}>${l}</option>`)}
                                      </select>
                                  </div>
                                  <div class="form-group">
                                      <label class="form-label">Answer model location</label>
                                      ${this._renderPresetSelect('location', VERTEX_LOCATIONS, 'e.g. us')}
                                  </div>
                              `
                    }

                    <div class="form-group">
                        <label class="form-label">${v.mode === 'live' ? 'Live location' : 'Transcription location'}</label>
                        ${this._renderPresetSelect('sttLocation', VERTEX_STT_LOCATIONS, 'e.g. us-central1')}
                    </div>

                    <div class="form-group">
                        <label class="form-label">Auth Mode</label>
                        <select class="control" .value=${v.authMode} @change=${e => this._saveVertex('authMode', e.target.value)}>
                            ${AUTH_MODES.map(o => html`<option value=${o.value} ?selected=${o.value === v.authMode}>${o.label}</option>`)}
                        </select>
                    </div>

                    ${
                        v.authMode === 'adc'
                            ? html`<div class="form-help">Run <code>gcloud auth application-default login</code> once in Terminal.</div>`
                            : ''
                    }
                    ${
                        v.authMode === 'service_account'
                            ? html`
                                  <div class="form-group">
                                      <label class="form-label">Service account JSON</label>
                                      <input
                                          class="control"
                                          type="text"
                                          placeholder="/path/to/key.json"
                                          .value=${v.serviceAccountPath}
                                          @change=${e => this._saveVertex('serviceAccountPath', e.target.value.trim())}
                                      />
                                  </div>
                              `
                            : ''
                    }
                    ${
                        v.authMode === 'access_token'
                            ? html`
                                  <div class="form-group">
                                      <label class="form-label">Access token</label>
                                      <input
                                          class="control"
                                          type="password"
                                          autocomplete="off"
                                          placeholder="ya29…"
                                          .value=${this._accessToken}
                                          @change=${e => this._saveAccessToken(e.target.value.trim())}
                                      />
                                  </div>
                                  <div class="form-help">
                                      Short-lived token (about 1 hour), e.g. from <code>gcloud auth print-access-token</code>.
                                  </div>
                              `
                            : ''
                    }

                    <div class="form-group">
                        <div class="auth-status" role="status" aria-live="polite">
                            <span class="dot ${status ? (status.ok ? 'ok' : 'warn') : ''}"></span>
                            <span>${status ? status.message : 'Connection not checked yet'}</span>
                        </div>
                        <button class="btn" ?disabled=${!!this._busy} @click=${this._checkAuth}>
                            ${this._busy === 'auth' ? 'Checking…' : 'Check Connection / Auth'}
                        </button>
                    </div>
                </div>
            </section>
        `;
    }

    render() {
        const profiles = [
            { value: 'discussant', label: 'Meeting Q&A (Discussant)' },
            { value: 'interview', label: 'Job Interview' },
            { value: 'sales', label: 'Sales Call' },
            { value: 'meeting', label: 'Business Meeting' },
            { value: 'presentation', label: 'Presentation' },
            { value: 'negotiation', label: 'Negotiation' },
            { value: 'exam', label: 'Exam Assistant' },
        ];

        return html`
            <div class="unified-page">
                <div class="unified-wrap">
                    <div>
                        <div class="page-title">AI Settings</div>
                    </div>

                    <section class="surface">
                        <div class="form-group">
                            <label class="form-label">Provider</label>
                            <select class="control" .value=${this._provider} @change=${e => this._saveProvider(e.target.value)}>
                                ${PROVIDERS.map(o => html`<option value=${o.value} ?selected=${o.value === this._provider}>${o.label}</option>`)}
                            </select>
                        </div>
                    </section>

                    ${this._provider === 'vertex' ? this._renderVertex() : ''}

                    <section class="surface context">
                        <div class="form-grid">
                            <div class="form-group">
                                <label class="form-label">Profile</label>
                                <select class="control" .value=${this.selectedProfile} @change=${this._handleProfileChange}>
                                    ${profiles.map(
                                        profile =>
                                            html`<option value=${profile.value} ?selected=${profile.value === this.selectedProfile}>
                                                ${profile.label}
                                            </option>`
                                    )}
                                </select>
                            </div>
                            <div class="form-group vertical">
                                <label class="form-label">Custom Instructions</label>
                                <textarea
                                    class="control"
                                    placeholder="Meeting agenda, your role, facts the answers should rely on..."
                                    .value=${this._context}
                                    @input=${e => this._saveContext(e.target.value)}
                                ></textarea>
                                <div class="form-help">Sent as context at session start. Keep it short.</div>
                            </div>
                        </div>
                    </section>
                </div>
            </div>
        `;
    }
}

customElements.define('ai-customize-view', AICustomizeView);
