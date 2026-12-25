// renderer.js
// Classic script; the preload exposes the only IPC surface (contextIsolation + sandbox).
const ipc = window.electronAPI;

let mediaStream = null; // Windows/Linux system audio (getDisplayMedia loopback)
let screenStream = null; // screen video, requested only when the user asks for a screenshot analysis
let captures = []; // { ctx, processor, stream } per PCM stream sent to the main process
const SAMPLE_RATE = 16000; // Vertex Live STT input rate; AudioContext resamples with proper filtering
const AUDIO_CHUNK_DURATION = 0.1; // seconds
const BUFFER_SIZE = 4096;

let hiddenVideo = null;
let offscreenCanvas = null;
let offscreenContext = null;
let currentImageQuality = 'medium'; // Store current image quality for manual screenshots

const isLinux = ipc.platform === 'linux';
const isMacOS = ipc.platform === 'darwin';

// ============ STORAGE API ============
// Wrapper for IPC-based storage access
const storage = {
    // Config
    async getConfig() {
        const result = await ipc.invoke('storage:get-config');
        return result.success ? result.data : {};
    },
    async setConfig(config) {
        return ipc.invoke('storage:set-config', config);
    },
    async updateConfig(key, value) {
        return ipc.invoke('storage:update-config', key, value);
    },

    // Credentials
    async getCredentials() {
        const result = await ipc.invoke('storage:get-credentials');
        return result.success ? result.data : {};
    },
    async setCredentials(credentials) {
        return ipc.invoke('storage:set-credentials', credentials);
    },

    // Preferences
    async getPreferences() {
        const result = await ipc.invoke('storage:get-preferences');
        return result.success ? result.data : {};
    },
    async setPreferences(preferences) {
        return ipc.invoke('storage:set-preferences', preferences);
    },
    async updatePreference(key, value) {
        return ipc.invoke('storage:update-preference', key, value);
    },

    // Keybinds
    async getKeybinds() {
        const result = await ipc.invoke('storage:get-keybinds');
        return result.success ? result.data : null;
    },
    async setKeybinds(keybinds) {
        return ipc.invoke('storage:set-keybinds', keybinds);
    },

    // Sessions (History)
    async getAllSessions() {
        const result = await ipc.invoke('storage:get-all-sessions');
        return result.success ? result.data : [];
    },
    async getSession(sessionId) {
        const result = await ipc.invoke('storage:get-session', sessionId);
        return result.success ? result.data : null;
    },
    async saveSession(sessionId, data) {
        const result = await ipc.invoke('storage:save-session', sessionId, data);
        if (result?.success === false) throw new Error(result.error); // callers log it; "saved" must mean saved
        return result;
    },
    async deleteSession(sessionId) {
        return ipc.invoke('storage:delete-session', sessionId);
    },
    async deleteAllSessions() {
        return ipc.invoke('storage:delete-all-sessions');
    },
    async exportSessionMarkdown(sessionId) {
        return ipc.invoke('storage:export-session-markdown', sessionId);
    },

    // Clear all
    async clearAll() {
        return ipc.invoke('storage:clear-all');
    },

    // Limits
    async getTodayLimits() {
        const result = await ipc.invoke('storage:get-today-limits');
        return result.success ? result.data : { flash: { count: 0 }, flashLite: { count: 0 } };
    },
};

// Cache for preferences to avoid async calls in hot paths
let preferencesCache = null;

async function loadPreferencesCache() {
    preferencesCache = await storage.getPreferences();
    return preferencesCache;
}

// Initialize preferences cache
loadPreferencesCache();

function convertFloat32ToInt16(float32Array) {
    const int16Array = new Int16Array(float32Array.length);
    for (let i = 0; i < float32Array.length; i++) {
        // Improved scaling to prevent clipping
        const s = Math.max(-1, Math.min(1, float32Array[i]));
        int16Array[i] = s < 0 ? s * 0x8000 : s * 0x7fff;
    }
    return int16Array;
}

