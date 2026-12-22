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

// Fill blanks from gcloud defaults; returns a normalized config.
function resolveVertexConfig(config = {}) {
    const defaults = detectGcloudDefaults();
    return {
        project: (config.vertexProject || config.project || defaults.project || '').trim(),
        mode: (config.vertexMode || config.mode) === 'live' ? 'live' : 'cascade',
        location: (config.vertexLocation || config.location || 'global').trim(), // answer LLM (gemini-helium: global or us)
        sttLocation: (config.vertexSttLocation || config.sttLocation || 'us-central1').trim(), // all Live API sessions
        model: (config.vertexModel || config.model || 'gemini-3.8-live').trim(), // native live mode
        sttModel: (config.vertexSttModel || config.sttModel || 'gemini-transcribe-live-1').trim(),
        cascadeModel: (config.vertexCascadeModel || config.cascadeModel || 'gemini-helium').trim(),
        thinkingLevel: config.vertexThinkingLevel || config.thinkingLevel || 'MINIMAL',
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
    if (!VERTEX_LOCATIONS.includes(cfg.location)) base.warning = `Location "${cfg.location}" is not one of ${VERTEX_LOCATIONS.join(', ')}`;
    if (cfg.mode === 'cascade' && /helium/i.test(cfg.cascadeModel) && !['global', 'us'].includes(cfg.location)) {
        base.warning = `${cfg.cascadeModel} is served from 'global' or 'us', not "${cfg.location}"`;
    }
    try {
        const opts = buildGoogleAuthOptions(cfg);
        if (cfg.authMode === 'adc' && !detectGcloudDefaults().adcAvailable) {
            return { ...base, ok: false, message: 'No Application Default Credentials. Run: gcloud auth application-default login' };
        }
        const { GoogleAuth } = require('google-auth-library');
        const auth = new GoogleAuth(opts);
        const token = await auth.getAccessToken();
        if (!token) return { ...base, ok: false, message: 'Credentials did not yield an access token' };
        return { ...base, ok: true, message: 'Vertex AI credentials OK' };
    } catch (e) {
        return { ...base, ok: false, message: e.message };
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
    createVertexGenAIClient,
    parseIni,
};
