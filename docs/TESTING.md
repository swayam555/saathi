# Testing

All automated tests that open windows run in an **invisible GNOME session** (`tests/run_isolated.sh`:
`gnome-shell --headless` with its own D-Bus, runtime folder, virtual keyboard and a throwaway dconf
profile). Nothing appears on your screen and your desktop settings are never written.

| Suite | Command | What it proves |
| --- | --- | --- |
| Unit (22) | `npm test` | VAD (utterances, lead-in, short blips, loud fan, long-monologue split), WAV header, Whisper hallucination filter, speaker echo removal, in-order results, no retry on a bad key, SSE parsing, `<think>` stripping, request parameters, prompt assembly, notes parsing, settings validation and 0600 key file, store (modes, files, sessions, path safety), shortcut matching |
| End-to-end (9) | `tests/run_isolated.sh tests/e2e/app.spec.js` | The real app with the **real Groq API**. Recorded interview audio plays as the microphone and computer audio; everything after that is the production path |
| Screenshots | `tests/run_isolated.sh tests/e2e/visual.spec.js` | Writes `docs/images/*.png` from the real app |
| Real audio devices | `tests/integration/real_audio.sh` | `pw-record` on this machine's PipeWire: a temporary virtual speaker plays the interview and Saathi's own capture transcribes it; default mic and speaker monitor deliver audio |
| Demo video | `tests/demo/record.sh [OUT.mp4]` | Records the real app (real Groq) over a mock call in the invisible session (its own PipeWire + Mutter ScreenCast), with the call audio. Checks that the screen answer is (B) 84 |
| Pipeline / models | `node tests/integration/pipeline.js FILE.wav`, `node tests/integration/models.js [shot.png]` | VAD + Whisper on a file; each model accepts Saathi's parameters (latency printed) |

## End-to-end cases

1. First run: pill on top and centred, answer panel on top, dashboard asks for a key; the key is saved (0600) and the connection test finds all models.
2. Live interview: both speakers transcribed and labelled; *What should I say?* answers the interviewer (O(log n)).
3. The second question arrives; **Ctrl+Enter** with an empty box runs Assist and answers it (hash set / sorting / Floyd).
4. Screen question: the screenshot of a multiple-choice page gives **(B) 84**, with the "Viewed screen" badge.
5. Rendering: KaTeX maths, `$20` prices untouched, code blocks with copy buttons, `<script>`/`onerror` removed.
6. Stop: the session is saved with transcript, 3 answers and AI notes; "Ask this meeting" lists both questions.
7. Modes: new mode + uploaded resume, made active; the answer names the employer and project from the resume.
8. Commands from a second launch (`--toggle`) hide and show the pill; "Add GNOME shortcuts" writes the right bindings and removes them (fake `gsettings`, since dconf cannot be written from the headless session).
9. A second meeting: action items name Priya and Rahul; "Ask your meetings" answers "Priya" and "March 3"; 2 sessions listed.

## Measured (Groq free tier, this laptop)

* Transcript line appears **0.4–0.7 s** after the speaker stops (word-perfect on the test recordings).
* First answer token: **~0.8 s** (gpt-oss-120b low effort), **~0.5–0.8 s** for screen questions (qwen3.8-27b), **~4 s** in Smart mode.

## Accuracy note

The vision model (qwen3.8-27b, no reasoning) got the multiple-choice question right only 2 times in 5 when the prompt asked for
"the option first": it guessed before it calculated. The prompt now asks for one line of working before the answer.
With that change it was right 12 times out of 12, still about 0.8 s.

## Not covered automatically

* Speaking into a real microphone in a real call. The capture path is tested on real devices, and a real call is
  for you to try. Use headphones.
* Other desktops (KDE, Sway). Their screenshot fallbacks (`grim`, `desktopCapturer`) are untested.
