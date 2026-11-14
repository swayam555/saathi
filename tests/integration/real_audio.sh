#!/bin/bash
# Real-device check of the capture path on this machine's PipeWire, without using the speakers:
# a temporary virtual sink plays the interview recording; Saathi's own Capture('them')
# records that sink's monitor, then VAD + Groq Whisper transcribe it. Also checks that the
# default microphone and default speaker monitor deliver audio (2 s each, nothing stored).
set -u
HERE="$(cd "$(dirname "$(readlink -f "$0")")/../.." && pwd)"
SINK=saathi-test-sink
pw-cli create-node adapter "{ factory.name=support.null-audio-sink node.name=$SINK media.class=Audio/Sink audio.position=[FL FR] object.linger=true }" >/dev/null
sleep 1
ID=$(pw-cli ls Node | awk '/^\tid /{id=$2} /node.name = "'$SINK'"/{print id}' | tr -d ,)
[ -n "$ID" ] || { echo "could not create the virtual sink"; exit 1; }
trap 'pw-cli destroy $ID >/dev/null 2>&1' EXIT
cd "$HERE"
SAATHI_SYSTEM_TARGET=$SINK node -e '
const { Capture } = require("./src/main/audio");
const { Segmenter } = require("./src/main/vad");
const { Transcriber } = require("./src/main/transcriber");
const { AiClient } = require("./src/main/ai");
const fs = require("fs"), os = require("os"), path = require("path");
const key = fs.readFileSync(path.join(os.homedir(), ".config/bolo/groq.key"), "utf8").trim();
const ai = new AiClient(() => ({ baseUrl: "https://api.groq.com/openai/v1", key }));
const t = new Transcriber({ ai, getSettings: () => ({ transcribeModel: "whisper-large-v3-turbo", language: "en" }) });
const seg = new Segmenter(); const cap = new Capture("them"); let bytes = 0;
seg.on("segment", (s) => t.add("them", s));
t.on("line", (l) => console.log("LINE", l.text));
cap.on("data", (b) => { bytes += b.length; seg.push(b); });
cap.on("error", (e) => console.log("ERR", e.message));
cap.start();
setTimeout(() => require("child_process").spawn("pw-play", ["--target", "'$SINK'", "tests/fixtures/interview_them.wav"]), 800);
setTimeout(() => { cap.stop(); seg.flush(); t.once("idle", () => { console.log("captured bytes", bytes); process.exit(0); }); if (t.idle()) { console.log("captured bytes", bytes); process.exit(0); } }, 25500);
'
echo "--- default devices (2 s each)"
node -e '
const { Capture } = require("./src/main/audio");
const { frameDb } = require("./src/main/vad");
for (const role of ["me", "them"]) {
  const c = new Capture(role); let n = 0; let peak = -120;
  c.on("data", (b) => { n += b.length; const a = new Int16Array(b.buffer, b.byteOffset, b.length >> 1); peak = Math.max(peak, frameDb(a)); });
  c.on("error", (e) => console.log(role, "ERR", e.message));
  c.start(); setTimeout(() => { c.stop(); console.log(role, "bytes", n, "(expect ~64000)", "loudest chunk", peak.toFixed(1), "dBFS"); }, 2000);
}'