function arrayBufferToBase64(buffer) {
    let binary = '';
    const bytes = new Uint8Array(buffer);
    const len = bytes.byteLength;
    for (let i = 0; i < len; i++) {
        binary += String.fromCharCode(bytes[i]);
    }
    return btoa(binary);
}

async function initializeVertex(profile = 'discussant', language = 'en-US') {
    const result = await ipc.invoke('initialize-vertex', profile, language);
    cheatingDaddy.setStatus(result.success ? 'Live' : result.error);
    return result.success;
}

// Listen for status updates
ipc.on('update-status', (event, status) => {
    console.log('Status update:', status);
    cheatingDaddy.setStatus(status);
});

const AUDIO_MODES = ['speaker_only', 'mic_only', 'both'];
const MIC_UNAVAILABLE_WARNING = 'Microphone unavailable; only the other party is being transcribed';

// stopCapture() bumps this; a startCapture() still waiting on a picker or permission prompt then releases what it
// gets instead of leaving the mic or loopback stream running with nobody to stop it.
let captureGeneration = 0;
const stopTracks = stream => stream && stream.getTracks().forEach(track => track.stop());

// Audio only: honours audioMode and never asks for screen recording. On any failure everything started so far
// (including SystemAudioDump) is stopped again. Resolves { success, error?, warning?, cancelled? }.
async function startCapture(screenshotIntervalSeconds = 5, imageQuality = 'medium') {
    currentImageQuality = imageQuality;
    const generation = ++captureGeneration;
    const cancelled = () => generation !== captureGeneration;
    const cancelledResult = { success: false, cancelled: true, error: 'Audio capture was cancelled' };
    await loadPreferencesCache();
    if (cancelled()) return cancelledResult;
    const audioMode = AUDIO_MODES.includes(preferencesCache.audioMode) ? preferencesCache.audioMode : 'speaker_only';
    let warning = null;

    try {
        if (audioMode !== 'mic_only') {
            if (isMacOS) {
                const audioResult = await ipc.invoke('start-macos-audio');
                if (cancelled()) {
                    if (audioResult.success) ipc.invoke('stop-macos-audio').catch(() => {});
                    return cancelledResult;
                }
                if (!audioResult.success) throw new Error('System audio capture failed: ' + audioResult.error);
            } else {
                // Windows loopback / Linux: Chromium only offers system audio through getDisplayMedia.
                const stream = await navigator.mediaDevices.getDisplayMedia({
                    video: { frameRate: 1, width: { ideal: 1920 }, height: { ideal: 1080 } },
                    audio: { channelCount: 1, echoCancellation: false, noiseSuppression: false, autoGainControl: false },
                });
                if (cancelled()) {
                    stopTracks(stream);
                    return cancelledResult;
                }
                mediaStream = stream;
                if (!mediaStream.getAudioTracks().length) throw new Error('No system audio was shared');
                captures.push(streamPcmToMain(mediaStream, 'send-audio-content'));
            }
        }

        if (audioMode !== 'speaker_only') {
            try {
                const micStream = await navigator.mediaDevices.getUserMedia({
                    audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true },
                    video: false,
                });
                if (cancelled()) {
                    stopTracks(micStream);
                    return cancelledResult;
                }
                captures.push(streamPcmToMain(micStream, 'send-mic-audio-content'));
            } catch (micError) {
                if (audioMode === 'mic_only') throw new Error('Microphone access failed: ' + micError.message);
                console.warn('Microphone unavailable; continuing with system audio only:', micError);
                warning = MIC_UNAVAILABLE_WARNING;
            }
        }
        return warning ? { success: true, warning } : { success: true };
    } catch (err) {
        if (cancelled()) return cancelledResult;
        console.error('Error starting capture:', err);
        stopCapture();
        cheatingDaddy.setStatus('Audio capture error: ' + err.message);
        return { success: false, error: err.message };
    }
}

