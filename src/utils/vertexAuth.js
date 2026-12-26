// Vertex AI auth/config helpers. Never logs or returns tokens or key material.
const fs = require('fs');
const os = require('os');
const path = require('path');

const VERTEX_LOCATIONS = ['global', 'us', 'us-central1', 'eu', 'asia-south1'];
const AUTH_MODES = ['adc', 'service_account', 'access_token'];
const SCOPES = ['https://www.googleapis.com/auth/cloud-platform'];

function gcloudConfigDir() {
    if (process.env.CLOUDSDK_CONFIG) return process.env.CLOUDSDK_CONFIG;
    if (process.platform === 'win32') return path.join(process.env.APPDATA || os.homedir(), 'gcloud');
    return path.join(os.homedir(), '.config', 'gcloud');
}

function readText(file) {
    try {
        return fs.readFileSync(file, 'utf8');
    } catch {
        return null;
    }
}

// Minimal INI parser for gcloud configuration files: { section: { key: value } }
function parseIni(text) {
    const out = {};
    let section = '';
    for (const raw of (text || '').split(/\r?\n/)) {
        const line = raw.trim();
        if (!line || line.startsWith('#') || line.startsWith(';')) continue;
        const sec = line.match(/^\[(.+)\]$/);
        if (sec) {
            section = sec[1].trim();
            out[section] = out[section] || {};
            continue;
        }
        const eq = line.indexOf('=');
        if (eq > 0) (out[section] = out[section] || {})[line.slice(0, eq).trim()] = line.slice(eq + 1).trim();
    }
    return out;
}

function findAdcFile() {
    const envPath = process.env.GOOGLE_APPLICATION_CREDENTIALS;
    if (envPath) return { path: envPath, source: 'GOOGLE_APPLICATION_CREDENTIALS', exists: fs.existsSync(envPath) };
    const p = path.join(gcloudConfigDir(), 'application_default_credentials.json');
    return { path: p, source: 'gcloud', exists: fs.existsSync(p) };
}

function detectGcloudDefaults() {
    const dir = gcloudConfigDir();
    const configName = (readText(path.join(dir, 'active_config')) || 'default').trim() || 'default';
    const ini = parseIni(readText(path.join(dir, 'configurations', `config_${configName}`)));

    const adc = findAdcFile();
    let adcType = null;
    let quotaProject = null;
    if (adc.exists) {
        try {
            const json = JSON.parse(fs.readFileSync(adc.path, 'utf8'));
            adcType = json.type || null;
            quotaProject = json.quota_project_id || json.project_id || null;
        } catch {
            adcType = 'unreadable';
        }
    }

    const project = process.env.GOOGLE_CLOUD_PROJECT || process.env.CLOUDSDK_CORE_PROJECT || ini.core?.project || quotaProject || '';
    const region = process.env.GOOGLE_CLOUD_LOCATION || process.env.CLOUDSDK_COMPUTE_REGION || ini.compute?.region || '';

    return {
        configName,
        project,
        region,
        account: ini.core?.account || '',
        adcAvailable: adc.exists,
        adcSource: adc.exists ? adc.source : null,
        adcPath: adc.exists ? adc.path : null,
        adcType,
    };
}

// A stored number of milliseconds; anything else means the default. 0 turns the feature off.
const msOr = (value, fallback) => (Number.isFinite(value) && value >= 0 ? value : fallback);

// Fill blanks from gcloud defaults; returns a normalized config.
function resolveVertexConfig(config = {}) {
    const defaults = detectGcloudDefaults();
    return {
        project: (config.vertexProject || config.project || defaults.project || '').trim(),
        mode: (config.vertexMode || config.mode) === 'live' ? 'live' : 'cascade',
        location: (config.vertexLocation || config.location || 'global').trim(), // answer LLM (gemini-helium: global or us)
        sttLocation: (config.vertexSttLocation || config.sttLocation || 'us').trim(), // all Live API sessions
        model: (config.vertexModel || config.model || 'gemini-3.8-live').trim(), // native live mode
        sttModel: (config.vertexSttModel || config.sttModel || 'gemini-transcribe-live-1').trim(),
        cascadeModel: (config.vertexCascadeModel || config.cascadeModel || 'gemini-helium').trim(),
        thinkingLevel: config.vertexThinkingLevel || config.thinkingLevel || 'MINIMAL',
        hedgeMs: msOr(config.vertexHedgeMs, 2000), // no visible answer after this long: race a faster model
        heavyHedgeMs: msOr(config.vertexHeavyHedgeMs, 1200), // the same for maths, multi-part and long questions
        speculateMs: msOr(config.vertexSpeculateMs, 400), // silence after a complete question before its answer is started
        mathsTargetMs: msOr(config.vertexMathsTargetMs, 4500), // after the question: until then a backup's maths answer waits for the chosen model
        authMode: config.vertexAuthMode || config.authMode || 'adc',
        serviceAccountPath: (config.vertexServiceAccountPath || config.serviceAccountPath || '').trim(),
        accessToken: (config.vertexAccessToken || config.accessToken || '').trim(),
    };
}

