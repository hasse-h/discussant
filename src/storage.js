const fs = require('fs');
const path = require('path');
const os = require('os');

const CONFIG_VERSION = 1;

// Default values
const DEFAULT_CONFIG = {
    configVersion: CONFIG_VERSION,
    layout: 'normal',
    geminiLiveModel: 'gemini-3.1-flash-live-preview',
    groqModel: 'qwen/qwen3.6-27b',
    groqImageModel: 'qwen/qwen3.6-27b',
    disableGroqThinking: true,
};

const DEFAULT_CREDENTIALS = {
    apiKey: '',
    groqApiKey: '',
    vertexAccessToken: '', // optional short-lived OAuth2 override for vertexAuthMode 'access_token'
};

const DEFAULT_PREFERENCES = {
    customPrompt: '',
    providerMode: 'vertex',
    selectedProfile: 'discussant',
    selectedLanguage: 'en-US',
    selectedScreenshotInterval: '5',
    selectedImageQuality: 'medium',
    advancedMode: false,
    answerChatQuestions: true,
    preventDisplaySleep: true, // keep the display awake during a live session
    audioMode: 'speaker_only',
    fontSize: 20,
    googleSearchEnabled: false,
    localLlmModel: 'unsloth/Qwen3.5-4B-GGUF:Q4_K_M',
    whisperModel: 'tiny.en',
    vertexProject: '', // empty = auto-detect from gcloud config
    vertexMode: 'cascade', // 'cascade' (STT -> frontier LLM) | 'live' (native live audio)
    vertexLocation: 'global', // answer LLM region; gemini-helium is served from 'global' or 'us'
    vertexSttLocation: 'us', // Live API region; us-central1 rejects transcribe-live models (1008 not found)
    vertexSttModel: 'gemini-transcribe-live-1',
    vertexCascadeModel: 'gemini-helium',
    vertexThinkingLevel: 'MINIMAL',
    vertexHedgeMs: 2000, // race a faster model when no answer is visible after this long; 0 = never
    vertexSpeculateMs: 400, // start answering after this much silence behind a complete question; 0 = wait for the end of the turn
    vertexModel: 'gemini-3.8-live', // native live mode model
    vertexAuthMode: 'adc',
    vertexServiceAccountPath: '',
};

const DEFAULT_KEYBINDS = null; // null means use system defaults

const DEFAULT_LIMITS = {
    data: [], // Array of { date: 'YYYY-MM-DD', flash: { count }, flashLite: { count }, groq: { 'qwen3-32b': { chars, limit }, 'gpt-oss-120b': { chars, limit }, 'gpt-oss-20b': { chars, limit } }, gemini: { 'gemma-4-26b-a4b-it': { chars } } }
};

// Get the config directory path based on OS (DISCUSSANT_CONFIG_DIR overrides it, used by tests)
function getConfigDir() {
    if (process.env.DISCUSSANT_CONFIG_DIR) return process.env.DISCUSSANT_CONFIG_DIR;
    const platform = os.platform();
    let configDir;

    if (platform === 'win32') {
        configDir = path.join(os.homedir(), 'AppData', 'Roaming', 'discussant-config');
    } else if (platform === 'darwin') {
        configDir = path.join(os.homedir(), 'Library', 'Application Support', 'discussant-config');
    } else {
        configDir = path.join(os.homedir(), '.config', 'discussant-config');
    }

    return configDir;
}

// File paths
function getConfigPath() {
    return path.join(getConfigDir(), 'config.json');
}

function getCredentialsPath() {
    return path.join(getConfigDir(), 'credentials.json');
}

function getPreferencesPath() {
    return path.join(getConfigDir(), 'preferences.json');
}

function getKeybindsPath() {
    return path.join(getConfigDir(), 'keybinds.json');
}

function getLimitsPath() {
    return path.join(getConfigDir(), 'limits.json');
}

function getHistoryDir() {
    return path.join(getConfigDir(), 'history');
}

function getHistoryMarkdownDir() {
    return path.join(getConfigDir(), 'history-md');
}

