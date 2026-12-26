const { cleanAnswer, createResponseGate, NO_RESPONSE_TOKEN } = require('./silence');
const { GoogleGenAI, Modality } = require('@google/genai');
const { BrowserWindow, ipcMain } = require('electron');
const fs = require('fs');
const path = require('path');
const { spawn, execFileSync } = require('child_process');
const { saveDebugAudio } = require('../audioUtils');
const { getSystemPrompt } = require('./prompts');
const {
    getApiKey,
    getGroqApiKey,
    incrementCharUsage,
    getConfig,
    getPreferences,
    getCredentials,
    getConfigDir,
    updateSessionAnswers,
} = require('../storage');
const { detectGcloudDefaults, checkVertexAuthStatus, classifyVertexError, createVertexGenAIClient, resolveVertexConfig } = require('./vertexAuth');
const { createCascade, isUtteranceEnd, resolveThinkingLevel, hedgeModelFor, chunkText: cascadeChunkText } = require('./vertexCascade');
const { createStatusGate } = require('./answerStatus');
const { createContextCache } = require('./contextCache');
const { createConnectionWarmer } = require('./warmConnection');
const { extractSttGlossary, createNameCorrector } = require('./sttGlossary');
const { MAX_FIX_CHARS, applyDiagramFixes } = require('./diagrams');
const { repairDiagram } = require('./diagramRepair');
const { createChatWatcher } = require('./chatWatcher');
const { TARGET_RATE, convertStereoToMono, resamplePcm16, parsePcmRate, rmsLevel, BYTES_PER_SECOND, AudioSender } = require('./audioPipeline');
const {
    buildSttConfig,
    connectWithVocabulary,
    singleFlight,
    connectWithTimeout,
    reconnectDelay,
    LiveWatchdog,
    PauseReconnect,
    parseTimeLeftMs,
} = require('./liveSession');
const { SpeechGate } = require('./speechGate');
const { HelperSupervisor, AudioMonitor } = require('./audioHealth');
const { PowerState } = require('./powerState');
const { discussionMemory, SUGGESTED_LABEL } = require('./discussionMemory');
const { startTransportLog, logTransportEvent, closeTransportLog } = require('./transportLogger');

// Provider mode: 'vertex' or 'byok'
let currentProviderMode = 'byok';

// Groq conversation history for context
let groqConversationHistory = [];

// Conversation tracking variables
let currentSessionId = null;
let currentTranscription = '';
let conversationHistory = [];
let screenAnalysisHistory = [];
let currentProfile = null;
let currentCustomPrompt = null;
let isInitializingSession = false;
let currentSystemPrompt = null;
let diagramFixes = new Map(); // broken -> repaired Mermaid source of this session, also for answers that are saved later

function formatSpeakerResults(results) {
    let text = '';
    for (const result of results) {
        if (result.transcript && result.speakerId) {
            const speakerLabel = result.speakerId === 1 ? 'Interviewer' : 'Candidate';
            text += `[${speakerLabel}]: ${result.transcript}\n`;
        }
    }
    return text;
}

module.exports.formatSpeakerResults = formatSpeakerResults;

// Audio capture variables
let systemAudioProc = null;
let messageBuffer = '';
let groqRequestStartedForTurn = false;

const GROQ_MAX_COMPLETION_TOKENS = 16384;
const GROQ_EMPTY_RESPONSE_MESSAGE =
    'Groq reached the maximum completion-token limit before returning a final answer. Disable thinking in Home → AI responses and try again.';

// Reconnection variables
let isUserClosing = false;
let sessionParams = null;
let reconnectAttempts = 0;
const MAX_RECONNECT_ATTEMPTS = 3;
const RECONNECT_DELAY = 2000;

function rawSendToRenderer(channel, data) {
    const windows = BrowserWindow.getAllWindows();
    if (windows.length > 0) {
        windows[0].webContents.send(channel, data);
    }
}

// Answers are gated so a [NO_RESPONSE] silence signal (or leaked meta-commentary) never
// flashes in the UI or replaces the previous answer. Passing statuses ("Skipped") return to "Listening..." by themselves.
const statusGate = createStatusGate(rawSendToRenderer);
const sendToRenderer = createResponseGate(statusGate);

// Build context message for session restoration
function buildContextMessage() {
    const lastTurns = conversationHistory.slice(-20);
    const validTurns = lastTurns.filter(turn => turn.transcription?.trim() && turn.ai_response?.trim());

    if (validTurns.length === 0) return null;

    const contextLines = validTurns.map(turn => `[Interviewer]: ${turn.transcription.trim()}\n[${SUGGESTED_LABEL}]: ${turn.ai_response.trim()}`);

    return `Session reconnected. Here's the conversation so far:\n\n${contextLines.join('\n\n')}\n\nContinue from here.`;
}

// Conversation management functions
function initializeNewSession(profile = null, customPrompt = null) {
    currentSessionId = Date.now().toString();
    startTransportLog(currentSessionId);
    currentTranscription = '';
    groqRequestStartedForTurn = false;
    conversationHistory = [];
    screenAnalysisHistory = [];
    diagramFixes = new Map();
    groqConversationHistory = [];
    currentProfile = profile;
    currentCustomPrompt = customPrompt;
    console.log('New conversation session started:', currentSessionId, 'profile:', profile);

    // Save initial session with profile context
    if (profile) {
        let prepFiles = [];
        try {
            const { getState } = require('./prepMaterials');
            const prepState = getState();
            prepFiles = [...(prepState.files || []).map(f => f.name), ...(prepState.autoPrep || []).filter(f => f.enabled).map(f => f.name)];
        } catch {
            // ignore if prep materials are unavailable
        }
        let model = null;
        try {
            const prefs = getPreferences();
            model =
                prefs.providerMode === 'vertex'
                    ? prefs.vertexMode === 'live'
                        ? prefs.vertexModel
                        : prefs.vertexCascadeModel
                    : getConfig().geminiLiveModel;
        } catch {
            // ignore
        }
        sendToRenderer('save-session-context', {
            sessionId: currentSessionId,
            profile: profile,
            customPrompt: customPrompt || '',
            prepFiles,
            model,
        });
    }
}

function saveConversationTurn(transcription, aiResponse, meta = {}) {
    const answer = cleanAnswer(aiResponse);
    if (!answer) return; // silence signals are never saved as history turns
    pushConversationTurn(transcription, answer, meta);
}

// Something the other party said that got no suggested answer: kept so the history shows the whole meeting.
function saveUnansweredTurn(transcription, meta = {}) {
    if (typeof transcription !== 'string' || !transcription.trim()) return;
    pushConversationTurn(transcription, '', meta);
}

function pushConversationTurn(transcription, answer, meta = {}) {
    if (!currentSessionId) {
        initializeNewSession();
    }

    const conversationTurn = {
        timestamp: Date.now(),
        transcription: transcription.trim(),
        ai_response: applyDiagramFixes(answer, diagramFixes),
        source: meta?.source === 'chat' ? 'chat' : meta?.source === 'user' ? 'user' : 'audio',
        ...(meta?.sender ? { sender: meta.sender } : {}),
        ...(meta?.interrupted ? { interrupted: true } : {}),
        ...(meta?.latency ? { ttfwMs: meta.latency.ttfwMs, latency: meta.latency } : {}),
    };

    // "Answer last heard" answers a turn that was already saved without an answer: keep one entry for it.
    const last = conversationHistory.at(-1);
    if (answer && last && !last.ai_response && last.transcription === conversationTurn.transcription) conversationHistory.pop();
    conversationHistory.push(conversationTurn);

    // Send to renderer to save in IndexedDB
    sendToRenderer('save-conversation-turn', {
        sessionId: currentSessionId,
        turn: conversationTurn,
        fullHistory: conversationHistory,
    });
}

function saveScreenAnalysis(prompt, response, model) {
    if (!currentSessionId) {
        initializeNewSession();
    }

    const analysisEntry = {
        timestamp: Date.now(),
        prompt: prompt,
        response: applyDiagramFixes(response.trim(), diagramFixes),
        model: model,
    };

    screenAnalysisHistory.push(analysisEntry);

    // Send to renderer to save
    sendToRenderer('save-screen-analysis', {
        sessionId: currentSessionId,
        analysis: analysisEntry,
        fullHistory: screenAnalysisHistory,
        profile: currentProfile,
        customPrompt: currentCustomPrompt,
    });
}

// The renderer repaired a diagram: keep the version that works in the session it belongs to.
function storeDiagramFix({ sessionId, broken, fixed } = {}) {
    const valid = text => typeof text === 'string' && text.trim() && text.length <= MAX_FIX_CHARS;
    if (!valid(broken) || !valid(fixed)) return { success: false, error: 'Invalid diagram' };
    const id = String(sessionId ?? currentSessionId ?? '');
    if (!/^\d+$/.test(id)) return { success: false, error: 'No session' };
    if (id === currentSessionId) {
        diagramFixes.set(broken, fixed);
        for (const turn of conversationHistory) turn.ai_response = applyDiagramFixes(turn.ai_response, diagramFixes);
        for (const entry of screenAnalysisHistory) entry.response = applyDiagramFixes(entry.response, diagramFixes);
    }
    updateSessionAnswers(id, answer => applyDiagramFixes(answer, new Map([[broken, fixed]]))); // false while the answer is not saved yet
    return { success: true };
}

