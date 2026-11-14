// Real-API check of the transcription pipeline: fixture audio -> VAD -> Groq Whisper -> lines.
//   node tests/integration/pipeline.js tests/fixtures/interview_them.wav [role]
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Segmenter } = require('../../src/main/vad');
const { Transcriber } = require('../../src/main/transcriber');
const { AiClient } = require('../../src/main/ai');

const file = process.argv[2];
const role = process.argv[3] || 'them';
const key = process.env.SAATHI_API_KEY || fs.readFileSync(path.join(os.homedir(), '.config/bolo/groq.key'), 'utf8').trim();
const ai = new AiClient(() => ({ baseUrl: 'https://api.groq.com/openai/v1', key }));
const t = new Transcriber({ ai, getSettings: () => ({ transcribeModel: 'whisper-large-v3-turbo', language: 'en' }) });
const buf = fs.readFileSync(file).subarray(44);
const seg = new Segmenter();
const t0 = Date.now();
seg.on('segment', (s) => { console.log(`segment ${s.startMs}-${s.endMs} ms`); t.add(role, s); });
t.on('line', (l) => console.log(`LINE [${(l.startMs / 1000).toFixed(1)}s] ${l.role}: ${l.text}  (+${Date.now() - t0} ms)`));
t.on('error', (e) => { console.error('ERROR', e.message); process.exitCode = 1; });
seg.push(buf);
seg.push(Buffer.alloc(16000 * 2 * 2));
seg.flush();
t.once('idle', () => console.log('done'));