// Helper to read JSON file safely. A corrupt file is moved aside to <file>.corrupt.<ts>.bak so only it resets.
function readJsonFile(filePath, defaultValue) {
    let data;
    try {
        data = fs.readFileSync(filePath, 'utf8');
    } catch (error) {
        if (error.code !== 'ENOENT') console.warn(`Error reading ${filePath}:`, error.message);
        return defaultValue;
    }
    try {
        return JSON.parse(data);
    } catch (error) {
        const backupPath = `${filePath}.corrupt.${Date.now()}.bak`;
        console.warn(`Corrupt JSON in ${filePath} (${error.message}); moved to ${backupPath}`);
        try {
            fs.renameSync(filePath, backupPath);
        } catch (renameError) {
            console.error(`Could not back up ${filePath}:`, renameError.message);
        }
        return defaultValue;
    }
}

// Helper to write JSON file atomically (temp file in the same dir + rename)
function writeJsonFile(filePath, data, mode = 0o644) {
    const tmpPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
    try {
        fs.mkdirSync(path.dirname(filePath), { recursive: true });
        fs.writeFileSync(tmpPath, JSON.stringify(data, null, 2), { encoding: 'utf8', mode });
        fs.renameSync(tmpPath, filePath);
        return true;
    } catch (error) {
        console.error(`Error writing ${filePath}:`, error.message);
        fs.rmSync(tmpPath, { force: true });
        return false;
    }
}

// Helper to write plain text / Markdown files atomically
function writeTextFileAtomic(filePath, content, mode = 0o644) {
    const tmpPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
    try {
        fs.mkdirSync(path.dirname(filePath), { recursive: true });
        fs.writeFileSync(tmpPath, content, { encoding: 'utf8', mode });
        fs.renameSync(tmpPath, filePath);
        return true;
    } catch (error) {
        console.error(`Error writing ${filePath}:`, error.message);
        fs.rmSync(tmpPath, { force: true });
        return false;
    }
}

function writeCredentialsFile(data) {
    return writeJsonFile(getCredentialsPath(), data, 0o600);
}

// Wipe and reinitialize the config directory. Only for an explicit user "clear all data".
function resetConfigDir() {
    const configDir = getConfigDir();

    console.log('Resetting config directory...');

    // Remove existing directory if it exists
    if (fs.existsSync(configDir)) {
        fs.rmSync(configDir, { recursive: true, force: true });
    }

    // Create fresh directory structure
    fs.mkdirSync(configDir, { recursive: true });
    fs.mkdirSync(getHistoryDir(), { recursive: true });
    fs.mkdirSync(getHistoryMarkdownDir(), { recursive: true });

    // Initialize with defaults
    writeJsonFile(getConfigPath(), DEFAULT_CONFIG);
    writeCredentialsFile(DEFAULT_CREDENTIALS);
    writeJsonFile(getPreferencesPath(), DEFAULT_PREFERENCES);

    console.log('Config directory initialized with defaults');
}

// Initialize storage - call this on app startup
function initializeStorage() {
    fs.mkdirSync(getHistoryDir(), { recursive: true });
    fs.mkdirSync(getHistoryMarkdownDir(), { recursive: true });

    // Migrate instead of resetting: keep saved values, fill in new defaults, stamp the current version
    const config = readJsonFile(getConfigPath(), null);
    if (!config || config.configVersion !== CONFIG_VERSION) {
        writeJsonFile(getConfigPath(), { ...DEFAULT_CONFIG, ...config, configVersion: CONFIG_VERSION });
    }

    const credentials = readJsonFile(getCredentialsPath(), null);
    if (!credentials) {
        writeCredentialsFile(DEFAULT_CREDENTIALS);
    } else {
        fs.chmodSync(getCredentialsPath(), 0o600); // tighten files written by older versions
    }

    if (!readJsonFile(getPreferencesPath(), null)) {
        writeJsonFile(getPreferencesPath(), DEFAULT_PREFERENCES);
    }
}

// ============ CONFIG ============

function getConfig() {
    const saved = readJsonFile(getConfigPath(), {});
    return { ...DEFAULT_CONFIG, ...saved };
}