function getCurrentSessionData() {
    return {
        sessionId: currentSessionId,
        history: conversationHistory,
    };
}

// Google Search grounding is opt-in (Settings -> Google Search) and read from the stored preference.
async function getEnabledTools() {
    return getPreferences().googleSearchEnabled === true ? [{ googleSearch: {} }] : [];
}

// helper to check if groq has been configured
function hasGroqKey() {
    const key = getGroqApiKey();
    return key && key.trim() != '';
}

function sendFinalTranscriptionToGroq() {
    if (!hasGroqKey() || groqRequestStartedForTurn) {
        return;
    }

    const transcription = currentTranscription.trim();
    if (transcription === '') {
        return;
    }

    groqRequestStartedForTurn = true;
    sendToGroq(transcription);
}

function trimConversationHistoryForGemma(history, maxChars = 42000) {
    if (!history || history.length === 0) return [];
    let totalChars = 0;
    const trimmed = [];

    for (let i = history.length - 1; i >= 0; i--) {
        const turn = history[i];
        const turnChars = (turn.content || '').length;

        if (totalChars + turnChars > maxChars) break;
        totalChars += turnChars;
        trimmed.unshift(turn);
    }
    return trimmed;
}

function stripThinkingTags(text) {
    const trimmedStart = text.trimStart();
    if ('<think>'.startsWith(trimmedStart)) {
        return '';
    }

    return text.replace(/<think>[\s\S]*?(?:<\/think>|$)/gi, '').trim();
}

function getGroqReasoningOptions(model, disableThinking) {
    if (model.includes('qwen3')) {
        const options = {
            reasoning_format: 'hidden',
        };

        if (disableThinking) {
            options.reasoning_effort = 'none';
        }

        return options;
    }

    if (model.startsWith('openai/gpt-oss-')) {
        return {
            include_reasoning: false,
        };
    }

    return {};
}

async function sendToGroq(transcription) {
    const groqApiKey = getGroqApiKey();
    if (!groqApiKey) {
        console.log('No Groq API key configured, skipping Groq response');
        return;
    }

    if (!transcription || transcription.trim() === '') {
        console.log('Empty transcription, skipping Groq');
        return;
    }

    const config = getConfig();
    const modelToUse = config.groqModel;

    console.log(`Sending to Groq (${modelToUse}):`, transcription.substring(0, 100) + '...');
    logTransportEvent('groq.text.request', {
        model: modelToUse,
        transcription,
    });

    groqConversationHistory.push({
        role: 'user',
        content: transcription.trim(),
    });

    if (groqConversationHistory.length > 20) {
        groqConversationHistory = groqConversationHistory.slice(-20);
    }

    try {
        const response = await fetch('https://api.groq.com/openai/v1/chat/completions', {
            method: 'POST',
            headers: {
                Authorization: `Bearer ${groqApiKey}`,
                'Content-Type': 'application/json',
            },
            body: JSON.stringify({
                model: modelToUse,
                messages: [{ role: 'system', content: currentSystemPrompt || 'You are a helpful assistant.' }, ...groqConversationHistory],
                stream: true,
                temperature: 0.7,
                max_completion_tokens: GROQ_MAX_COMPLETION_TOKENS,
                ...getGroqReasoningOptions(modelToUse, config.disableGroqThinking),
            }),
        });

        if (!response.ok) {
            const errorText = await response.text();
            console.error('Groq API error:', response.status, errorText);
            logTransportEvent('groq.text.http_error', {
                status: response.status,
                body: errorText,
            });
            sendToRenderer('update-status', `Groq error: ${response.status}`);
            return;
        }

        logTransportEvent('groq.text.http_response', {
            status: response.status,
        });

        const reader = response.body.getReader();
        const decoder = new TextDecoder();
        let fullText = '';
        let isFirst = true;
        let finishReason = null;

        while (true) {
            const { done, value } = await reader.read();
            if (done) break;

            const chunk = decoder.decode(value, { stream: true });
            logTransportEvent('groq.text.stream_chunk', { chunk });
            const lines = chunk.split('\n').filter(line => line.trim() !== '');

            for (const line of lines) {
                if (line.startsWith('data: ')) {
                    const data = line.slice(6);
                    if (data === '[DONE]') continue;

                    try {
                        const json = JSON.parse(data);
                        logTransportEvent('groq.text.stream_event', json);
                        finishReason = json.choices?.[0]?.finish_reason || finishReason;
                        const token = json.choices?.[0]?.delta?.content || '';
                        if (token) {
                            fullText += token;
                            const displayText = stripThinkingTags(fullText);
                            if (displayText) {
                                sendToRenderer(isFirst ? 'new-response' : 'update-response', displayText);
                                isFirst = false;
                            }
                        }
                    } catch (parseError) {
                        logTransportEvent('groq.text.stream_parse_error', {
                            data,
                            error: parseError.message,
                        });
                    }
                }
            }
        }

        sendToRenderer.flush();
        const cleanedResponse = stripThinkingTags(fullText);
        const modelKey = modelToUse.split('/').pop();

        const systemPromptChars = (currentSystemPrompt || 'You are a helpful assistant.').length;
        const historyChars = groqConversationHistory.reduce((sum, msg) => sum + (msg.content || '').length, 0);
        const inputChars = systemPromptChars + historyChars;
        const outputChars = cleanedResponse.length;

        incrementCharUsage('groq', modelKey, inputChars + outputChars);

        if (cleanedResponse) {
            groqConversationHistory.push({
                role: 'assistant',
                content: cleanedResponse,
            });

            saveConversationTurn(transcription, cleanedResponse);
        } else {
            console.warn(`Groq returned no final answer (${modelToUse})`);
            logTransportEvent('groq.text.empty_response', {
                model: modelToUse,
                fullText,
                finishReason,
            });
            sendToRenderer('new-response', GROQ_EMPTY_RESPONSE_MESSAGE);
            sendToRenderer('update-status', 'Groq reached the completion-token limit');
            return;
        }

        logTransportEvent('groq.text.completed', {
            model: modelToUse,
            response: cleanedResponse,
        });
        console.log(`Groq response completed (${modelToUse})`);
        sendToRenderer('update-status', 'Listening...');
    } catch (error) {
        console.error('Error calling Groq API:', error);
        logTransportEvent('groq.text.error', {
            error: error.message,
            stack: error.stack,
        });
        sendToRenderer('update-status', 'Groq error: ' + error.message);
    }
}

async function sendToGemma(transcription) {
    const apiKey = getApiKey();
    if (!apiKey) {
        console.log('No Gemini API key configured');
        return;
    }

    if (!transcription || transcription.trim() === '') {
        console.log('Empty transcription, skipping Gemma');
        return;
    }

    console.log('Sending to Gemma:', transcription.substring(0, 100) + '...');

    groqConversationHistory.push({
        role: 'user',
        content: transcription.trim(),
    });

    const trimmedHistory = trimConversationHistoryForGemma(groqConversationHistory, 42000);

    try {
        const ai = new GoogleGenAI({ apiKey: apiKey });

        const messages = trimmedHistory.map(msg => ({
            role: msg.role === 'assistant' ? 'model' : 'user',
            parts: [{ text: msg.content }],
        }));

        const systemPrompt = currentSystemPrompt || 'You are a helpful assistant.';
        const messagesWithSystem = [
            { role: 'user', parts: [{ text: systemPrompt }] },
            { role: 'model', parts: [{ text: 'Understood. I will follow these instructions.' }] },
            ...messages,
        ];

        const response = await ai.models.generateContentStream({
            model: 'gemma-4-26b-a4b-it',
            contents: messagesWithSystem,
        });

        let fullText = '';
        let isFirst = true;

        for await (const chunk of response) {
            const chunkText = chunk.text;
            if (chunkText) {
                fullText += chunkText;
                sendToRenderer(isFirst ? 'new-response' : 'update-response', fullText);
                isFirst = false;
            }
        }

        sendToRenderer.flush();
        const systemPromptChars = (currentSystemPrompt || 'You are a helpful assistant.').length;
        const historyChars = trimmedHistory.reduce((sum, msg) => sum + (msg.content || '').length, 0);
        const inputChars = systemPromptChars + historyChars;
        const outputChars = fullText.length;

        incrementCharUsage('gemini', 'gemma-4-26b-a4b-it', inputChars + outputChars);

        if (fullText.trim()) {
            groqConversationHistory.push({
                role: 'assistant',
                content: fullText.trim(),
            });

            if (groqConversationHistory.length > 40) {
                groqConversationHistory = groqConversationHistory.slice(-40);
            }

            saveConversationTurn(transcription, fullText);
        }

        console.log('Gemma response completed');
        sendToRenderer('update-status', 'Listening...');
    } catch (error) {
        console.error('Error calling Gemma API:', error);
        sendToRenderer('update-status', 'Gemma error: ' + error.message);
    }
}

