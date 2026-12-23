# White Sun

White Sun (formerly Discussant) is a desktop assistant for live meetings. It listens to the other party, detects the questions and challenges they raise, and streams a short, scannable answer into a small overlay that only you see. Answers come from Google Vertex AI and stay consistent with everything said earlier in the meeting and with the material you prepared beforehand.

White Sun is a fork of [Cheating Daddy](https://github.com/sohzm/cheating-daddy) by sohzm and is released under the same GPL-3.0 license.

## What it does

- **Real-time meeting Q&A.** System audio from the call (Zoom, Teams, Meet or any app that plays sound) is captured by `SystemAudioDump` and streamed as 16 kHz 16-bit PCM to Vertex AI. When the other party asks something, White Sun shows what they said and a direct answer first, with a few supporting points when they help.
- **Two Vertex AI modes**, chosen under AI Settings → Vertex AI → Mode:

    |                | Frontier Cascade (default)                                                                                                                                                                                                                                                                                                                                                                                                                               | Native Live                                                                                                    |
    | -------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
    | How it works   | Stage 1: `gemini-transcribe-live-1` (or `gemini-3.5-transcribe-live`) transcribes the other party live over the Gemini Live API, with automatic language detection and session resumption. Stage 2: each finished utterance that is a question or challenge (joined across a ~700 ms end-of-turn pause) goes to `gemini-helium` via `generateContentStream`, together with the system prompt, your preparation material and the full meeting transcript. | One native-audio Live session (`gemini-3.8-live` or `gemini-live-2.5-flash-native-audio`) listens and answers. |
    | Answer model   | `gemini-helium` (1M context), `gemini-4-hydrogen` or `gemini-4-neon`                                                                                                                                                                                                                                                                                                                                                                                     | the Live model                                                                                                 |
    | Thinking level | `MINIMAL` by default for Helium, `LOW` for Hydrogen/Neon; `MINIMAL`–`XHIGH` selectable                                                                                                                                                                                                                                                                                                                                                                   | n/a                                                                                                            |
    | Regions        | Answer model: `global` (default) or `us`; Helium is not served from `eu`. Transcription: `us-central1` (default), `us` or `eu`.                                                                                                                                                                                                                                                                                                                          | Live location: `us-central1` (default), `us` or `eu`                                                           |

    A new question that arrives while an answer is still streaming cancels the old answer and starts the new one. Typed questions in the overlay go to the same answer model with the same context.

- **Running discussion memory.** White Sun keeps a structured record of the meeting: what the other party said, the questions detected and the answers given. Live sessions time out and sockets drop; on reconnect, a compact summary of earlier discussion plus the most recent turns is injected into the new session so the conversation continues without losing context. The overlay shows how many turns are in memory, and memory can be cleared from the overlay.
- **Pre-meeting preparation.** Upload preparatory files (agenda, briefing notes, product facts) on the home screen before you start. Their content is added to the session instructions so answers are grounded in your material.
- **Overlay built for glancing.** A status bar with live indicator, active model and memory counter; the latest detected question; the streaming answer in high-contrast type; copy, previous/next, jump-to-latest and reset-memory buttons. Auto-scroll follows the streaming answer and pauses when you scroll up to reread.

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
    - **Screen & System Audio Recording** for White Sun (or for your terminal when running with `npm start`). System audio capture uses the bundled `SystemAudioDump` helper and needs this permission.
    - **Microphone**, only if you switch the audio mode to include your own voice.

    Restart the app after granting permissions.

4. Open **AI Settings**, keep **Vertex AI (Recommended)** selected, press **Auto-detect from gcloud** to fill the project ID, and press **Check Connection / Auth**. A green dot means White Sun can reach Vertex AI.

5. On the home screen, add any preparation files, then press **Start Listening**.

### Other authentication modes

AI Settings supports three Vertex AI auth modes:

- `adc` (default): Application Default Credentials from `gcloud auth application-default login`.
- `service_account`: a path to a service-account JSON key file. The file stays where it is; only the path is stored.
- `access_token`: a short-lived OAuth2 token, for example from `gcloud auth print-access-token`. It expires after about an hour.

White Sun never displays stored tokens or key contents in the UI.

## Keyboard shortcuts

| Action                        | macOS                             |
| ----------------------------- | --------------------------------- |
| Show / hide overlay           | `Cmd+\`                           |
| Toggle click-through          | `Cmd+M`                           |
| Start session / ask next step | `Cmd+Enter`                       |
| Previous / next answer        | `Cmd+[` / `Cmd+]`                 |
| Scroll answer up / down       | `Cmd+Shift+Up` / `Cmd+Shift+Down` |
| Move window                   | `Alt+Arrow keys`                  |

Shortcuts can be changed in Settings.

## Development

```sh
npm install
npm start          # run in development
npm test           # unit tests (node --test)
npm run package    # build out/White Sun-darwin-arm64/White Sun.app
npm run make       # build installers with Electron Forge
npx prettier --write .
```

See `AGENTS.md` for code conventions.

## License and attribution

White Sun is free software licensed under the GNU General Public License v3.0. See [LICENSE](LICENSE) for the full text.

White Sun is derived from [Cheating Daddy](https://github.com/sohzm/cheating-daddy), created by sohzm and its contributors, also licensed under GPL-3.0. The original copyright and authorship of that code are retained. Changes made in this fork (Vertex AI cascade and Live integration, discussion memory, preparation materials and the rebranded UI) are distributed under the same license.
