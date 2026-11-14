# How Cluely works, and how Saathi maps to it

Cluely has no Linux build. This documents what was learned from its Windows desktop app and its public
pages, and how each part maps to Saathi. **The goal was behaviour, not code:** no Cluely code, prompts,
assets or branding are in Saathi. Everything here was written from scratch.

## Sources

| Source | What it gave |
| --- | --- |
| cluely.com, /pricing, /download, support.cluely.com (Oct 2026) | Feature list, UI wording, shortcuts, plans |
| `https://api.v2.cluely.com/desktop-download/win/latest.exe` → `Cluely Setup 2.0.198.exe` (228,906,712 bytes, SHA-256 `e5462b95…bfe27`) | The desktop app (NSIS → `resources/app.asar`), analysed in a throwaway folder and deleted |
| Hacktron, "Turning Cluely Into Malware" (Feb 2026) | Electron + React + react-markdown, `@deepgram/sdk`, an older IPC layout |

**Tool note:** the plan was to use REA (morluto/rea), as for Bolo, but this session's permission policy blocked
running `npx rea-agents` (it runs downloaded code). The same static reading was done with `asar extract`
and grep. Only strings, schemas and the module layout were read.

## What the app is

`cluely-v2` 2.0.198. An Electron main process (`dist-electron/main.js`, 544 KB, built with Vite/rolldown,
source regions kept) plus a **remote** renderer: windows load `https://renderer.v2.cluely.com`. The API is
`https://api.v2.cluely.com`. Auth is Clerk, analytics PostHog, billing RevenueCat.

Main-process modules: `auto-update`, `deep-link`, `dock`, `ipc`, `lifecycle`, `login`, `menu`,
`native-audio`, `permissions`, `screenshot`, `session`, `shortcuts`, `state`, `tray`, `v1-migration`.

### Windows

| Window | Size | Notes | Saathi |
| --- | --- | --- | --- |
| Control (the "pill") | 163 × 50 | frameless, transparent, always on top, `type: panel`, skipTaskbar, content-protected | `control.html`, 340 × 56 (has Listen/timer/Ask/dashboard/hide) |
| Chat | 540 wide, height set by the page | sits under the pill, content-protected | `chat.html`, 580 wide, grows with its content up to 640 px |
| Dashboard | 1050 × 700 | sessions, notes, modes, settings | `dashboard.html`, 1100 × 720 |
| Auth, Onboarding, MeetingNotification | | | not needed (no account, no calendar) |

### Shared state (persisted as `shared-state.json`, validated with zod)

`isInvisible`, `isAmbientEnabled`, `hideChatHidesControlWindow`, `screenUse: "off" | "required"`,
`smartMode`, `shortcuts{…}`, `theme`, plus live state (`session`, `showChat`, `meHasVoiceActivity`,
`themHasVoiceActivity`, `isCapturingScreenshot`…). Saathi keeps the same idea in `settings.json`
(`screenUse`, `smartMode`, `shortcuts`, …) and broadcasts one state object to every window.

### Default shortcuts (from the zod defaults)

| Action | Cluely default | Saathi |
| --- | --- | --- |
| toggleVisibility | Ctrl+\ | same, in Saathi windows; **Super+\\** everywhere on GNOME |
| ask (send / Assist) | Ctrl+Enter | same; **Super+Enter** everywhere on GNOME |
| clear | Ctrl+R | same |
| toggleSession | Ctrl+Shift+\ | same; **Super+Shift+\\** on GNOME |
| move up/down/left/right | Ctrl+Arrows (80 px steps) | same, 80 px |
| scroll up/down | Ctrl+Shift+Up/Down (240 px) | same, 240 px |

Cluely registers `ask`/`clear`/`scroll` only while the chat is open and a session (or ambient mode) is on.
Wayland has no global key grabs (and Ubuntu's GNOME has no GlobalShortcuts portal), so Saathi adds
GNOME custom shortcuts that run `saathi --assist` etc. They use Super so Ctrl+Enter and Ctrl+\ keep working in other apps.

### Audio

* **Me:** the microphone through `sox` (`node-record-lpcm16`, 48 kHz mono WAV).
* **Them:** on macOS a bundled `audiotee` binary (system audio tap, 50 ms chunks); on Windows the renderer's
  `getDisplayMedia` with `audio: "loopback"`.
* Chunks go to the renderer as `chat-audio-data {role, chunk}`. The renderer runs **Silero VAD**
  (`@ricky0123/vad-web` + onnxruntime-web; positive 0.3, negative 0.25, min speech 400 ms,
  pre-pad 300 ms), then streams to the server for transcription.
* A session ends itself after **10 minutes** with no new transcript or messages.

**Saathi:** `pw-record` (PipeWire) or `parec` (PulseAudio) at 16 kHz. "Them" is the default speaker's
**monitor** (`stream.capture.sink=true`), which hears Zoom, Meet, Teams or a browser tab without joining the call.
An energy VAD with an adaptive noise floor uses the same timings (400 ms minimum, 300 ms lead-in,
700 ms hang, cut at the quietest point after 14 s). Each utterance goes to Groq `whisper-large-v3-turbo`.
Saathi also removes Whisper's known silence hallucinations and the microphone echo of the other person. Same 10-minute auto-end.

### Screenshots

`desktopCapturer.getSources({types:['screen']})` on the display under the chat window, scaled so the long
side is at most **1920 px**, PNG, 3 retries. Cluely's own windows are left out of the capture by content protection.
**Saathi:** on GNOME (X11 or Wayland) a helper owns the `org.gnome.Screenshot` bus name and calls
`org.gnome.Shell.Screenshot`: silent, no dialog. It falls back to `grim` (wlroots) and then to `desktopCapturer` (X11).
Same 1920 px limit. Saathi's windows are made transparent for the ~120 ms of the capture.

### Quick actions (renderer `chat-*.js`)

`Assist` (with or without a screen), `What should I say?`, `Follow-up questions`, `Recap`, plus the input
"Ask about your screen or conversation, or ⌘↵ for Assist". Saathi has the same four actions with its own prompt wording (`src/main/prompts.js`).

### AI backend

The renderer uses assistant-ui's cloud client: `POST /v1/runs/stream` (Vercel AI data stream) with
`/threads`. Models are chosen server-side ("Smart" = reasoning models + web search, per the help centre).
**Saathi** calls any OpenAI-compatible API directly from the main process:
Groq `openai/gpt-oss-120b` (answers, notes; `reasoning_effort` low, or high in Smart mode) and
`qwen/qwen3.8-27b` (vision, for screen questions). Both are on Groq's free tier.

### What Saathi does not copy

* **Invisibility to screen share.** On Linux no app can hide a window from a PipeWire/X11 screen capture
  (Electron's `setContentProtection` is a no-op there). Saathi says so in Help. Sharing a single window instead
  of the whole screen keeps it out of the share.
* Accounts, cloud sync, calendar integration, mobile app, billing.