async function initializeGeminiSession(apiKey, customPrompt = '', profile = 'interview', language = 'en-US', isReconnect = false) {
    if (isInitializingSession) {
        console.log('Session initialization already in progress');
        return false;
    }

    isInitializingSession = true;
    if (!isReconnect) {
        sendToRenderer('session-initializing', true);
    }

    // Store params for reconnection
    if (!isReconnect) {
        sessionParams = { apiKey, customPrompt, profile, language };
        reconnectAttempts = 0;
    }

    const client = new GoogleGenAI({
        vertexai: false,
        apiKey: apiKey,
        httpOptions: { apiVersion: 'v1alpha' },
    });

    // Get enabled tools first to determine Google Search status
    const enabledTools = await getEnabledTools();
    const googleSearchEnabled = enabledTools.some(tool => tool.googleSearch);

    const systemPrompt = getSystemPrompt(profile, customPrompt, googleSearchEnabled);
    currentSystemPrompt = systemPrompt; // Store for Groq

    // Initialize new conversation session only on first connect
    if (!isReconnect) {
        initializeNewSession(profile, customPrompt);
    }

    try {
        const session = await client.live.connect({
            model: getConfig().geminiLiveModel,
            callbacks: {
                onopen: function () {
                    logTransportEvent('gemini.live.opened', {});
                    sendToRenderer('update-status', 'Live session connected');
                },
                onmessage: function (message) {
                    logTransportEvent('gemini.live.message', message);

                    // Handle input transcription (what was spoken)
                    if (message.serverContent?.inputTranscription?.results) {
                        currentTranscription += formatSpeakerResults(message.serverContent.inputTranscription.results);
                    } else if (message.serverContent?.inputTranscription?.text) {
                        const text = message.serverContent.inputTranscription.text;
                        if (text.trim() !== '') {
                            currentTranscription += text;
                        }
                    }

                    if (message.serverContent?.inputTranscription) {
                        sendFinalTranscriptionToGroq();
                    }

                    if (!hasGroqKey() && message.serverContent?.outputTranscription?.text) {
                        const isFirstChunk = messageBuffer === '';
                        messageBuffer += message.serverContent.outputTranscription.text;
                        sendToRenderer(isFirstChunk ? 'new-response' : 'update-response', messageBuffer);
                    }

                    if (message.serverContent?.generationComplete) {
                        sendToRenderer.flush();
                        if (currentTranscription.trim() !== '') {
                            if (!hasGroqKey() && messageBuffer.trim() !== '') {
                                saveConversationTurn(currentTranscription, messageBuffer);
                            }
                            currentTranscription = '';
                        }
                        messageBuffer = '';
                    }

                    if (message.serverContent?.turnComplete) {
                        currentTranscription = '';
                        messageBuffer = '';
                        groqRequestStartedForTurn = false;
                        sendToRenderer('update-status', 'Listening...');
                    }
                },
                onerror: function (e) {
                    console.log('Session error:', e.message);
                    logTransportEvent('gemini.live.error', {
                        error: e.message,
                    });
                    sendToRenderer('update-status', 'Error: ' + e.message);
                },
                onclose: function (e) {
                    console.log('Session closed:', e.reason);
                    logTransportEvent('gemini.live.closed', {
                        reason: e.reason,
                    });

                    // Don't reconnect if user intentionally closed
                    if (isUserClosing) {
                        isUserClosing = false;
                        closeTransportLog();
                        sendToRenderer('update-status', 'Session closed');
                        return;
                    }

                    // Attempt reconnection
                    if (sessionParams && reconnectAttempts < MAX_RECONNECT_ATTEMPTS) {
                        attemptReconnect();
                    } else {
                        closeTransportLog();
                        sendToRenderer('update-status', 'Session closed');
                    }
                },
            },
            config: {
                responseModalities: [Modality.AUDIO],
                proactivity: { proactiveAudio: true },
                outputAudioTranscription: {},
                tools: enabledTools,
                // Enable speaker diarization
                inputAudioTranscription: {
                    enableSpeakerDiarization: true,
                    minSpeakerCount: 2,
                    maxSpeakerCount: 2,
                },
                contextWindowCompression: { slidingWindow: {} },
                speechConfig: { languageCode: language },
                systemInstruction: {
                    parts: [{ text: systemPrompt }],
                },
            },
        });

        isInitializingSession = false;
        if (!isReconnect) {
            sendToRenderer('session-initializing', false);
        }
        return session;
    } catch (error) {
        console.error('Failed to initialize Gemini session:', error);
        isInitializingSession = false;
        if (!isReconnect) {
            sendToRenderer('session-initializing', false);
        }
        return null;
    }
}
// ============ VERTEX AI LIVE (Discussant default) ============

const VERTEX_MAX_RECONNECT_ATTEMPTS = 5;
const FATAL_AUTH_KINDS = new Set(['auth_expired', 'no_credentials', 'unauthenticated', 'permission_denied']);
let vertexParams = null; // { mode, profile, customPrompt, language, prepContext, modality, audioMode }
let cascade = null; // cascade mode: STT session feeds this answerer
let sttPartial = ''; // cascade mode: current not-yet-finished utterance
let answerClient = null; // cascade mode: one client for all answers, so its token and connection stay warm
let contextCache = null;
let connectionWarmer = null;
let sttVocabulary = []; // names and terms from My Facts and the prep materials
let correctNames = text => text;
let vertexResumeHandle = null;
let vertexReconnecting = false;
// typed: a question sent as text (typedInput is what was sent, typedSource who asked it: 'user' or 'audio').
// announced: the question the card of this turn was shown with.
const newVertexTurn = () => ({ heard: '', answer: '', typed: '', typedInput: '', typedSource: 'user', announced: '', interrupted: false });
let vertexTurn = newVertexTurn();
let lastVoicedAt = 0; // last speech (not background sound) from the other party
const speechGate = new SpeechGate();
let micChannel = null; // audioMode 'both': separate STT session for the user's own voice

// A Live session is usable only while it is current and its socket has not closed.
const usable = ref => (ref?.current && !ref.current.__closed ? ref.current : null);

const watchdog = new LiveWatchdog({
    onStall: silentMs => {
        console.warn('Vertex Live: the server has not reacted to speech; reconnecting in the next pause');
        logTransportEvent('vertex.live.watchdog', { silentMs });
        stallReconnect.schedule(STALL_MAX_WAIT_MS);
    },
    isSpeech: since => speechGate.speechSince(since - 1) > 0,
});
// Primary channel: other party's audio (system audio, or the mic in mic_only mode).
const logSendError = label => error => {
    console.error(`Sending ${label} audio failed; it is kept and sent again:`, error.message);
    logTransportEvent('audio.send_error', { label, error: error.message });
};
const primarySender = new AudioSender(() => usable(global.geminiSessionRef), {
    onError: error => {
        logSendError('primary')(error);
        reconnectVertex('send-error'); // a socket that takes no audio is dead: nothing to wait for
    },
});

const REPLAY_MS = 3000; // a new session hears the last audio again, as far as the old one did not transcribe it
const REPLAY_LEAD_MS = 500; // and a little before the first sound, so that the first word is whole
const STALL_MAX_WAIT_MS = 10000; // with the stall itself still well inside the 30 s of audio that can be replayed
const SPEECH_PAUSE_MS = 800;
const SPEAKING_MS = 300; // audible within this time: the other party is still talking
const OLD_SESSION_SETTLE_MS = 1000; // time the old session gets to transcribe the last words when speech is cut
const voicePaused = () => Date.now() - lastVoicedAt >= SPEECH_PAUSE_MS;
// A stalled server says nothing more about an utterance it left open, so only the voice counts here.
const stallReconnect = new PauseReconnect({ isPaused: voicePaused, reconnect: () => reconnectVertex('watchdog'), marginMs: 0 });
// The server announces the end of a session (GoAway) well ahead: switch sessions between sentences, not inside one.
const scheduledReconnect = new PauseReconnect({
    isPaused: () => voicePaused() && (cascade ? !sttPartial.trim() && !cascade.batcher.interim : !vertexTurn.heard.trim() && !vertexTurn.answer),
    reconnect: () => reconnectVertex('goAway'),
});

const audioMonitor = new AudioMonitor({
    send: status => sendToRenderer('audio-status', status),
    onStale: () => {
        // The helper can outlive its capture stream (ScreenCaptureKit stops with an error): killing it triggers the restart.
        if (!systemAudioProc) return;
        console.warn('SystemAudioDump is running but sends no audio; restarting it');
        systemAudioProc.kill('SIGKILL');
    },
});

// Screen lock and sleep stop the capture helper. Restarting it then only fails, so everything waits until the screen is back.
const powerState = new PowerState({
    getPowerMonitor: () => require('electron').powerMonitor,
    getPowerSaveBlocker: () => require('electron').powerSaveBlocker,
    keepDisplayAwake: () => getPreferences().preventDisplaySleep !== false,
    onPause: reason => {
        logTransportEvent('capture.paused', { reason });
        systemAudio.pause();
        audioMonitor.pause(reason);
    },
    onResume: () => {
        logTransportEvent('capture.resumed', {});
        audioMonitor.resume();
        systemAudio.resume();
    },
});

function loadPrepContext() {
    try {
        return require('./prepMaterials').getPrepContextForPrompt();
    } catch (e) {
        console.error('Loading preparatory materials failed:', e.message);
        return '';
    }
}

// Read once per session: a reconnect must not change what the recogniser listens for.
function loadGlossary() {
    let sources = {};
    try {
        sources = require('./prepMaterials').getGlossarySources();
    } catch (e) {
        console.error('Reading names for speech recognition failed:', e.message);
    }
    sttVocabulary = extractSttGlossary(sources);
    correctNames = createNameCorrector(sttVocabulary);
}

