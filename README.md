# Saathi

A real-time AI meeting copilot for Linux: a small floating pill that listens to your meeting, reads your
screen when you ask, and tells you what to say. Notes are written when you stop. It does what Cluely does, but it runs on
Linux, it's free (Groq's free tier), and your sessions stay on your computer.

![Saathi answering a question on screen](docs/images/3-screen-answer.png)

**Demo video:** [`docs/demo/saathi-demo.mp4`](docs/demo/saathi-demo.mp4) (70 s, with sound). It shows a mock interview call:
live transcript, *What should I say?*, Assist, a screen question, then the notes. It was recorded from the real app
with real AI answers by `tests/demo/record.sh`.

## What it does

* **Live transcript** of both sides: **Me** (your microphone) and **Them** (whatever your computer plays,
  so Zoom, Google Meet, Teams, Slack huddles and browser calls all work). Saathi never joins the call.
* **One-click help**: *Assist*, *What should I say?*, *Follow-up questions*, *Recap*, or type any question.
* **Screen context**: each question can include a screenshot, so Saathi can solve the coding problem, maths question,
  multiple-choice question or email in front of you. Toggle it with the monitor icon.
* **Smart mode** for deeper reasoning on code and hard problems.
* **Modes**: your own instructions plus files (resume, pitch deck, product notes as PDF, DOCX, TXT or MD)
  that ground every answer. Built in: General, Job interview, Sales call, Lecture / study.
* **Notes after every session**: summary, key points, action items, questions, follow-up email. Plus
  "Ask your meetings" across your past sessions.
* Maths (KaTeX), code blocks with copy buttons, keyboard-only use.

## Install and run

Needs Node 20+ (for `npm`), PipeWire (`pw-record`, standard on Ubuntu 22.10+) or PulseAudio (`parec`), and
`pdftotext` for PDF files (`sudo apt install poppler-utils`).

```bash
cd saathi
npm ci            # first time only
./install.sh      # adds the `saathi` command and an app-menu entry
saathi            # or open "Saathi" from the app menu
```

On first start, open **Settings** and paste a free Groq key from <https://console.groq.com/keys>.
(If Bolo is set up on this computer, Saathi uses Bolo's Groq key automatically.) Then press **Listen** on the pill.

Uninstall: `./install.sh --uninstall`. Your sessions are in `~/.config/Saathi`.

## Shortcuts

| Keys | Where | Action |
| --- | --- | --- |
| Ctrl+Enter | Saathi windows (everywhere on X11) | Send what you typed, or Assist when the box is empty |
| Ctrl+\ | ″ | Show / hide Saathi |
| Ctrl+Shift+\ | ″ | Start / stop listening |
| Ctrl+R | ″ | Clear answers |
| Ctrl+Arrows / Ctrl+Shift+Up/Down | ″ | Move the overlay / scroll the answer |
| Super+Enter | everywhere (GNOME, after "Add GNOME shortcuts" in Settings) | Assist |
| Super+Shift+Enter | ″ | What should I say? |
| Super+\ | ″ | Show / hide |
| Super+Shift+\ | ″ | Start / stop listening |

The same commands work from a terminal: `saathi --assist | --say | --followup | --recap | --toggle | --session | --dashboard | --quit`.

## Good to know

* **Use headphones** in calls. Without them your microphone also hears the other person; Saathi removes most of that echo, not all.
* **Screen sharing:** on Linux no app can hide its window from a screen share. If you share your entire screen, people will see Saathi.
  Share a single window or tab instead.
* **Privacy:** audio clips (only while listening) and screenshots (only when you ask) go to the AI provider you chose. Nothing else leaves your computer.
  You can switch to OpenAI or any OpenAI-compatible server (Ollama, LM Studio, OpenRouter) in Settings.
* **Groq free-tier limits:** screen questions use the vision model, at about 3,000 tokens each. That allows about 2 per minute
  and about 60 per day (200,000 tokens per day). Questions without a screenshot have much higher limits. When a limit is hit, Saathi shows Groq's message
  with the wait time. Turn screen context off (the monitor icon) when you don't need it.
* Know the rules where you use it: many employers and exams forbid undisclosed AI help, and some places require consent before recording a call.

## How it works

```
mic ──pw-record──┐                                 ┌─> transcript (Me / Them) ─┐
                 ├─> VAD (utterances) ─> Whisper ──┤                           ├─> prompt ─> gpt-oss-120b / qwen3.8 (vision) ─> answer
speaker monitor ─┘   (Groq whisper-large-v3-turbo) └─> echo + hallucination filter      ↑
                                                         screenshot (GNOME Shell) ─────┘ + mode instructions & files
```

* `src/main/` main process: `main.js` (windows, session, IPC), `audio.js`, `vad.js`, `transcriber.js`,
  `ai.js` (OpenAI-compatible streaming), `prompts.js`, `screenshot.js`, `gnome.js`, `settings.js`, `store.js`
* `src/renderer/` the pill (`control`), the answer panel (`chat`) and the `dashboard`
* `docs/REVERSE-ENGINEERING.md` what was learned from Cluely 2.0.198 and how each part maps to Saathi
* `docs/TESTING.md` how it was tested

## Tests

```bash
npm test                                   # 22 unit tests
tests/run_isolated.sh tests/e2e/app.spec.js  # 9 end-to-end tests in an invisible GNOME session (real Groq API)
tests/integration/real_audio.sh            # real PipeWire capture via a temporary virtual speaker
```

## License

MIT