// 16 kHz mono PCM16 in 100 ms chunks to the main process, which routes it by audioMode.
function streamPcmToMain(stream, channel) {
    const ctx = new AudioContext({ sampleRate: SAMPLE_RATE });
    const source = ctx.createMediaStreamSource(stream);
    const processor = ctx.createScriptProcessor(BUFFER_SIZE, 1, 1);
    const samplesPerChunk = SAMPLE_RATE * AUDIO_CHUNK_DURATION;
    let pending = [];

    processor.onaudioprocess = e => {
        pending.push(...e.inputBuffer.getChannelData(0));
        while (pending.length >= samplesPerChunk) {
            const chunk = pending.splice(0, samplesPerChunk);
            ipc.invoke(channel, {
                data: arrayBufferToBase64(convertFloat32ToInt16(chunk).buffer),
                mimeType: `audio/pcm;rate=${SAMPLE_RATE}`,
            }).catch(() => {});
        }
    };

    source.connect(processor);
    processor.connect(ctx.destination);
    return { ctx, processor, stream };
}

// Screen capture is requested only here, when the user explicitly asks for a screenshot analysis.
async function ensureScreenStream() {
    const live = s => s && s.getVideoTracks().some(t => t.readyState === 'live');
    if (live(screenStream)) return screenStream;
    screenStream = live(mediaStream)
        ? mediaStream
        : await navigator.mediaDevices.getDisplayMedia({
              video: { frameRate: 1, width: { ideal: 1920 }, height: { ideal: 1080 } },
              audio: false,
          });
    if (hiddenVideo) hiddenVideo.srcObject = null;
    hiddenVideo = null;
    return screenStream;
}

const MANUAL_SCREENSHOT_PROMPT = `This is a screenshot of what I am looking at during the meeting.
Explain briefly what it shows that matters for the discussion, then suggest what I could say about it: key points, risks or open questions, and any numbers or facts worth mentioning.
If it shows a question addressed to me, answer it directly. Keep it short and easy to say aloud.`;

async function captureManualScreenshot(imageQuality = null) {
    console.log('Manual screenshot triggered');
    const quality = imageQuality || currentImageQuality;

    let stream;
    try {
        stream = await ensureScreenStream();
    } catch (err) {
        console.error('Screen capture was not allowed:', err);
        cheatingDaddy.setStatus('Screen capture not allowed');
        return;
    }

    // Lazy init of video element
    if (!hiddenVideo) {
        hiddenVideo = document.createElement('video');
        hiddenVideo.srcObject = stream;
        hiddenVideo.muted = true;
        hiddenVideo.playsInline = true;
        await hiddenVideo.play();

        await new Promise(resolve => {
            if (hiddenVideo.readyState >= 2) return resolve();
            hiddenVideo.onloadedmetadata = () => resolve();
        });

        // Lazy init of canvas based on video dimensions
        offscreenCanvas = document.createElement('canvas');
        offscreenCanvas.width = hiddenVideo.videoWidth;
        offscreenCanvas.height = hiddenVideo.videoHeight;
        offscreenContext = offscreenCanvas.getContext('2d');
    }

    // Check if video is ready
    if (hiddenVideo.readyState < 2) {
        console.warn('Video not ready yet, skipping screenshot');
        return;
    }

    // Downscale to max 1280px wide for faster transfer — vision models don't need 4K
    const MAX_WIDTH = 1280;
    const srcW = hiddenVideo.videoWidth;
    const srcH = hiddenVideo.videoHeight;
    let destW = srcW;
    let destH = srcH;
    if (srcW > MAX_WIDTH) {
        destW = MAX_WIDTH;
        destH = Math.round(srcH * (MAX_WIDTH / srcW));
    }
    offscreenCanvas.width = destW;
    offscreenCanvas.height = destH;
    offscreenContext.drawImage(hiddenVideo, 0, 0, destW, destH);

    let qualityValue;
    switch (quality) {
        case 'high':
            qualityValue = 0.85;
            break;
        case 'medium':
            qualityValue = 0.6;
            break;
        case 'low':
            qualityValue = 0.4;
            break;
        default:
            qualityValue = 0.6;
    }

    const blob = await new Promise(resolve => offscreenCanvas.toBlob(resolve, 'image/jpeg', qualityValue));
    if (!blob) {
        console.error('Failed to create blob from canvas');
        return;
    }
    const base64data = await new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onloadend = () => resolve(String(reader.result || '').split(',')[1]);
        reader.onerror = () => reject(reader.error);
        reader.readAsDataURL(blob);
    });
    if (!base64data || base64data.length < 100) {
        console.error('Invalid base64 data generated');
        return;
    }

    console.log(`Sending image: ${destW}x${destH}, ~${Math.round(base64data.length / 1024)}KB`);

    // Send image with prompt to HTTP API (response streams via IPC events)
    try {
        const result = await ipc.invoke('send-image-content', {
            data: base64data,
            prompt: MANUAL_SCREENSHOT_PROMPT,
        });
        if (result.success) {
            console.log(`Image response completed from ${result.model}`);
            // Response already displayed via streaming events (new-response/update-response)
        } else {
            console.error('Failed to get image response:', result.error);
            cheatingDaddy.addNewResponse(`Error: ${result.error}`);
        }
    } catch (err) {
        console.error('Failed to get image response:', err);
        cheatingDaddy.addNewResponse(`Error: ${err.message}`);
    }
}