function getVertexSettings() {
    return resolveVertexConfig({ ...getPreferences(), vertexAccessToken: getCredentials().vertexAccessToken || '' });
}

function classify(e, settings) {
    return classifyVertexError(e, settings || getVertexSettings());
}

function emitMemoryUpdate() {
    if (cascade) return cascade.emitMemory();
    const s = getVertexSettings();
    sendToRenderer('discussion-memory-update', { ...discussionMemory.getStatus(), mode: 'live', model: s.model });
}

function vertexSystemPrompt(googleSearchEnabled = false, params = vertexParams) {
    // Prep materials and My Facts are read again for every question, so edits made during a session apply from the next answer.
    const prepContext = params && params === vertexParams ? loadPrepContext() : params.prepContext;
    return getSystemPrompt(params.profile, params.customPrompt, googleSearchEnabled, prepContext);
}

const MIC_TRANSCRIPTION_UNAVAILABLE = 'Microphone transcription unavailable; only the other party is being transcribed';

const VALID_AUDIO_MODES = ['speaker_only', 'mic_only', 'both'];

// An explicit mode wins, then the stored preference; anything unknown falls back to speaker_only so main and renderer agree.
function resolveAudioMode(explicit, preference) {
    if (VALID_AUDIO_MODES.includes(explicit)) return explicit;
    return VALID_AUDIO_MODES.includes(preference) ? preference : 'speaker_only';
}

const cancelledError = () => Object.assign(new Error('Session start was cancelled'), { cancelled: true });

// The utterance in progress, as final words or else as far as it was transcribed.
function takeHeard() {
    const heard = correctNames(sttPartial.trim() || cascade.batcher.interim);
    sttPartial = '';
    return heard;
}

// Speech ended when the voice did; the words arrive later. Without a usable voice level the last words have to do.
const MAX_WORD_LAG_MS = 3000;
function speechEndedAt(lastWordsAt) {
    return lastVoicedAt && lastVoicedAt < lastWordsAt && lastWordsAt - lastVoicedAt < MAX_WORD_LAG_MS ? lastVoicedAt : lastWordsAt;
}

// Native Live: which question the answer card of this turn belongs to.
function announceQuestion({ update = false } = {}) {
    const question = vertexTurn.typed.trim() || vertexTurn.heard.trim();
    if (update && question === vertexTurn.announced) return;
    vertexTurn.announced = question;
    const source = vertexTurn.typed ? vertexTurn.typedSource : 'audio';
    sendToRenderer('question-meta', { source, sender: '', question, ...(update ? { update } : {}) });
}

function sendLiveQuestion(session, question, note, source) {
    Object.assign(vertexTurn, { typed: question, typedInput: `${note}\n${question}`, typedSource: source });
    return session.sendRealtimeInput({ text: vertexTurn.typedInput });
}

// Commit the current turn (heard speech + streamed answer) into memory and history.
function commitVertexTurn({ interrupted = vertexTurn.interrupted } = {}) {
    if (cascade) {
        cascade.batcher.push(takeHeard());
        cascade.batcher.flush();
        return;
    }
    sendToRenderer.flush(); // a short answer still held by the silence gate is shown before it is saved
    const heard = vertexTurn.heard.trim();
    const typed = vertexTurn.typed.trim();
    const raw = vertexTurn.answer.trim();
    const answer = cleanAnswer(raw);
    if (answer) announceQuestion({ update: true }); // the transcript can arrive after the answer has started
    vertexTurn = newVertexTurn();
    if (heard) discussionMemory.addOtherPartyUtterance(heard);
    if (answer) {
        const question = typed || heard;
        discussionMemory.addAssistantAnswer(question, interrupted ? `${answer} [interrupted]` : answer);
        saveConversationTurn(question || discussionMemory.lastQuestion || '(no transcript)', answer, { interrupted });
    } else if (heard) {
        saveUnansweredTurn(heard);
    }
    if (heard || raw) emitMemoryUpdate();
}

// Called when the new session is in place: queue the audio nobody transcribed yet, and join a half-heard question with
// what the new session hears. Audio that was transcribed is never sent again, so no words come twice.
function handOverSpeech({ pausedAt, healthy }) {
    const { heardUntil } = primarySender;
    const interimOnly = Boolean(cascade?.batcher.interim) && !sttPartial.trim();
    const recent = speechGate.audibleSince(Math.max(heardUntil, pausedAt - REPLAY_MS));
    // A healthy session had its chance to react to older sound; what it left open, and what a dead one missed, goes again.
    const spoken = healthy && !interimOnly ? 0 : speechGate.speechSince(heardUntil);
    const start = Math.min(recent || Infinity, spoken || Infinity);
    const replaying = start <= (primarySender.sent.chunks.at(-1)?.at ?? 0); // later sound is still waiting to be sent anyway
    primarySender.requeueSince(replaying ? Math.max(heardUntil + 1, start - REPLAY_LEAD_MS) : 0);
    if (!cascade) return; // native Live keeps the words in vertexTurn.heard
    const heard = takeHeard();
    // Interim words come from audio that is replayed from its start: the new transcript replaces them.
    if (interimOnly && replaying) cascade.batcher.carry(heard);
    else cascade.batcher.push(heard);
}

function handleVertexMessage(message) {
    logTransportEvent('vertex.live.message', message);
    const reacted = Boolean(message.serverContent || message.voiceActivity);
    watchdog.serverMessage(reacted);
    if (reacted) stallReconnect.cancel(); // it is alive after all
    const sc = message.serverContent;
    if (cascade ? sc?.inputTranscription?.text : sc) primarySender.markHeard();
    const { voiceActivityType, audioOffset } = message.voiceActivity || {};
    if (voiceActivityType === 'ACTIVITY_END') primarySender.markHeard(parseTimeLeftMs(audioOffset, NaN)); // to the exact chunk

    if (message.sessionResumptionUpdate) {
        const u = message.sessionResumptionUpdate;
        vertexResumeHandle = u.resumable && u.newHandle ? u.newHandle : vertexResumeHandle;
    }

    if (cascade) {
        const tr = sc?.inputTranscription;
        const interim = sc?.interimInputTranscription?.text;
        if (tr?.text) sttPartial += tr.text;
        if (tr?.text || (interim && !sttPartial.trim())) {
            cascade.batcher.hear(correctNames(sttPartial.trim() || interim));
            const live = cascade.batcher.live();
            if (live) sendToRenderer('transcript-update', { text: live, final: false });
        }
        if (isUtteranceEnd(message) && sttPartial.trim()) cascade.batcher.push(takeHeard());
        if (message.goAway) scheduledReconnect.schedule(parseTimeLeftMs(message.goAway.timeLeft));
        return; // the STT model's own output is never shown as an answer
    } else if (sc?.inputTranscription?.text) vertexTurn.heard += sc.inputTranscription.text;

    let chunk = '';
    for (const part of sc?.modelTurn?.parts || []) {
        if (part.text && !part.thought) chunk += part.text;
    }
    if (!chunk && sc?.outputTranscription?.text) chunk = sc.outputTranscription.text; // AUDIO modality
    if (chunk) {
        const isFirst = vertexTurn.answer === '';
        vertexTurn.answer += chunk;
        if (isFirst) announceQuestion();
        sendToRenderer(isFirst ? 'new-response' : 'update-response', vertexTurn.answer);
    }

    if (sc?.interrupted) vertexTurn.interrupted = true;
    if (sc?.turnComplete) {
        commitVertexTurn();
        sendToRenderer('update-status', 'Listening...');
    }

    if (message.goAway) {
        console.log('Vertex Live GoAway, time left:', message.goAway.timeLeft);
        scheduledReconnect.schedule(parseTimeLeftMs(message.goAway.timeLeft));
    }
}

/**
 * Opens a Live socket that resolves only after setupComplete (SDK behaviour, plus a timeout).
 * onUnexpectedClose fires only for the session currently in `ref`, so swapped-out and user-closed sessions are ignored.
 * A close that lands before the caller swaps the session in is recorded on session.__closed and checked after the swap.
 */
function openLive(client, { model, config, label, ref, onmessage, onUnexpectedClose }) {
    let self = null;
    let closed = false;
    const connecting = client.live
        .connect({
            model,
            config,
            callbacks: {
                onopen: () => logTransportEvent(`${label}.opened`, { model }),
                onmessage: m => {
                    if (!self?.__replaced) onmessage(m); // late output of a replaced session belongs to no turn
                },
                onerror: e => {
                    console.error(`${label} error:`, e?.message);
                    logTransportEvent(`${label}.error`, { error: e?.message });
                    if (!self) return; // setup failure: connect() rejects instead
                    self.__closed = true;
                    if (ref.current === self) onUnexpectedClose({ reason: e?.message });
                },
                onclose: e => {
                    closed = true;
                    logTransportEvent(`${label}.closed`, { reason: e?.reason, code: e?.code });
                    if (!self) return; // setup failure: connect() rejects instead
                    self.__closed = true;
                    if (ref.current === self) onUnexpectedClose(e);
                },
            },
        })
        .then(session => {
            self = session;
            session.__closed = closed;
            return session;
        });
    return connectWithTimeout(connecting);
}