function setConfig(config) {
    const current = getConfig();
    const updated = { ...current, ...config, configVersion: CONFIG_VERSION };
    return writeJsonFile(getConfigPath(), updated);
}

function updateConfig(key, value) {
    const config = getConfig();
    config[key] = value;
    return writeJsonFile(getConfigPath(), config);
}

// ============ CREDENTIALS ============

function getCredentials() {
    return readJsonFile(getCredentialsPath(), DEFAULT_CREDENTIALS);
}

function setCredentials(credentials) {
    const current = getCredentials();
    const updated = { ...current, ...credentials };
    return writeCredentialsFile(updated);
}

function getApiKey() {
    return getCredentials().apiKey || '';
}

function setApiKey(apiKey) {
    return setCredentials({ apiKey });
}

function getGroqApiKey() {
    return getCredentials().groqApiKey || '';
}

function setGroqApiKey(groqApiKey) {
    return setCredentials({ groqApiKey });
}

// ============ PREFERENCES ============

function getPreferences() {
    const saved = readJsonFile(getPreferencesPath(), {});
    const preferences = { ...DEFAULT_PREFERENCES, ...saved };
    const legacyWhisperModels = {
        'Xenova/whisper-tiny': 'tiny.en',
        'Xenova/whisper-base': 'base.en',
        'Xenova/whisper-small': 'small.en',
    };

    preferences.whisperModel = legacyWhisperModels[preferences.whisperModel] || preferences.whisperModel;
    return preferences;
}

function setPreferences(preferences) {
    const current = getPreferences();
    const updated = { ...current, ...preferences };
    return writeJsonFile(getPreferencesPath(), updated);
}

function updatePreference(key, value) {
    const preferences = getPreferences();
    preferences[key] = value;
    return writeJsonFile(getPreferencesPath(), preferences);
}

// ============ KEYBINDS ============

function getKeybinds() {
    return readJsonFile(getKeybindsPath(), DEFAULT_KEYBINDS);
}

function setKeybinds(keybinds) {
    return writeJsonFile(getKeybindsPath(), keybinds);
}

// ============ LIMITS (Rate Limiting) ============

function getLimits() {
    return readJsonFile(getLimitsPath(), DEFAULT_LIMITS);
}

function setLimits(limits) {
    return writeJsonFile(getLimitsPath(), limits);
}

function getTodayDateString() {
    const now = new Date();
    return now.toISOString().split('T')[0]; // YYYY-MM-DD
}

function getTodayLimits() {
    const limits = getLimits();
    const today = getTodayDateString();

    // Find today's entry
    const todayEntry = limits.data.find(entry => entry.date === today);

    if (todayEntry) {
        // ensure new fields exist
        if (!todayEntry.groq) {
            todayEntry.groq = {
                'qwen3-32b': { chars: 0, limit: 1500000 },
                'gpt-oss-120b': { chars: 0, limit: 600000 },
                'gpt-oss-20b': { chars: 0, limit: 600000 },
                'kimi-k2-instruct': { chars: 0, limit: 600000 },
            };
        }
        if (!todayEntry.gemini) {
            todayEntry.gemini = {
                'gemma-4-26b-a4b-it': { chars: 0 },
            };
        }
        setLimits(limits);
        return todayEntry;
    }

    // No entry for today - clean old entries and create new one
    limits.data = limits.data.filter(entry => entry.date === today);
    const newEntry = {
        date: today,
        flash: { count: 0 },
        flashLite: { count: 0 },
        groq: {
            'qwen3-32b': { chars: 0, limit: 1500000 },
            'gpt-oss-120b': { chars: 0, limit: 600000 },
            'gpt-oss-20b': { chars: 0, limit: 600000 },
            'kimi-k2-instruct': { chars: 0, limit: 600000 },
        },
        gemini: {
            'gemma-4-26b-a4b-it': { chars: 0 },
        },
    };
    limits.data.push(newEntry);
    setLimits(limits);

    return newEntry;
}

