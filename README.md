# Whitsun

Whitsun (formerly Discussant) is a desktop assistant for live meetings. It listens to the other party, detects the questions and challenges they raise, and streams a short, scannable answer into a small overlay that only you see. Answers come from Google Vertex AI and stay consistent with everything said earlier in the meeting and with the material you prepared beforehand.

Whitsun is a fork of [Cheating Daddy](https://github.com/sohzm/cheating-daddy) by sohzm and is released under the same GPL-3.0 license.

## What it does

- **Real-time meeting Q&A.** System audio from the call (Zoom, Teams, Meet or any app that plays sound) is captured by `SystemAudioDump` and streamed as 16 kHz 16-bit PCM to Vertex AI. When the other party asks something, Whitsun shows what they said and a direct answer first, with a few supporting points when they help.
- **Two Vertex AI modes**, chosen under AI Settings → Vertex AI → Mode:

    |                | Frontier Cascade (default)                                                                                                                                                                                                                                                                                                                                                                                                                                                | Native Live                                                                                                    |
    | -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
    | How it works   | Stage 1: `gemini-transcribe-live-1` (or `gemini-3.5-transcribe-live`) transcribes the other party live over the Gemini Live API, with automatic language detection and session resumption. Stage 2: each finished turn that is a question, a challenge or a longer statement (joined across a ~700 ms end-of-turn pause) goes to `gemini-helium` via `generateContentStream`, together with the system prompt, your preparation material and the full meeting transcript. | One native-audio Live session (`gemini-3.8-live` or `gemini-live-2.5-flash-native-audio`) listens and answers. |
    | Answer model   | `gemini-helium` (1M context), `gemini-4-hydrogen` or `gemini-4-neon`                                                                                                                                                                                                                                                                                                                                                                                                      | the Live model                                                                                                 |
    | Thinking level | `MINIMAL` by default for Helium, `LOW` for Hydrogen/Neon; `MINIMAL`–`XHIGH` selectable; questions about maths use at least `MEDIUM`                                                                                                                                                                                                                                                                                                                                       | n/a                                                                                                            |
    | Regions        | Answer model: `global` (default) or `us`; Helium is not served from `eu`. Transcription: `us-central1` (default), `us` or `eu`.                                                                                                                                                                                                                                                                                                                                           | Live location: `us-central1` (default), `us` or `eu`                                                           |

    A new question that arrives while an answer is still streaming replaces the old answer once its own answer has text; the old one is kept in the history as interrupted. Short check-ins ("Can you hear us okay?") and remarks that need no answer leave the running answer alone. Typed questions in the overlay go to the same answer model with the same context.

- **Running discussion memory.** Whitsun keeps a structured record of the meeting: what the other party said, the questions detected and the answers given. Live sessions time out and sockets drop; on reconnect, a compact summary of earlier discussion plus the most recent turns is injected into the new session so the conversation continues without losing context. The overlay shows how many turns are in memory, and memory can be cleared from the overlay.
- **Pre-meeting preparation.** Upload preparatory files (agenda, briefing notes, product facts) on the home screen before you start. Their content is added to the session instructions so answers are grounded in your material. Two optional kinds of material get special treatment:
    - **Checked formulas:** a file with "formula" in its name (for example `formulas.md`) is used as your checked formula sheet; the model prefers it over its own memory.
    - **My facts:** a short list of facts about you, used first for questions about your experience. It is copied word for word from lines under a "My facts" heading, first-person statements in your own papers (the Prep Brief, or a file such as `cv.pdf`, `notes.md` or `cv_hasse.pdf`; never `anna_cv.pdf` or an interviewer's profile), and your own turns in loaded transcripts (speaker label Hasse, Me, User or Candidate). The app's own history exports are left out, because they hold suggestions rather than things you said.
- **Overlay built for glancing.** A status bar with live indicator, active model and memory counter; the latest detected question; the streaming answer in high-contrast type; copy, previous/next, jump-to-latest and reset-memory buttons. Each answer starts at the top with its headline pinned, and streaming never scrolls it away.
- **Audio you can trust.** A small meter shows the input level. If no audio arrives, the status turns into a red "No audio" and the macOS audio helper is restarted automatically. Up to about 30 seconds of audio is kept while the connection is replaced, and planned reconnects wait for a pause in speech.

Bring-your-own-key (Gemini / Groq) and fully local (llama.cpp + whisper.cpp) modes inherited from upstream remain available under AI Settings.

## Setup on macOS

Requirements: Node.js 20 or newer, npm, and the [Google Cloud CLI](https://cloud.google.com/sdk/docs/install) with access to a GCP project where the Vertex AI API is enabled.

1. Sign in for Application Default Credentials and pick your project:

    ```sh
    gcloud auth application-default login
    gcloud config set project YOUR_PROJECT_ID
    gcloud services enable aiplatform.googleapis.com
    ```

2. Install and start the app:

    ```sh
    npm install
    npm start
    ```

3. Grant permissions when macOS asks, or add them in **System Settings → Privacy & Security**:
    - **Screen & System Audio Recording** for Whitsun (or for your terminal when running with `npm start`). System audio capture uses the bundled `SystemAudioDump` helper and needs this permission.
    - **Microphone**, only if you switch the audio mode to include your own voice.

    Restart the app after granting permissions.

4. Open **AI Settings**, keep **Vertex AI (Recommended)** selected, press **Auto-detect from gcloud** to fill the project ID, and press **Check Connection / Auth**. A green dot means Whitsun can reach Vertex AI.

5. On the home screen, add any preparation files, then press **Start Listening**.

### Meeting chat

On macOS, Whitsun also answers questions typed into Google Meet and Microsoft Teams chat (Settings → **Answer chat questions**). It reads the chat through Accessibility, so add Whitsun (or your terminal) under **Privacy & Security → Accessibility**. If the page is not accessible, it falls back to reading the window with OCR, which needs Screen Recording permission. Keep the chat panel open and the meeting as the selected tab.

If chat questions are not picked up, build the reader and let it report what it sees in one scan:

```sh
npm run build:chat-reader
./src/assets/MeetingChatReader --self-test
```

The report contains the chat text it read. While a session runs, the app log says why nothing was read (`Meeting chat: ... [reason]`).

### Screen lock and sleep

macOS stops system audio capture when the display sleeps or the screen is locked. Whitsun keeps the display awake during a session (Settings → **Keep the display awake while listening**, on by default). If you lock the screen, the status shows "Paused, screen locked", and capture starts again after the unlock.

### Other authentication modes

AI Settings supports three Vertex AI auth modes:

- `adc` (default): Application Default Credentials from `gcloud auth application-default login`.
- `service_account`: a path to a service-account JSON key file. The file stays where it is; only the path is stored.
- `access_token`: a short-lived OAuth2 token, for example from `gcloud auth print-access-token`. It expires after about an hour.

Whitsun never displays stored tokens or key contents in the UI.

## Keyboard shortcuts

| Action                        | macOS                              |
| ----------------------------- | ---------------------------------- |
| Show / hide overlay           | `Cmd+\`                            |
| Toggle click-through          | `Cmd+M`                            |
| Start session / ask next step | `Cmd+Enter`                        |
| Previous / next answer        | `Cmd+[` / `Cmd+]`                  |
| Scroll answer up / down       | `Cmd+Shift+Up` / `Cmd+Shift+Down`  |
| Answer the last thing heard   | `Cmd+Shift+Enter` (works globally) |
| Move window                   | `Alt+Arrow keys`                   |

Shortcuts can be changed in Settings.

## Development

```sh
npm install
npm start          # run in development
npm test           # unit tests (node --test)
npm run package    # build out/Whitsun-darwin-arm64/Whitsun.app
npm run make       # build installers with Electron Forge
npx prettier --write .
```

See `AGENTS.md` for code conventions.

## License and attribution

Whitsun is free software licensed under the GNU General Public License v3.0. See [LICENSE](LICENSE) for the full text.

Whitsun is derived from [Cheating Daddy](https://github.com/sohzm/cheating-daddy), created by sohzm and its contributors, also licensed under GPL-3.0. The original copyright and authorship of that code are retained. Changes made in this fork (Vertex AI cascade and Live integration, discussion memory, preparation materials and the rebranded UI) are distributed under the same license.