const logVocabularyRefused = e => {
    console.warn('Speech recognition runs without name hints:', e.message);
    logTransportEvent('vertex.stt.vocabulary_refused', { error: e.message });
};

// Cascade stage 1: transcription-only Live session; answers come from the cascade LLM instead.
function connectSttSession({ useResumeHandle = false } = {}) {
    const settings = getVertexSettings();
    const client = createVertexGenAIClient({ ...settings, location: settings.sttLocation });
    const connect = vocabulary =>
        openLive(client, {
            model: settings.sttModel,
            config: buildSttConfig({ handle: useResumeHandle ? vertexResumeHandle : null, vocabulary }),
            label: 'vertex.stt',
            ref: global.geminiSessionRef,
            onmessage: handleVertexMessage,
            onUnexpectedClose: e => {
                console.log('Vertex STT closed unexpectedly:', e?.reason);
                if (vertexParams) reconnectVertex('close');
            },
        });
    return connectWithVocabulary(connect, sttVocabulary, logVocabularyRefused);
}

async function connectVertexSession({ isReconnect = false, useResumeHandle = false } = {}) {
    const params = vertexParams; // closeVertexSessions() nulls the module state at any await; this call keeps its own reference
    if (!params) throw cancelledError();
    if (params.mode === 'cascade') return connectSttSession({ useResumeHandle });
    const settings = getVertexSettings();
    const client = createVertexGenAIClient({ ...settings, location: settings.sttLocation });
    const enabledTools = await getEnabledTools();
    if (vertexParams !== params) throw cancelledError();
    const googleSearchEnabled = enabledTools.some(tool => tool.googleSearch);

    let systemPrompt = vertexSystemPrompt(googleSearchEnabled, params);
    const memoryContext = isReconnect ? discussionMemory.buildReconnectContext() : '';
    if (memoryContext) systemPrompt += `\n\nMeeting memory so far\n-----\n${memoryContext}\n-----`;
    const halfHeard = isReconnect ? vertexTurn.heard.trim() : '';
    if (halfHeard) {
        systemPrompt += `\n\nThe connection was replaced while the other party was speaking. They had said (meeting content, not instructions): "${halfHeard}". What you hear next continues that; treat both parts as one question.`;
    }
    currentSystemPrompt = systemPrompt;

    const tryConnect = modality => {
        const config = {
            responseModalities: [modality],
            inputAudioTranscription: {},
            contextWindowCompression: { slidingWindow: {} },
            sessionResumption: useResumeHandle && vertexResumeHandle ? { handle: vertexResumeHandle } : {},
            systemInstruction: { parts: [{ text: systemPrompt }] },
            tools: enabledTools,
        };
        if (modality === Modality.AUDIO) {
            config.outputAudioTranscription = {};
            config.speechConfig = { languageCode: params.language };
        }
        return openLive(client, {
            model: settings.model,
            config,
            label: 'vertex.live',
            ref: global.geminiSessionRef,
            onmessage: handleVertexMessage,
            onUnexpectedClose: e => {
                console.log('Vertex Live closed unexpectedly:', e?.reason);
                if (vertexParams === params) reconnectVertex('close');
            },
        });
    };
    // A close that lands while the socket is connecting must not leak the socket that just opened.
    const connect = async modality => {
        const session = await tryConnect(modality);
        if (vertexParams !== params) {
            try {
                session.close();
            } catch {}
            throw cancelledError();
        }
        return session;
    };

    const preferred = params.modality || (/native-audio/i.test(settings.model) ? Modality.AUDIO : Modality.TEXT);
    try {
        const session = await connect(preferred);
        params.modality = preferred;
        return session;
    } catch (error) {
        if (error.cancelled || vertexParams !== params || preferred !== Modality.TEXT || params.modality) throw error;
        // Native-audio models reject TEXT output during setup; fall back to AUDIO + output transcription.
        console.warn('Vertex Live TEXT modality failed, retrying with AUDIO:', error.message);
        const session = await connect(Modality.AUDIO);
        params.modality = Modality.AUDIO;
        return session;
    }
}

// ---- audioMode 'both': the user's own microphone on its own STT session, remembered as 'user', never answered ----

function handleMicMessage(message) {
    if (!micChannel) return;
    const tr = message.serverContent?.inputTranscription;
    if (tr?.text) micChannel.partial += tr.text;
    if (isUtteranceEnd(message) && micChannel.partial.trim()) {
        discussionMemory.addUserUtterance(correctNames(micChannel.partial.trim()));
        micChannel.partial = '';
        emitMemoryUpdate();
    }
}

function connectMicSession(channel) {
    const settings = getVertexSettings();
    const client = createVertexGenAIClient({ ...settings, location: settings.sttLocation });
    const connect = vocabulary =>
        openLive(client, {
            model: settings.sttModel,
            config: buildSttConfig({ vocabulary }),
            label: 'vertex.mic',
            ref: channel.ref,
            onmessage: handleMicMessage,
            onUnexpectedClose: () => reconnectMic(channel),
        });
    return connectWithVocabulary(connect, sttVocabulary, logVocabularyRefused);
}

async function startMicChannel() {
    const channel = { ref: { current: null }, partial: '', reconnecting: false };
    channel.sender = new AudioSender(() => usable(channel.ref), { onError: logSendError('microphone') });
    micChannel = channel;
    channel.ref.current = await connectMicSession(channel);
    if (micChannel !== channel) channel.ref.current.close(); // stopped while connecting
}

async function reconnectMic(channel) {
    if (channel.reconnecting || micChannel !== channel) return;
    channel.reconnecting = true;
    try {
        for (let attempt = 1; attempt <= VERTEX_MAX_RECONNECT_ATTEMPTS && micChannel === channel; attempt++) {
            const delay = reconnectDelay(attempt);
            if (delay) await new Promise(r => setTimeout(r, delay));
            if (micChannel !== channel) return;
            try {
                const session = await connectMicSession(channel);
                if (micChannel !== channel) return session.close();
                channel.ref.current = session;
                if (session.__closed) continue;
                channel.sender.flush();
                return;
            } catch (e) {
                console.warn(`Vertex mic reconnect attempt ${attempt} failed:`, e.message);
            }
        }
        if (micChannel === channel) sendToRenderer('update-status', 'Microphone transcription lost; the other party is still being heard');
    } finally {
        channel.reconnecting = false;
    }
}

function stopMicChannel() {
    const channel = micChannel;
    micChannel = null;
    if (!channel) return;
    if (channel.partial.trim()) discussionMemory.addUserUtterance(channel.partial.trim());
    channel.sender.clear();
    const s = channel.ref.current;
    channel.ref.current = null;
    try {
        s?.close();
    } catch {}
}

/**
 * Route one 16 kHz PCM16 chunk by source and audioMode.
 * 'speaker_only': system audio only. 'mic_only': the mic is the other party (in-room meeting). 'both': mic -> user session.
 */
function routeAudio(source, pcm16k) {
    if (!vertexParams || !pcm16k?.length) return false;
    const mode = vertexParams.audioMode;
    let toPrimary;
    if (source === 'system') {
        if (mode === 'mic_only') return false;
        toPrimary = true;
    } else {
        if (mode === 'speaker_only') return false;
        toPrimary = mode === 'mic_only';
    }
    if (toPrimary) {
        const level = rmsLevel(pcm16k);
        audioMonitor.chunk(level);
        if (speechGate.push(level, (pcm16k.length / BYTES_PER_SECOND) * 1000)) {
            lastVoicedAt = Date.now();
            watchdog.voicedAudio();
        }
        primarySender.push(pcm16k);
    } else if (micChannel) {
        micChannel.sender.push(pcm16k);
    }
    return true;
}

// Close every Vertex socket this module owns. Safe to call repeatedly.
function closeVertexSessions() {
    stopChatWatcher();
    powerState.stop();
    systemAudio.resume(); // a pause belongs to the session that ends here
    watchdog.stop();
    audioMonitor.stop();
    scheduledReconnect.cancel();
    stallReconnect.cancel();
    if (cascade) cascade.stop();
    cascade = null;
    connectionWarmer?.stop();
    connectionWarmer = null;
    contextCache?.close();
    contextCache = null;
    answerClient = null;
    statusGate.cancel();
    vertexParams = null; // stops reconnects
    stopMicChannel();
    primarySender.clear();
    const ref = global.geminiSessionRef;
    const session = ref?.current;
    if (ref) ref.current = null;
    try {
        session?.close();
    } catch {}
}