function incrementLimitCount(model) {
    const limits = getLimits();
    const today = getTodayDateString();

    // Find or create today's entry
    let todayEntry = limits.data.find(entry => entry.date === today);

    if (!todayEntry) {
        // Clean old entries and create new one
        limits.data = [];
        todayEntry = {
            date: today,
            flash: { count: 0 },
            flashLite: { count: 0 },
        };
        limits.data.push(todayEntry);
    } else {
        // Clean old entries, keep only today
        limits.data = limits.data.filter(entry => entry.date === today);
    }

    // Increment the appropriate model count
    if (model === 'gemini-2.5-flash') {
        todayEntry.flash.count++;
    } else if (model === 'gemini-2.5-flash-lite') {
        todayEntry.flashLite.count++;
    }

    setLimits(limits);
    return todayEntry;
}

function incrementCharUsage(provider, model, charCount) {
    getTodayLimits();

    const limits = getLimits();
    const today = getTodayDateString();
    const todayEntry = limits.data.find(entry => entry.date === today);

    if (todayEntry[provider] && todayEntry[provider][model]) {
        todayEntry[provider][model].chars += charCount;
        setLimits(limits);
    }

    return todayEntry;
}

function getAvailableModel() {
    const todayLimits = getTodayLimits();

    // RPD limits: flash = 20, flash-lite = 20
    // After both exhausted, fall back to flash (for paid API users)
    if (todayLimits.flash.count < 20) {
        return 'gemini-2.5-flash';
    } else if (todayLimits.flashLite.count < 20) {
        return 'gemini-2.5-flash-lite';
    }

    return 'gemini-2.5-flash'; // Default to flash for paid API users
}

function getModelForToday() {
    const todayEntry = getTodayLimits();
    const groq = todayEntry.groq;

    if (groq['gpt-oss-120b'].chars < groq['gpt-oss-120b'].limit) {
        return 'openai/gpt-oss-120b';
    }
    if (groq['gpt-oss-20b'].chars < groq['gpt-oss-20b'].limit) {
        return 'openai/gpt-oss-20b';
    }
    if (groq['kimi-k2-instruct'].chars < groq['kimi-k2-instruct'].limit) {
        return 'moonshotai/kimi-k2-instruct';
    }

    // All limits exhausted
    return null;
}

// ============ HISTORY ============

function pad2(n) {
    return String(n).padStart(2, '0');
}