// Expose functions to global scope for external access
window.captureManualScreenshot = captureManualScreenshot;

function stopCapture() {
    captureGeneration++;
    for (const { ctx, processor, stream } of captures) {
        processor.onaudioprocess = null;
        processor.disconnect();
        ctx.close().catch(() => {});
        stream.getTracks().forEach(track => track.stop());
    }
    captures = [];

    for (const stream of [mediaStream, screenStream]) {
        if (stream) stream.getTracks().forEach(track => track.stop());
    }
    mediaStream = null;
    screenStream = null;

    // Always stop SystemAudioDump on macOS, even if start failed halfway.
    if (isMacOS) {
        ipc.invoke('stop-macos-audio').catch(err => {
            console.error('Error stopping macOS audio:', err);
        });
    }

    if (hiddenVideo) {
        hiddenVideo.pause();
        hiddenVideo.srcObject = null;
        hiddenVideo = null;
    }
    offscreenCanvas = null;
    offscreenContext = null;
}

// Send text message to Gemini
async function sendTextMessage(text) {
    if (!text || text.trim().length === 0) {
        console.warn('Cannot send empty text message');
        return { success: false, error: 'Empty message' };
    }

    try {
        const result = await ipc.invoke('send-text-message', text);
        if (result.success) {
            console.log('Text message sent successfully');
        } else {
            console.error('Failed to send text message:', result.error);
        }
        return result;
    } catch (error) {
        console.error('Error sending text message:', error);
        return { success: false, error: error.message };
    }
}

// Listen for conversation data from main process and save to storage
ipc.on('save-conversation-turn', async (event, data) => {
    try {
        await storage.saveSession(data.sessionId, { conversationHistory: data.fullHistory });
        console.log('Conversation session saved:', data.sessionId);
    } catch (error) {
        console.error('Error saving conversation session:', error);
    }
});

// Listen for session context (profile info) when session starts
ipc.on('save-session-context', async (event, data) => {
    try {
        await storage.saveSession(data.sessionId, {
            profile: data.profile,
            customPrompt: data.customPrompt,
            prepFiles: data.prepFiles,
            model: data.model,
        });
        console.log('Session context saved:', data.sessionId, 'profile:', data.profile);
    } catch (error) {
        console.error('Error saving session context:', error);
    }
});

// Listen for screen analysis responses (from ctrl+enter)
ipc.on('save-screen-analysis', async (event, data) => {
    try {
        await storage.saveSession(data.sessionId, {
            screenAnalysisHistory: data.fullHistory,
            profile: data.profile,
            customPrompt: data.customPrompt,
        });
        console.log('Screen analysis saved:', data.sessionId);
    } catch (error) {
        console.error('Error saving screen analysis:', error);
    }
});

// Window-focused shortcuts are matched in the main process (before-input-event) and forwarded here.
ipc.on('handle-shortcut', (event, shortcutKey) => handleShortcut(shortcutKey));