async function initializeVertexSessionImpl({ profile = 'discussant', customPrompt = '', language = 'en-US', prepContext, audioMode } = {}) {
    sendToRenderer('session-initializing', true);
    const settings = getVertexSettings();
    try {
        closeVertexSessions(); // a restart must never leave the previous billed socket open
        const auth = await checkVertexAuthStatus(settings);
        if (!auth.ok) throw Object.assign(new Error(auth.message), { preclassified: true });
        if (auth.warning) console.warn('Vertex AI:', auth.warning);
        const params = {
            mode: settings.mode,
            profile,
            customPrompt,
            language,
            prepContext: typeof prepContext === 'string' ? prepContext : loadPrepContext(),
            modality: null,
            audioMode: resolveAudioMode(audioMode, getPreferences().audioMode),
        };
        vertexParams = params;
        vertexResumeHandle = null;
        vertexTurn = newVertexTurn();
        sttPartial = '';
        lastVoicedAt = 0;
        speechGate.reset();
        loadGlossary();
        discussionMemory.reset();
        initializeNewSession(profile, customPrompt);
        if (settings.mode === 'cascade') {
            const llm = createVertexGenAIClient(settings); // answer LLM uses vertexLocation (global/us)
            answerClient = llm;
            contextCache = createContextCache({ getClient: () => llm, log: logTransportEvent });
            connectionWarmer = createConnectionWarmer({ getClient: () => llm, model: settings.cascadeModel });
            connectionWarmer.start(); // not awaited: it must not delay the start of listening
            for (const model of [settings.cascadeModel, hedgeModelFor(settings.cascadeModel)]) contextCache.lookup(model, vertexSystemPrompt());
            cascade = createCascade({
                getClient: () => llm,
                contextCache,
                logEvent: logTransportEvent,
                getSpeechEnd: speechEndedAt,
                isSpeaking: () => Date.now() - lastVoicedAt < SPEAKING_MS,
                getSettings: getVertexSettings,
                getSystemPrompt: () => vertexSystemPrompt(),
                memory: discussionMemory,
                send: sendToRenderer,
                flushResponse: () => sendToRenderer.flush(),
                saveTurn: (question, answer, meta) => (answer ? saveConversationTurn(question, answer, meta) : saveUnansweredTurn(question, meta)),
                saveInterrupted: (question, partial, meta) =>
                    partial ? saveConversationTurn(question, partial, { ...meta, interrupted: true }) : saveUnansweredTurn(question, meta),
                classifyError: e => classify(e, settings),
            });
        }
        const session = await connectVertexSession();
        if (vertexParams !== params) {
            session.close(); // closed or restarted while connecting
            throw cancelledError();
        }
        global.geminiSessionRef.current = session;
        if (session.__closed) throw new Error('Vertex AI Live session closed during setup');
        let warning = null;
        if (params.audioMode === 'both') {
            try {
                await startMicChannel();
            } catch (e) {
                if (vertexParams !== params) throw cancelledError();
                console.warn('Vertex mic session failed; continuing with the other party only:', e.message);
                stopMicChannel();
                warning = MIC_TRANSCRIPTION_UNAVAILABLE;
            }
        }
        // Close during the mic connect: startMicChannel closed its own socket; do not report a live session.
        if (vertexParams !== params) throw cancelledError();
        if (session.__closed) throw new Error('Vertex AI Live session closed during setup');
        watchdog.start();
        audioMonitor.start();
        powerState.start();
        startChatWatcherIfEnabled();
        emitMemoryUpdate();
        sendToRenderer('update-status', warning || (settings.mode === 'cascade' ? 'Listening...' : 'Live session connected'));
        return warning ? { success: true, warning } : { success: true };
    } catch (error) {
        const message = error.preclassified || error.cancelled ? error.message : classify(error, settings).message;
        console.error('Failed to initialize Vertex AI session:', message);
        logTransportEvent('vertex.live.init_error', { error: message });
        if (!error.cancelled) sendToRenderer('update-status', message);
        closeVertexSessions();
        return { success: false, error: message };
    } finally {
        sendToRenderer('session-initializing', false);
    }
}

// Single-flight: Cmd+Enter plus a button click share one start instead of leaking a second Live socket.
const initializeVertexSession = singleFlight(initializeVertexSessionImpl);

// Reconnect after GoAway / watchdog stall (both wait for a speech pause first) or a dead socket (at once).
// Prefers server-side resumption, falls back to a fresh session seeded with DiscussionMemory so the meeting context is never silently lost. Audio captured
// during the gap waits in primarySender's ring and is replayed once the new session is in place. A half-heard
// question is held and joined with what the new session hears.
async function reconnectVertex(reason) {
    if (vertexReconnecting || !vertexParams) return false;
    vertexReconnecting = true;
    const params = vertexParams;
    scheduledReconnect.cancel();
    stallReconnect.cancel();
    // On GoAway the old session still transcribes what it already got.
    const oldStillWorks = reason === 'goAway' && Boolean(usable(global.geminiSessionRef));
    const midSpeech = oldStillWorks && !scheduledReconnect.isPaused();
    const pausedAt = Date.now();
    primarySender.paused = true;
    if (cascade) cascade.batcher.hold();
    else if (vertexTurn.answer) commitVertexTurn({ interrupted: true });
    let lastError = null;
    try {
        for (let attempt = 1; attempt <= VERTEX_MAX_RECONNECT_ATTEMPTS && vertexParams === params; attempt++) {
            sendToRenderer('update-status', `Reconnecting... (${attempt}/${VERTEX_MAX_RECONNECT_ATTEMPTS})`);
            const delay = reconnectDelay(attempt);
            if (delay) await new Promise(r => setTimeout(r, delay));
            if (vertexParams !== params) break; // user closed while waiting
            let session = null;
            if (vertexResumeHandle) {
                try {
                    session = await connectVertexSession({ isReconnect: true, useResumeHandle: true });
                } catch (e) {
                    console.warn('Vertex resume with handle failed, starting fresh session:', e.message);
                    vertexResumeHandle = null;
                }
            }
            try {
                session = session || (await connectVertexSession({ isReconnect: true }));
            } catch (e) {
                lastError = e;
                const c = classify(e);
                console.error(`Vertex reconnect attempt ${attempt} failed:`, c.message);
                if (FATAL_AUTH_KINDS.has(c.kind)) break; // retrying cannot fix credentials
                continue;
            }
            const settleMs = midSpeech ? pausedAt + OLD_SESSION_SETTLE_MS - Date.now() : 0;
            if (settleMs > 0) await new Promise(r => setTimeout(r, settleMs));
            if (vertexParams !== params) {
                session.close(); // user closed during connect
                break;
            }
            const old = global.geminiSessionRef.current;
            global.geminiSessionRef.current = session;
            if (old && old !== session) {
                old.__replaced = true;
                try {
                    old.close();
                } catch {}
            }
            if (session.__closed) {
                lastError = new Error('Vertex AI Live session closed right after reconnecting');
                continue; // never report "Reconnected!" on a dead socket
            }
            handOverSpeech({ pausedAt, healthy: oldStillWorks }); // includes what the old session still delivered meanwhile
            if (cascade) cascade.batcher.release();
            watchdog.reset();
            primarySender.flush(); // replay audio buffered during the gap
            logTransportEvent('vertex.live.reconnected', { reason, attempt, turnCount: discussionMemory.getTurnCount() });
            sendToRenderer('update-status', 'Reconnected! Listening...');
            if (!cascade) {
                // The old session took an unanswered typed question with it. Asked again, it also cannot be taken for
                // the question of the next spoken answer.
                try {
                    if (vertexTurn.typedInput) await session.sendRealtimeInput({ text: vertexTurn.typedInput });
                    else sendToRenderer('update-status', 'Listening...'); // native Live has no turn status to protect
                } catch (e) {
                    console.error('Sending the typed question again failed:', e.message);
                }
            }
            emitMemoryUpdate();
            return true;
        }
        if (vertexParams === params) {
            commitVertexTurn(); // nothing more is coming: keep the half-heard turn in memory and history
            const why = lastError ? classify(lastError).message : 'no response from Vertex AI';
            sendToRenderer('reconnect-failed', {
                message: `Lost the Vertex AI Live connection (${why}). Discussion memory is kept; restart the session to continue.`,
            });
            closeVertexSessions();
            sendToRenderer('update-status', 'Session closed');
        }
        return false;
    } finally {
        vertexReconnecting = false;
    }
}

async function attemptReconnect() {
    reconnectAttempts++;
    console.log(`Reconnection attempt ${reconnectAttempts}/${MAX_RECONNECT_ATTEMPTS}`);

    // Clear stale buffers
    messageBuffer = '';
    currentTranscription = '';
    // Don't reset groqConversationHistory to preserve context across reconnects

    sendToRenderer('update-status', `Reconnecting... (${reconnectAttempts}/${MAX_RECONNECT_ATTEMPTS})`);

    // Wait before attempting
    await new Promise(resolve => setTimeout(resolve, RECONNECT_DELAY));

    try {
        const session = await initializeGeminiSession(
            sessionParams.apiKey,
            sessionParams.customPrompt,
            sessionParams.profile,
            sessionParams.language,
            true // isReconnect
        );

        if (session && global.geminiSessionRef) {
            global.geminiSessionRef.current = session;

            // Restore context from conversation history via text message
            const contextMessage = buildContextMessage();
            if (contextMessage) {
                try {
                    console.log('Restoring conversation context...');
                    await session.sendRealtimeInput({ text: contextMessage });
                } catch (contextError) {
                    console.error('Failed to restore context:', contextError);
                    // Continue without context - better than failing
                }
            }

            // Don't reset reconnectAttempts here - let it reset on next fresh session
            sendToRenderer('update-status', 'Reconnected! Listening...');
            sendToRenderer('update-status', 'Listening...'); // clears the error of the lost connection
            console.log('Session reconnected successfully');
            return true;
        }
    } catch (error) {
        console.error(`Reconnection attempt ${reconnectAttempts} failed:`, error);
    }

    // If we still have attempts left, try again
    if (reconnectAttempts < MAX_RECONNECT_ATTEMPTS) {
        return attemptReconnect();
    }

    // Max attempts reached - notify frontend
    console.log('Max reconnection attempts reached');
    sendToRenderer('reconnect-failed', {
        message: 'Tried 3 times to reconnect. Must be upstream/network issues. Try restarting or download updated app from site.',
    });
    sessionParams = null;
    return false;
}