function formatLocalTimestampForFilename(ts) {
    const d = new Date(Number.isFinite(ts) ? ts : Date.now());
    return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}_${pad2(d.getHours())}-${pad2(d.getMinutes())}`;
}

function formatLocalDateTime(ts) {
    const d = new Date(Number.isFinite(ts) ? ts : Date.now());
    return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

function formatLocalTimeWithSeconds(ts) {
    const d = new Date(Number.isFinite(ts) ? ts : Date.now());
    return `${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`;
}

function formatDurationMs(ms) {
    const totalSec = Math.max(0, Math.round((Number(ms) || 0) / 1000));
    const hours = Math.floor(totalSec / 3600);
    const mins = Math.floor((totalSec % 3600) / 60);
    const secs = totalSec % 60;
    if (hours > 0) return `${hours}h ${mins}m`;
    if (mins > 0) return `${mins}m ${secs}s`;
    return `${secs}s`;
}

function cleanTitleText(raw, maxLen = 60) {
    const collapsed = String(raw || '')
        .replace(/\s+/g, ' ')
        .trim();
    if (!collapsed) return '';
    if (collapsed.length <= maxLen) return collapsed;
    return `${collapsed.slice(0, maxLen - 1).trimEnd()}…`;
}

function cleanPrepFileTitle(fileName) {
    const base = path.basename(String(fileName || ''));
    const noExt = base.replace(/\.[^.]+$/, '');
    return cleanTitleText(noExt.replace(/[_-]+/g, ' '), 60);
}

function deriveSessionTitle(data, existingSession, createdAt, prepFiles, conversationHistory) {
    if (typeof data?.title === 'string' && data.title.trim()) {
        return { title: cleanTitleText(data.title, 80), titleSource: 'explicit' };
    }
    if (existingSession?.titleSource === 'explicit' && typeof existingSession.title === 'string' && existingSession.title.trim()) {
        return { title: existingSession.title, titleSource: 'explicit' };
    }
    if (Array.isArray(prepFiles) && prepFiles.length > 0) {
        const fromPrep = cleanPrepFileTitle(prepFiles[0]);
        if (fromPrep) return { title: fromPrep, titleSource: 'auto' };
    }
    if (Array.isArray(conversationHistory)) {
        const firstQuestion = conversationHistory.find(t => typeof t?.transcription === 'string' && t.transcription.trim());
        if (firstQuestion) {
            const fromQ = cleanTitleText(firstQuestion.transcription, 60);
            if (fromQ) return { title: fromQ, titleSource: 'auto' };
        }
    }
    if (typeof existingSession?.title === 'string' && existingSession.title.trim()) {
        return { title: existingSession.title, titleSource: existingSession.titleSource || 'auto' };
    }
    return { title: formatLocalDateTime(createdAt), titleSource: 'auto' };
}

function getSessionPath(sessionId) {
    // sessionId comes over IPC; anything but digits could traverse out of the history dir
    if (!/^\d+$/.test(String(sessionId))) throw new Error('Invalid sessionId');
    return path.join(getHistoryDir(), `${sessionId}.json`);
}

function getSessionMarkdownPath(sessionId, createdAt) {
    if (!/^\d+$/.test(String(sessionId))) throw new Error('Invalid sessionId');
    const ts = Number.isFinite(createdAt) ? createdAt : parseInt(sessionId, 10);
    return path.join(getHistoryMarkdownDir(), `${formatLocalTimestampForFilename(ts)}_${sessionId}.md`);
}

function formatSessionMarkdown(sessionData) {
    const title = sessionData.title || formatLocalDateTime(sessionData.createdAt);
    const lines = [
        `# ${title}`,
        '',
        `- **Date:** ${formatLocalDateTime(sessionData.createdAt)}`,
        `- **Profile:** ${sessionData.profile || 'discussant'}`,
        `- **Duration:** ${formatDurationMs(sessionData.durationMs ?? Math.max(0, (sessionData.lastUpdated || sessionData.createdAt) - sessionData.createdAt))}`,
    ];
    if (sessionData.model) {
        lines.push(`- **Model:** ${sessionData.model}`);
    }
    if (Array.isArray(sessionData.prepFiles) && sessionData.prepFiles.length > 0) {
        lines.push(`- **Prep Files:** ${sessionData.prepFiles.join(', ')}`);
    }
    lines.push('', '---', '');

    const history = Array.isArray(sessionData.conversationHistory) ? sessionData.conversationHistory : [];
    if (history.length > 0) {
        lines.push('## Conversation', '');
        for (const turn of history) {
            const timeLabel = formatLocalTimeWithSeconds(turn.timestamp || sessionData.createdAt);
            const speaker =
                turn.source === 'chat'
                    ? turn.sender
                        ? `Chat · ${turn.sender}`
                        : 'Chat'
                    : turn.speaker || (turn.source === 'audio' ? 'Audio' : 'Question');
            const sourceTag = turn.source ? ` [${turn.source}]` : '';
            if (turn.transcription) {
                lines.push(`### ${speaker}${sourceTag} (${timeLabel})`, '', turn.transcription.trim(), '');
            } else if (turn.ai_response) {
                lines.push(`### Turn${sourceTag} (${timeLabel})`, '');
            }
            if (turn.ai_response) {
                lines.push(turn.interrupted ? '**Answer (interrupted):**' : '**Answer:**', '', turn.ai_response.trim(), '');
                if (Number.isFinite(turn.ttfwMs)) {
                    lines.push(`_First words after ${(turn.ttfwMs / 1000).toFixed(1)}s${turn.latency?.model ? ` (${turn.latency.model})` : ''}_`, '');
                }
            }
        }
    } else {
        lines.push('_No conversation turns recorded._', '');
    }

    const screen = Array.isArray(sessionData.screenAnalysisHistory) ? sessionData.screenAnalysisHistory : [];
    if (screen.length > 0) {
        lines.push('---', '', '## Screen Analysis', '');
        for (const entry of screen) {
            const timeLabel = formatLocalTimeWithSeconds(entry.timestamp || sessionData.createdAt);
            lines.push(`### Screen (${timeLabel})`, '');
            if (entry.prompt) lines.push(`**Prompt:** ${entry.prompt.trim()}`, '');
            if (entry.response) lines.push(entry.response.trim(), '');
        }
    }

    return lines.join('\n').trimEnd() + '\n';
}

