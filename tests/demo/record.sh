#!/bin/bash
# Records a demo video of the real app (real Groq API) in the invisible GNOME session.
#   tests/demo/record.sh [OUT.mp4]        (default docs/demo/saathi-demo.mp4)
# SAATHI_DEMO_SPEC picks another script; SAATHI_DEMO_ME / SAATHI_DEMO_THEM another call recording.
set -eu
HERE="$(cd "$(dirname "$(readlink -f "$0")")/../.." && pwd)"
OUT="${1:-$HERE/docs/demo/saathi-demo.mp4}"
mkdir -p "$(dirname "$OUT")"
OUT="$(readlink -f "$OUT")"
FFMPEG="${SAATHI_FFMPEG:-$(command -v ffmpeg || echo "$HOME/.local/bin/ffmpeg")}"
SPEC="${SAATHI_DEMO_SPEC:-demo.spec.js}"
ME="${SAATHI_DEMO_ME:-$HERE/tests/fixtures/interview_me.wav}"
THEM="${SAATHI_DEMO_THEM:-$HERE/tests/fixtures/interview_them.wav}"
export SAATHI_DEMO_ME="$ME" SAATHI_DEMO_THEM="$THEM"
WORK="$(mktemp -d /tmp/saathi-demo.XXXXXX)"
trap 'rm -rf "$WORK"' EXIT
# Inside the invisible session: its own PipeWire (for the screen recorder), then the scripted demo.
"$HERE/tests/run_isolated.sh" --cmd bash -c '
  pipewire >/dev/null 2>&1 & PW=$!; sleep 1; wireplumber >/dev/null 2>&1 & WP=$!; sleep 3
  /usr/bin/python3 -I "$0/tests/demo/screencast.py" "$1/screen.webm" "$1/rec-start" & REC=$!
  sleep 2
  SAATHI_DEMO_EVENTS="$1/events.json" npx playwright test -c tests/demo/playwright.config.js "$2"; rc=$?
  kill -TERM $REC; wait $REC; kill $WP $PW; exit $rc' "$HERE" "$WORK" "$SPEC" > "$WORK/run.log" 2>&1 || { tail -40 "$WORK/run.log"; exit 1; }
grep -E "passed|failed" "$WORK/run.log" || true
# Trim to the demo, and lay the call audio (both speakers) under it from the moment Listen was clicked.
read -r START LISTEN END DUR < <(/usr/bin/python3 -I -c 'import json,sys; e=json.load(open(sys.argv[1])); r=int(open(sys.argv[2]).read()); print((e["start"]-r)/1000, int(e["listen"]-e["start"]), (e["end"]-r)/1000, (e["end"]-e["start"])/1000)' "$WORK/events.json" "$WORK/rec-start")
"$FFMPEG" -hide_banner -loglevel error -y -ss "$START" -to "$END" -i "$WORK/screen.webm" \
  -i "$THEM" -i "$ME" \
  -filter_complex "[1:a]adelay=${LISTEN}:all=1[a1];[2:a]adelay=${LISTEN}:all=1[a2];[a1][a2]amix=inputs=2:normalize=0,apad=whole_dur=${DUR}[a]" \
  -map 0:v -map "[a]" -shortest -c:v libx264 -preset slow -crf 23 -pix_fmt yuv420p -movflags +faststart -c:a aac -b:a 128k "$OUT"
cp "$WORK/events.json" "${OUT%.*}.json"
echo "$OUT"