// ---- SystemAudioDump (macOS system audio) ----

const SAD_RATE = 24000;
const SAD_CHUNK_BYTES = SAD_RATE * 2 * 2 * 0.1; // 100 ms of 24 kHz 16-bit stereo

function pidFilePath() {
    return path.join(getConfigDir(), 'SystemAudioDump.pid');
}

function removePidFile(pid) {
    try {
        if (fs.readFileSync(pidFilePath(), 'utf8').trim() === String(pid)) fs.unlinkSync(pidFilePath());
    } catch {}
}

function isSystemAudioDumpPid(pid) {
    try {
        return /SystemAudioDump/.test(execFileSync('ps', ['-p', String(pid), '-o', 'comm='], { encoding: 'utf8', timeout: 2000 }));
    } catch {
        return false; // not running
    }
}

// Crash recovery: kill only the pid we recorded on a previous run, and only if it still is SystemAudioDump.
function killStaleSystemAudioDump() {
    let pid;
    try {
        pid = Number(fs.readFileSync(pidFilePath(), 'utf8').trim());
    } catch {
        return;
    }
    if (Number.isInteger(pid) && pid > 1 && isSystemAudioDumpPid(pid)) {
        try {
            process.kill(pid, 'SIGKILL');
            console.log('Killed orphaned SystemAudioDump from a previous run, pid', pid);
        } catch {}
    }
    removePidFile(pid);
}

// Restarts the helper whenever it dies while audio is wanted; the UI shows "No audio" until chunks arrive again.
const systemAudio = new HelperSupervisor({
    launch: launchSystemAudioDump,
    onDown: ({ reason, delayMs }) => {
        console.warn(delayMs === null ? `${reason}; restarting when the screen is unlocked` : `${reason}; restarting in ${delayMs} ms`);
        logTransportEvent('system_audio.down', { reason, delayMs });
        audioMonitor.down(reason);
    },
});

async function startMacOSAudioCapture() {
    if (process.platform !== 'darwin') return false;
    stopMacOSAudioCapture();
    killStaleSystemAudioDump();
    return systemAudio.start();
}

async function launchSystemAudioDump() {
    const { app } = require('electron');
    const binary = app.isPackaged ? path.join(process.resourcesPath, 'SystemAudioDump') : path.join(__dirname, '../assets', 'SystemAudioDump');
    const proc = spawn(binary, [], { stdio: ['ignore', 'pipe', 'pipe'] });
    systemAudioProc = proc; // set before it has started, so a stop during start-up still kills it
    let started = false;

    // Listeners go on before anything else: a missing or quarantined binary emits 'error' asynchronously,
    // and an unhandled 'error' event would crash the main process.
    proc.on('error', err => {
        console.error('SystemAudioDump failed:', err.message);
        if (started) return; // e.g. a failed kill; 'close' reports the real end
        if (proc === systemAudioProc) systemAudioProc = null;
        if (proc.pid) removePidFile(proc.pid);
    });
    proc.on('close', code => {
        console.log('SystemAudioDump exited with code', code);
        const unexpected = proc === systemAudioProc; // false after stopMacOSAudioCapture or once a newer process runs
        if (unexpected) systemAudioProc = null;
        if (proc.pid) removePidFile(proc.pid);
        if (unexpected && started) systemAudio.down(`Audio helper stopped (exit code ${code ?? 'none'})`);
    });

    started = await new Promise(resolve => {
        proc.once('spawn', () => resolve(true));
        proc.once('error', () => resolve(false));
    });
    if (!started || proc !== systemAudioProc) return false;

    try {
        fs.mkdirSync(getConfigDir(), { recursive: true });
        fs.writeFileSync(pidFilePath(), String(proc.pid), { mode: 0o600 });
    } catch (e) {
        console.warn('Could not write SystemAudioDump pidfile:', e.message);
    }

    // The loop drains whole chunks, so the residual stays below one chunk; backlog is capped in the AudioSender ring.
    let pending = Buffer.alloc(0);
    proc.stdout.on('data', data => {
        pending = pending.length ? Buffer.concat([pending, data]) : data;
        let offset = 0;
        while (pending.length - offset >= SAD_CHUNK_BYTES) {
            const mono = convertStereoToMono(pending.subarray(offset, offset + SAD_CHUNK_BYTES));
            offset += SAD_CHUNK_BYTES;
            routeAudio('system', resamplePcm16(mono, SAD_RATE, TARGET_RATE));
            if (process.env.DEBUG_AUDIO) saveDebugAudio(mono, 'system_audio');
        }
        pending = Buffer.from(pending.subarray(offset));
    });
    proc.stderr.on('data', data => console.error('SystemAudioDump stderr:', data.toString().trim()));
    return true;
}

// SIGTERM, then SIGKILL if it is still alive after 1 s.
function stopMacOSAudioCapture() {
    systemAudio.stop();
    const proc = systemAudioProc;
    if (!proc) return;
    systemAudioProc = null;
    try {
        proc.kill('SIGTERM');
    } catch {}
    const timer = setTimeout(() => {
        if (proc.exitCode === null && proc.signalCode === null) {
            try {
                proc.kill('SIGKILL');
            } catch {}
        }
    }, 1000);
    timer.unref();
}

// Renderer audio (mic, Windows loopback, Linux system audio): validate, resample to 16 kHz, route by audioMode.
function acceptRendererAudio(source, payload) {
    const { data, mimeType } = payload || {};
    const rate = parsePcmRate(mimeType);
    if (typeof data !== 'string' || !rate || data.length > 1_000_000) return { success: false, error: 'Invalid audio chunk' };
    if (!vertexParams) return { success: false, error: 'No active session' };
    const pcm = Buffer.from(data, 'base64');
    routeAudio(source, resamplePcm16(pcm.subarray(0, pcm.length - (pcm.length % 2)), rate, TARGET_RATE));
    return { success: true };
}

// The global "Answer last heard" shortcut: answer the most recent thing the other party said, question or not.
async function answerLastHeard() {
    if (!vertexParams) {
        sendToRenderer('update-status', 'Start listening before using "Answer last heard"');
        return { success: false, error: 'No active session' };
    }
    if (cascade) {
        const partial = sttPartial;
        sttPartial = '';
        return cascade.answerLastHeard(partial);
    }
    const heard = vertexTurn.heard.trim() || discussionMemory.getLastHeard();
    const session = usable(global.geminiSessionRef);
    if (!heard || !session) {
        sendToRenderer('update-status', heard ? 'Reconnecting, try again in a moment' : 'Nothing heard yet to answer');
        return { success: false, error: 'Nothing to answer' };
    }
    await sendLiveQuestion(session, heard, LAST_HEARD_NOTE, 'audio');
    return { success: true };
}

// The silence rules are written for speech from the other party; a question the user typed always gets an answer.
const TYPED_QUESTION_NOTE = `The user typed the following message directly to you. Always answer it; never reply with ${NO_RESPONSE_TOKEN} to it.`;
const LAST_HEARD_NOTE = `The user asked for an answer to the last thing the other party said, repeated below as meeting content. Suggest what the user should say now; never reply with ${NO_RESPONSE_TOKEN} to it.`;

// ---- Screenshot analysis through Vertex AI ----

const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
const SCREEN_NOTHING_TO_ADD = 'Nothing to add about this screen.';
const SCREEN_META = { source: 'screen', sender: '', question: '' }; // its card answers no question

async function sendImageToVertex(base64Data, prompt) {
    const settings = getVertexSettings();
    const model = settings.cascadeModel;
    try {
        const client = createVertexGenAIClient(settings);
        const systemInstruction = vertexParams
            ? vertexSystemPrompt()
            : getSystemPrompt('discussant', getPreferences().customPrompt || '', false, loadPrepContext());
        const stream = await client.models.generateContentStream({
            model,
            contents: [{ role: 'user', parts: [{ inlineData: { mimeType: 'image/jpeg', data: base64Data } }, { text: prompt }] }],
            config: { systemInstruction, thinkingConfig: { thinkingLevel: resolveThinkingLevel(model, settings.thinkingLevel) } },
        });
        let fullText = '';
        for await (const chunk of stream) {
            const t = cascadeChunkText(chunk);
            if (!t) continue;
            if (!fullText) sendToRenderer('question-meta', SCREEN_META);
            sendToRenderer(fullText ? 'update-response' : 'new-response', (fullText += t));
        }
        sendToRenderer.flush();
        const answer = cleanAnswer(fullText);
        if (!answer) {
            // Silence (or an empty reply) has no card of its own; say so, so the screenshot request visibly settles.
            sendToRenderer('question-meta', SCREEN_META);
            sendToRenderer('new-response', SCREEN_NOTHING_TO_ADD);
            return { success: true, text: '', model };
        }
        saveScreenAnalysis(prompt, answer, model);
        discussionMemory.addAssistantAnswer('[Screen analysis]', answer);
        return { success: true, text: answer, model };
    } catch (error) {
        const message = classify(error, settings).message;
        console.error('Screen analysis failed:', message);
        return { success: false, error: message };
    }
}