function buildSearchText(data, title) {
    const parts = [title || '', data.profile || ''];
    if (Array.isArray(data.prepFiles)) parts.push(...data.prepFiles);
    if (Array.isArray(data.conversationHistory)) {
        for (const turn of data.conversationHistory) {
            if (turn?.transcription) parts.push(turn.transcription);
            if (turn?.ai_response) parts.push(turn.ai_response);
        }
    }
    if (Array.isArray(data.screenAnalysisHistory)) {
        for (const entry of data.screenAnalysisHistory) {
            if (entry?.prompt) parts.push(entry.prompt);
            if (entry?.response) parts.push(entry.response);
        }
    }
    return parts.filter(Boolean).join(' ').replace(/\s+/g, ' ').trim().toLowerCase();
}

function saveSession(sessionId, data = {}) {
    const sessionPath = getSessionPath(sessionId);

    // Load existing session to preserve metadata
    const existingSession = readJsonFile(sessionPath, null);
    const createdAt = existingSession?.createdAt || parseInt(sessionId, 10);
    const lastUpdated = Date.now();
    const durationMs = Math.max(0, lastUpdated - createdAt);
    const prepFiles = Array.isArray(data.prepFiles)
        ? data.prepFiles.filter(f => typeof f === 'string' && f.trim())
        : existingSession?.prepFiles || [];
    const model = data.model || existingSession?.model || null;
    const conversationHistory = data.conversationHistory || existingSession?.conversationHistory || [];
    const screenAnalysisHistory = data.screenAnalysisHistory || existingSession?.screenAnalysisHistory || [];
    const { title, titleSource } = deriveSessionTitle(data, existingSession, createdAt, prepFiles, conversationHistory);

    const sessionData = {
        sessionId: String(sessionId),
        createdAt,
        lastUpdated,
        durationMs,
        title,
        titleSource,
        prepFiles,
        model,
        // Profile context - set once when session starts
        profile: data.profile || existingSession?.profile || null,
        customPrompt: data.customPrompt || existingSession?.customPrompt || null,
        // Conversation data
        conversationHistory,
        screenAnalysisHistory,
    };

    const jsonOk = writeJsonFile(sessionPath, sessionData);
    if (jsonOk) {
        const mdPath = getSessionMarkdownPath(sessionId, createdAt);
        writeTextFileAtomic(mdPath, formatSessionMarkdown(sessionData));
    }
    return jsonOk;
}

// Rewrites the answers of a saved session (a repaired diagram), keeping its dates and duration as they are.
function updateSessionAnswers(sessionId, transform) {
    const session = getSession(sessionId);
    if (!session) return false;
    const updated = {
        ...session,
        conversationHistory: (session.conversationHistory || []).map(t => (t.ai_response ? { ...t, ai_response: transform(t.ai_response) } : t)),
        screenAnalysisHistory: (session.screenAnalysisHistory || []).map(e => (e.response ? { ...e, response: transform(e.response) } : e)),
    };
    if (!writeJsonFile(getSessionPath(sessionId), updated)) return false;
    writeTextFileAtomic(getSessionMarkdownPath(sessionId, updated.createdAt), formatSessionMarkdown(updated));
    return true;
}

function getSession(sessionId) {
    return readJsonFile(getSessionPath(sessionId), null);
}