// Handle shortcuts based on current view
function handleShortcut(shortcutKey) {
    const currentView = cheatingDaddy.getCurrentView();

    if (shortcutKey === 'ctrl+enter' || shortcutKey === 'cmd+enter') {
        if (currentView === 'main') {
            cheatingDaddy.element().handleStart();
        } else if (currentView === 'assistant') {
            // Settings, History, Help... have no session to analyze a screenshot for.
            captureManualScreenshot().catch(err => console.error('Screenshot failed:', err));
        }
    }
}

// Create reference to the main app element
const cheatingDaddyApp = document.querySelector('cheating-daddy-app');

// ============ THEME SYSTEM ============
const theme = {
    themes: {
        dark: {
            background: '#121212',
            text: '#e0e0e0',
            textSecondary: '#a0a0a0',
            textMuted: '#6b6b6b',
            border: '#2a2a2a',
            accent: '#ffffff',
            btnPrimaryBg: '#ffffff',
            btnPrimaryText: '#000000',
            btnPrimaryHover: '#e0e0e0',
            tooltipBg: '#1a1a1a',
            tooltipText: '#ffffff',
            keyBg: 'rgba(255,255,255,0.1)',
        },
        light: {
            background: '#ffffff',
            text: '#1a1a1a',
            textSecondary: '#555555',
            textMuted: '#888888',
            border: '#e0e0e0',
            accent: '#000000',
            btnPrimaryBg: '#1a1a1a',
            btnPrimaryText: '#ffffff',
            btnPrimaryHover: '#333333',
            tooltipBg: '#1a1a1a',
            tooltipText: '#ffffff',
            keyBg: 'rgba(0,0,0,0.1)',
        },
        midnight: {
            background: '#0d1117',
            text: '#c9d1d9',
            textSecondary: '#8b949e',
            textMuted: '#6e7681',
            border: '#30363d',
            accent: '#58a6ff',
            btnPrimaryBg: '#58a6ff',
            btnPrimaryText: '#0d1117',
            btnPrimaryHover: '#79b8ff',
            tooltipBg: '#161b22',
            tooltipText: '#c9d1d9',
            keyBg: 'rgba(88,166,255,0.15)',
        },
        sepia: {
            background: '#f4ecd8',
            text: '#5c4b37',
            textSecondary: '#7a6a56',
            textMuted: '#998875',
            border: '#d4c8b0',
            accent: '#8b4513',
            btnPrimaryBg: '#5c4b37',
            btnPrimaryText: '#f4ecd8',
            btnPrimaryHover: '#7a6a56',
            tooltipBg: '#5c4b37',
            tooltipText: '#f4ecd8',
            keyBg: 'rgba(92,75,55,0.15)',
        },
        catppuccin: {
            background: '#1e1e2e',
            text: '#cdd6f4',
            textSecondary: '#a6adc8',
            textMuted: '#585b70',
            border: '#313244',
            accent: '#cba6f7',
            btnPrimaryBg: '#cba6f7',
            btnPrimaryText: '#1e1e2e',
            btnPrimaryHover: '#b4befe',
            tooltipBg: '#313244',
            tooltipText: '#cdd6f4',
            keyBg: 'rgba(203,166,247,0.12)',
        },
        gruvbox: {
            background: '#1d2021',
            text: '#ebdbb2',
            textSecondary: '#a89984',
            textMuted: '#665c54',
            border: '#3c3836',
            accent: '#fe8019',
            btnPrimaryBg: '#fe8019',
            btnPrimaryText: '#1d2021',
            btnPrimaryHover: '#fabd2f',
            tooltipBg: '#3c3836',
            tooltipText: '#ebdbb2',
            keyBg: 'rgba(254,128,25,0.12)',
        },
        rosepine: {
            background: '#191724',
            text: '#e0def4',
            textSecondary: '#908caa',
            textMuted: '#6e6a86',
            border: '#26233a',
            accent: '#ebbcba',
            btnPrimaryBg: '#ebbcba',
            btnPrimaryText: '#191724',
            btnPrimaryHover: '#f6c177',
            tooltipBg: '#26233a',
            tooltipText: '#e0def4',
            keyBg: 'rgba(235,188,186,0.12)',
        },
        solarized: {
            background: '#002b36',
            text: '#93a1a1',
            textSecondary: '#839496',
            textMuted: '#586e75',
            border: '#073642',
            accent: '#2aa198',
            btnPrimaryBg: '#2aa198',
            btnPrimaryText: '#002b36',
            btnPrimaryHover: '#268bd2',
            tooltipBg: '#073642',
            tooltipText: '#93a1a1',
            keyBg: 'rgba(42,161,152,0.12)',
        },
        tokyonight: {
            background: '#1a1b26',
            text: '#c0caf5',
            textSecondary: '#9aa5ce',
            textMuted: '#565f89',
            border: '#292e42',
            accent: '#7aa2f7',
            btnPrimaryBg: '#7aa2f7',
            btnPrimaryText: '#1a1b26',
            btnPrimaryHover: '#bb9af7',
            tooltipBg: '#292e42',
            tooltipText: '#c0caf5',
            keyBg: 'rgba(122,162,247,0.12)',
        },
    },

    current: 'dark',

    get(name) {
        return this.themes[name] || this.themes.dark;
    },

    getAll() {
        const names = {
            dark: 'Dark',
            light: 'Light',
            midnight: 'Midnight Blue',
            sepia: 'Sepia',
            catppuccin: 'Catppuccin Mocha',
            gruvbox: 'Gruvbox Dark',
            rosepine: 'Ros\u00e9 Pine',
            solarized: 'Solarized Dark',
            tokyonight: 'Tokyo Night',
        };
        return Object.keys(this.themes).map(key => ({
            value: key,
            name: names[key] || key,
            colors: this.themes[key],
        }));
    },

    hexToRgb(hex) {
        const result = /^#?([a-f\d]{2})([a-f\d]{2})([a-f\d]{2})$/i.exec(hex);
        return result
            ? {
                  r: parseInt(result[1], 16),
                  g: parseInt(result[2], 16),
                  b: parseInt(result[3], 16),
              }
            : { r: 30, g: 30, b: 30 };
    },

    lightenColor(rgb, amount) {
        return {
            r: Math.min(255, rgb.r + amount),
            g: Math.min(255, rgb.g + amount),
            b: Math.min(255, rgb.b + amount),
        };
    },

    darkenColor(rgb, amount) {
        return {
            r: Math.max(0, rgb.r - amount),
            g: Math.max(0, rgb.g - amount),
            b: Math.max(0, rgb.b - amount),
        };
    },

    applyBackgrounds(backgroundColor) {
        const root = document.documentElement;
        const baseRgb = this.hexToRgb(backgroundColor);

        // For light themes, darken; for dark themes, lighten
        const isLight = (baseRgb.r + baseRgb.g + baseRgb.b) / 3 > 128;
        const adjust = isLight ? this.darkenColor.bind(this) : this.lightenColor.bind(this);

        // Opaque surfaces; dark theme yields #121212 / #1a1a1a / #222222.
        const secondary = adjust(baseRgb, 8);
        const tertiary = adjust(baseRgb, 16);
        const hover = adjust(baseRgb, 24);

        const bgBase = `rgb(${baseRgb.r}, ${baseRgb.g}, ${baseRgb.b})`;
        const bgSurface = `rgb(${secondary.r}, ${secondary.g}, ${secondary.b})`;
        const bgElevated = `rgb(${tertiary.r}, ${tertiary.g}, ${tertiary.b})`;
        const bgHover = `rgb(${hover.r}, ${hover.g}, ${hover.b})`;

        // New design tokens (used by components)
        root.style.setProperty('--bg-app', bgBase);
        root.style.setProperty('--bg-surface', bgSurface);
        root.style.setProperty('--bg-elevated', bgElevated);
        root.style.setProperty('--bg-hover', bgHover);

        // Legacy aliases
        root.style.setProperty('--header-background', bgBase);
        root.style.setProperty('--main-content-background', bgBase);
        root.style.setProperty('--bg-primary', bgBase);
        root.style.setProperty('--bg-secondary', bgSurface);
        root.style.setProperty('--bg-tertiary', bgElevated);
        root.style.setProperty('--input-background', bgElevated);
        root.style.setProperty('--input-focus-background', bgElevated);
        root.style.setProperty('--hover-background', bgHover);
        root.style.setProperty('--scrollbar-background', bgBase);
    },

    apply(themeName) {
        const colors = this.get(themeName);
        this.current = themeName;
        const root = document.documentElement;

        // New design tokens (used by components)
        root.style.setProperty('--text-primary', colors.text);
        root.style.setProperty('--text-secondary', colors.textSecondary);
        root.style.setProperty('--text-muted', colors.textMuted);
        root.style.setProperty('--border', colors.border);
        root.style.setProperty('--border-strong', colors.accent);
        root.style.setProperty('--accent', colors.btnPrimaryBg);
        root.style.setProperty('--accent-hover', colors.btnPrimaryHover);

        // Legacy aliases
        root.style.setProperty('--text-color', colors.text);
        root.style.setProperty('--border-color', colors.border);
        root.style.setProperty('--border-default', colors.accent);
        root.style.setProperty('--placeholder-color', colors.textMuted);
        root.style.setProperty('--scrollbar-thumb', colors.border);
        root.style.setProperty('--scrollbar-thumb-hover', colors.textMuted);
        root.style.setProperty('--key-background', colors.keyBg);
        // Primary button
        root.style.setProperty('--btn-primary-bg', colors.btnPrimaryBg);
        root.style.setProperty('--btn-primary-text', colors.btnPrimaryText);
        root.style.setProperty('--btn-primary-hover', colors.btnPrimaryHover);
        // Start button (same as primary)
        root.style.setProperty('--start-button-background', colors.btnPrimaryBg);
        root.style.setProperty('--start-button-color', colors.btnPrimaryText);
        root.style.setProperty('--start-button-hover-background', colors.btnPrimaryHover);
        // Tooltip
        root.style.setProperty('--tooltip-bg', colors.tooltipBg);
        root.style.setProperty('--tooltip-text', colors.tooltipText);
        // Error color (stays constant)
        root.style.setProperty('--error-color', '#f14c4c');
        root.style.setProperty('--success-color', '#4caf50');

        // Also apply background colors from theme
        this.applyBackgrounds(colors.background);
    },

    async load() {
        try {
            const prefs = await storage.getPreferences();
            const themeName = prefs.theme || 'dark';
            this.apply(themeName);
            // Answers use this size from the first session on, not only after the Settings page was opened once.
            const fontSize = Number(prefs.fontSize);
            if (Number.isFinite(fontSize) && fontSize > 0) document.documentElement.style.setProperty('--response-font-size', `${fontSize}px`);
            return themeName;
        } catch (err) {
            this.apply('dark');
            return 'dark';
        }
    },

    async save(themeName) {
        await storage.updatePreference('theme', themeName);
        this.apply(themeName);
    },
};

// Consolidated cheatingDaddy object - all functions in one place
const cheatingDaddy = {
    // App version
    getVersion: async () => ipc.invoke('get-app-version'),

    // Element access
    element: () => cheatingDaddyApp,
    e: () => cheatingDaddyApp,

    // App state functions - access properties directly from the app element
    getCurrentView: () => cheatingDaddyApp.currentView,
    getLayoutMode: () => cheatingDaddyApp.layoutMode,

    // Status and response functions
    setStatus: text => cheatingDaddyApp.setStatus(text),
    addNewResponse: response => cheatingDaddyApp.addNewResponse(response),
    updateCurrentResponse: response => cheatingDaddyApp.updateCurrentResponse(response),

    // Core functionality
    initializeVertex,
    startCapture,
    stopCapture,
    sendTextMessage,
    handleShortcut,

    // Storage API
    storage,

    // Theme API
    theme,

    // Refresh preferences cache (call after updating preferences)
    refreshPreferencesCache: loadPreferencesCache,

    // Platform detection
    isLinux: isLinux,
    isMacOS: isMacOS,
};

// Make it globally available
window.cheatingDaddy = cheatingDaddy;

// Load theme after DOM is ready
if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => theme.load());
} else {
    theme.load();
}