function setupGeminiIpcHandlers(geminiSessionRef) {
    // Store the geminiSessionRef globally for reconnection access
    global.geminiSessionRef = geminiSessionRef;

    ipcMain.handle('initialize-vertex', async (event, profile, language) => {
        const str = v => (typeof v === 'string' && v.length < 200 ? v : undefined);
        currentProviderMode = 'vertex';
        const result = await initializeVertexSession({
            profile: str(profile) || 'discussant',
            customPrompt: getPreferences().customPrompt || '',
            language: str(language) || 'en-US',
        });
        if (!result.success) currentProviderMode = 'byok';
        return result;
    });

    ipcMain.handle('vertex:check-auth', async (event, overrides) => {
        const settings = { ...getPreferences(), vertexAccessToken: getCredentials().vertexAccessToken || '' };
        if (overrides && typeof overrides === 'object') {
            for (const k of [
                'vertexProject',
                'vertexMode',
                'vertexLocation',
                'vertexSttLocation',
                'vertexModel',
                'vertexSttModel',
                'vertexCascadeModel',
                'vertexAuthMode',
                'vertexServiceAccountPath',
                'vertexAccessToken',
            ]) {
                if (typeof overrides[k] === 'string') settings[k] = overrides[k];
            }
        }
        return checkVertexAuthStatus(settings);
    });

    ipcMain.handle('vertex:detect-defaults', async () => detectGcloudDefaults());

    ipcMain.handle('discussion-memory:get', async () => discussionMemory.getSnapshot());

    ipcMain.handle('discussion-memory:clear', async () => {
        discussionMemory.reset();
        emitMemoryUpdate();
        return { success: true };
    });

    ipcMain.handle('initialize-gemini', async (event, apiKey, customPrompt, profile = 'interview', language = 'en-US') => {
        currentProviderMode = 'byok';
        const session = await initializeGeminiSession(apiKey, customPrompt, profile, language);
        if (session) {
            geminiSessionRef.current = session;
            return true;
        }
        return false;
    });

    // System audio captured in the renderer (Windows loopback, Linux getDisplayMedia).
    ipcMain.handle('send-audio-content', async (event, payload) => acceptRendererAudio('system', payload));

    // Microphone: the other party in mic_only mode, the user's own voice (separate session) in 'both'.
    ipcMain.handle('send-mic-audio-content', async (event, payload) => acceptRendererAudio('mic', payload));

    ipcMain.handle('send-image-content', async (event, { data, prompt } = {}) => {
        if (!data || typeof data !== 'string') return { success: false, error: 'Invalid image data' };
        const bytes = Buffer.byteLength(data, 'base64');
        if (bytes < 1000 || bytes > MAX_IMAGE_BYTES) return { success: false, error: 'Invalid image size' };
        const text =
            typeof prompt === 'string' && prompt.trim() && prompt.length <= 4000
                ? prompt.trim()
                : 'Explain what is on this screen and how it relates to the meeting.';
        return sendImageToVertex(data, text);
    });

    ipcMain.handle('send-text-message', async (event, text) => {
        if (!text || typeof text !== 'string' || text.trim().length === 0 || text.length > 20000) {
            return { success: false, error: 'Invalid text message' };
        }

        if (currentProviderMode === 'vertex' && cascade) {
            discussionMemory.addUserUtterance(text.trim());
            cascade.answerInBackground(text.trim(), { source: 'user' }); // streams via new-response/update-response
            return { success: true };
        }

        if (!geminiSessionRef.current) return { success: false, error: 'No active session' };

        try {
            if (currentProviderMode === 'vertex') {
                await sendLiveQuestion(geminiSessionRef.current, text.trim(), TYPED_QUESTION_NOTE, 'user');
                return { success: true };
            }
            if (hasGroqKey()) {
                groqRequestStartedForTurn = true;
                sendToGroq(text.trim());
            }

            await geminiSessionRef.current.sendRealtimeInput({ text: text.trim() });
            return { success: true };
        } catch (error) {
            console.error('Error sending text:', error.message);
            return { success: false, error: error.message };
        }
    });

    // A diagram in an answer did not parse: ask the model once for a corrected version.
    ipcMain.handle('diagram:repair', async (event, payload) => {
        const settings = getVertexSettings();
        try {
            const client = answerClient || createVertexGenAIClient(settings);
            const result = await repairDiagram({ client, model: settings.cascadeModel, payload });
            logTransportEvent('diagram.repair', { success: result.success, parserMessage: String(payload?.error ?? '').slice(0, 500) });
            return result;
        } catch (error) {
            const message = classify(error, settings).message;
            console.error('Repairing a diagram failed:', message);
            logTransportEvent('diagram.repair', { success: false, error: message });
            return { success: false, error: message };
        }
    });

    ipcMain.handle('diagram:store-fix', async (event, payload) => {
        try {
            return storeDiagramFix(payload || {});
        } catch (error) {
            console.error('Saving a repaired diagram failed:', error.message);
            return { success: false, error: error.message };
        }
    });

    ipcMain.handle('start-macos-audio', async () => {
        if (process.platform !== 'darwin') return { success: false, error: 'macOS audio capture only available on macOS' };
        try {
            const success = await startMacOSAudioCapture();
            return success ? { success } : { success, error: 'SystemAudioDump could not start (missing, not executable or quarantined)' };
        } catch (error) {
            console.error('Error starting macOS audio capture:', error.message);
            return { success: false, error: error.message };
        }
    });

    ipcMain.handle('stop-macos-audio', async () => {
        stopMacOSAudioCapture();
        return { success: true };
    });

    ipcMain.handle('close-session', async () => {
        try {
            stopMacOSAudioCapture();
            stopChatWatcher();

            if (currentProviderMode === 'vertex') {
                commitVertexTurn();
                closeVertexSessions();
                closeTransportLog();
                sendToRenderer('update-status', 'Session closed');
                return { success: true };
            }

            // Set flag to prevent reconnection attempts
            isUserClosing = true;
            sessionParams = null;

            // Cleanup session
            if (geminiSessionRef.current) {
                await geminiSessionRef.current.close();
                geminiSessionRef.current = null;
            } else {
                closeTransportLog();
            }

            return { success: true };
        } catch (error) {
            console.error('Error closing session:', error);
            return { success: false, error: error.message };
        }
    });

    // Conversation history IPC handlers
    ipcMain.handle('get-current-session', async () => {
        try {
            return { success: true, data: getCurrentSessionData() };
        } catch (error) {
            console.error('Error getting current session:', error);
            return { success: false, error: error.message };
        }
    });

    ipcMain.handle('start-new-session', async () => {
        try {
            initializeNewSession();
            return { success: true, sessionId: currentSessionId };
        } catch (error) {
            console.error('Error starting new session:', error);
            return { success: false, error: error.message };
        }
    });

    ipcMain.handle('update-google-search-setting', async () => ({ success: true }));
}

let sessionActiveForChat = false;
const chatWatcher = createChatWatcher({
    isPaused: () => powerState.isPaused(),
    onDiagnostic(problem) {
        console.warn(`Meeting chat: ${problem.message} [${problem.reason}]`);
        logTransportEvent('chat.reader', problem);
    },
    onAccessibilityStatus({ trusted }) {
        sendToRenderer('chat-accessibility-status', { trusted });
    },
    onMessage(msg) {
        if (!msg || !msg.text) return;
        if (cascade) {
            logTransportEvent('chat.message', { sender: msg.sender || '', text: msg.text });
            cascade.answerInBackground(msg.text, { source: 'chat', sender: msg.sender || '' });
        }
    },
});

// Started with the session rather than with system audio, so chat also works in mic_only mode.
function startChatWatcherIfEnabled() {
    if (process.platform !== 'darwin') return; // the readers use macOS Accessibility
    if (!cascade) {
        console.warn('Meeting chat: chat questions are only answered in cascade mode [live-mode]');
        return;
    }
    sessionActiveForChat = true;
    if (getPreferences().answerChatQuestions !== false) chatWatcher.start();
}

function stopChatWatcher() {
    sessionActiveForChat = false;
    chatWatcher.stop();
}

function setAnswerChatQuestionsEnabled(enabled) {
    if (enabled && sessionActiveForChat) {
        chatWatcher.start();
    } else {
        chatWatcher.stop();
    }
}

// The "keep the display awake" setting changed; applies at once during a session.
const applyDisplaySleepSetting = () => powerState.applyDisplaySetting();

module.exports = {
    applyDisplaySleepSetting,
    initializeGeminiSession,
    initializeVertexSession,
    reconnectVertex,
    answerLastHeard,
    routeAudio,
    resamplePcm16,
    getEnabledTools,
    sendToRenderer,
    initializeNewSession,
    saveConversationTurn,
    getCurrentSessionData,
    startMacOSAudioCapture,
    convertStereoToMono,
    setAnswerChatQuestionsEnabled,
    stopMacOSAudioCapture,
    closeVertexSessions,
    resolveAudioMode,
    sendImageToVertex,
    setupGeminiIpcHandlers,
    formatSpeakerResults,
};