function getAllSessions() {
    const historyDir = getHistoryDir();

    try {
        if (!fs.existsSync(historyDir)) {
            return [];
        }

        const files = fs
            .readdirSync(historyDir)
            .filter(f => f.endsWith('.json'))
            .sort((a, b) => {
                // Sort by timestamp descending (newest first)
                const tsA = parseInt(a.replace('.json', ''), 10);
                const tsB = parseInt(b.replace('.json', ''), 10);
                return tsB - tsA;
            });

        return files
            .map(file => {
                const sessionId = file.replace('.json', '');
                const data = readJsonFile(path.join(historyDir, file), null);
                if (data) {
                    const createdAt = data.createdAt || parseInt(sessionId, 10);
                    const lastUpdated = data.lastUpdated || createdAt;
                    const durationMs = typeof data.durationMs === 'number' ? data.durationMs : Math.max(0, lastUpdated - createdAt);
                    const prepFiles = Array.isArray(data.prepFiles) ? data.prepFiles : [];
                    const { title } = deriveSessionTitle({}, data, createdAt, prepFiles, data.conversationHistory);
                    return {
                        sessionId,
                        createdAt,
                        lastUpdated,
                        durationMs,
                        title,
                        prepFiles,
                        model: data.model || null,
                        messageCount: data.conversationHistory?.length || 0,
                        screenAnalysisCount: data.screenAnalysisHistory?.length || 0,
                        profile: data.profile || null,
                        customPrompt: data.customPrompt || null,
                        searchText: buildSearchText(data, title),
                    };
                }
                return null;
            })
            .filter(Boolean);
    } catch (error) {
        console.error('Error reading sessions:', error.message);
        return [];
    }
}

function deleteSessionMarkdownFiles(sessionId) {
    const mdDir = getHistoryMarkdownDir();
    try {
        if (!fs.existsSync(mdDir)) return;
        const suffix = `_${sessionId}.md`;
        const exact = `${sessionId}.md`;
        for (const file of fs.readdirSync(mdDir)) {
            if (file.endsWith(suffix) || file === exact) {
                fs.unlinkSync(path.join(mdDir, file));
            }
        }
    } catch (error) {
        console.error('Error deleting session markdown:', error.message);
    }
}

function deleteSession(sessionId) {
    const sessionPath = getSessionPath(sessionId);
    let deleted = false;
    try {
        if (fs.existsSync(sessionPath)) {
            fs.unlinkSync(sessionPath);
            deleted = true;
        }
    } catch (error) {
        console.error('Error deleting session:', error.message);
    }
    deleteSessionMarkdownFiles(sessionId);
    return deleted;
}

function deleteAllSessions() {
    const historyDir = getHistoryDir();
    const mdDir = getHistoryMarkdownDir();
    try {
        if (fs.existsSync(historyDir)) {
            const files = fs.readdirSync(historyDir).filter(f => f.endsWith('.json'));
            files.forEach(file => {
                fs.unlinkSync(path.join(historyDir, file));
            });
        }
        if (fs.existsSync(mdDir)) {
            const mdFiles = fs.readdirSync(mdDir).filter(f => f.endsWith('.md'));
            mdFiles.forEach(file => {
                fs.unlinkSync(path.join(mdDir, file));
            });
        }
        return true;
    } catch (error) {
        console.error('Error deleting all sessions:', error.message);
        return false;
    }
}

// ============ CLEAR ALL DATA ============

function clearAllData() {
    resetConfigDir();
    return true;
}

module.exports = {
    // Initialization
    initializeStorage,
    getConfigDir,

    // Config
    getConfig,
    setConfig,
    updateConfig,

    // Credentials
    getCredentials,
    setCredentials,
    getApiKey,
    setApiKey,
    getGroqApiKey,
    setGroqApiKey,

    // Preferences
    getPreferences,
    setPreferences,
    updatePreference,

    // Keybinds
    getKeybinds,
    setKeybinds,

    // Limits (Rate Limiting)
    getLimits,
    setLimits,
    getTodayLimits,
    incrementLimitCount,
    getAvailableModel,
    incrementCharUsage,
    getModelForToday,

    // History
    getHistoryMarkdownDir,
    getSessionMarkdownPath,
    formatSessionMarkdown,
    saveSession,
    updateSessionAnswers,
    getSession,
    getAllSessions,
    deleteSession,
    deleteAllSessions,

    // Clear all
    clearAllData,
};