function buildGoogleAuthOptions(cfg) {
    if (!AUTH_MODES.includes(cfg.authMode)) throw new Error(`Unknown Vertex auth mode: ${cfg.authMode}`);
    if (cfg.authMode === 'service_account') {
        if (!cfg.serviceAccountPath) throw new Error('Service account mode requires a JSON key file path');
        let json;
        try {
            json = JSON.parse(fs.readFileSync(cfg.serviceAccountPath, 'utf8'));
        } catch (e) {
            throw new Error(`Cannot read service account file: ${e.code || 'invalid JSON'}`);
        }
        if (json.type !== 'service_account') throw new Error('File is not a service account key (type !== "service_account")');
        return { keyFilename: cfg.serviceAccountPath, scopes: SCOPES };
    }
    if (cfg.authMode === 'access_token') {
        if (!cfg.accessToken) throw new Error('Access token mode requires a token');
        const { OAuth2Client } = require('google-auth-library');
        const authClient = new OAuth2Client();
        authClient.setCredentials({ access_token: cfg.accessToken });
        return { authClient, scopes: SCOPES };
    }
    return { scopes: SCOPES };
}

const ADC_LOGIN = "run 'gcloud auth application-default login'";

function errorStatus(e) {
    const s = Number(e?.status ?? e?.code ?? e?.response?.status);
    if (Number.isFinite(s) && s >= 100) return s;
    const m = /\b(401|403|404|429|50[0-4])\b/.exec(e?.message || '');
    return m ? Number(m[1]) : null;
}

// Map auth / quota / routing failures to an actionable Vertex AI message. Never includes tokens.
function classifyVertexError(e, { project, location } = {}) {
    const msg = String(e?.message || e || '');
    const status = errorStatus(e);
    if (/invalid_grant|invalid_rapt|reauth|token has been expired or revoked|refresh token/i.test(msg)) {
        return { kind: 'auth_expired', status, message: `Vertex AI authentication expired — ${ADC_LOGIN}` };
    }
    if (/could not load the default credentials|no application default credentials/i.test(msg)) {
        return { kind: 'no_credentials', status, message: `No Google Cloud credentials found — ${ADC_LOGIN}` };
    }
    if (status === 401 || /UNAUTHENTICATED|invalid authentication credentials/i.test(msg)) {
        return {
            kind: 'unauthenticated',
            status: 401,
            message: `Vertex AI rejected the credentials (401) — ${ADC_LOGIN}, or refresh the access token`,
        };
    }
    if (status === 403 || /PERMISSION_DENIED/i.test(msg)) {
        return {
            kind: 'permission_denied',
            status: 403,
            message: `Vertex AI permission denied (403) — enable the Vertex AI API in project "${project || '?'}" and grant your account roles/aiplatform.user`,
        };
    }
    if (status === 404 || /NOT_FOUND|not found|is not supported/i.test(msg)) {
        return {
            kind: 'not_found',
            status: 404,
            message: `Vertex AI model or region not found (404) — check the model name and location "${location || '?'}" in AI Settings`,
        };
    }
    if (status === 429 || /RESOURCE_EXHAUSTED|quota/i.test(msg)) {
        return { kind: 'quota', status: 429, message: 'Vertex AI quota exceeded (429) — wait a minute or request a higher quota' };
    }
    if ((status && status >= 500) || /UNAVAILABLE|INTERNAL|DEADLINE_EXCEEDED/i.test(msg)) {
        return { kind: 'server', status, message: `Vertex AI service error${status ? ` (${status})` : ''} — retrying usually helps` };
    }
    return { kind: 'other', status, message: `Vertex AI error: ${msg}` };
}

async function checkVertexAuthStatus(config = {}) {
    const cfg = resolveVertexConfig(config);
    const base = {
        authMode: cfg.authMode,
        project: cfg.project,
        mode: cfg.mode,
        location: cfg.location,
        sttLocation: cfg.sttLocation,
        model: cfg.mode === 'cascade' ? `${cfg.sttModel} -> ${cfg.cascadeModel}` : cfg.model,
    };
    if (!cfg.project) return { ...base, ok: false, message: 'No GCP project set and none found in gcloud config' };
    const warnings = [];
    if (!VERTEX_LOCATIONS.includes(cfg.location)) warnings.push(`Location "${cfg.location}" is not one of ${VERTEX_LOCATIONS.join(', ')}`);
    if (cfg.mode === 'cascade' && /helium/i.test(cfg.cascadeModel) && !['global', 'us'].includes(cfg.location)) {
        warnings.push(`${cfg.cascadeModel} is served from 'global' or 'us', not "${cfg.location}"`);
    }
    if (cfg.authMode === 'access_token') warnings.push('Access tokens expire after about 1 hour and cannot be refreshed; use ADC for long meetings');
    if (warnings.length) base.warning = warnings.join('; ');
    try {
        // ADC also covers GOOGLE_APPLICATION_CREDENTIALS and the GCE metadata server, so a missing local file is not an error.
        const { GoogleAuth } = require('google-auth-library');
        const auth = new GoogleAuth(buildGoogleAuthOptions(cfg));
        const token = await auth.getAccessToken();
        if (!token) return { ...base, ok: false, message: 'Credentials did not yield an access token' };
        return { ...base, ok: true, message: 'Vertex AI credentials OK' };
    } catch (e) {
        const c = classifyVertexError(e, cfg);
        return { ...base, ok: false, kind: c.kind, message: c.message };
    }
}

function createVertexGenAIClient(config = {}) {
    const { GoogleGenAI } = require('@google/genai');
    const cfg = resolveVertexConfig(config);
    if (!cfg.project) throw new Error('Vertex AI project is not configured');
    return new GoogleGenAI({
        vertexai: true,
        project: cfg.project,
        location: cfg.location,
        googleAuthOptions: buildGoogleAuthOptions(cfg),
    });
}

module.exports = {
    VERTEX_LOCATIONS,
    AUTH_MODES,
    detectGcloudDefaults,
    resolveVertexConfig,
    checkVertexAuthStatus,
    classifyVertexError,
    createVertexGenAIClient,
    parseIni,
};
