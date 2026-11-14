const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { Segmenter, wavBuffer, frameDb, RATE } = require('../../src/main/vad');
const { cleanTranscript, similarity, Transcriber } = require('../../src/main/transcriber');
const { sseData, ThinkFilter, AiClient, modelParams } = require('../../src/main/ai');
const prompts = require('../../src/main/prompts');
const { Settings, sanitize, DEFAULTS } = require('../../src/main/settings');
const { Store } = require('../../src/main/store');
const { matchesAccelerator } = require('../../src/main/keys');
const { parseList } = require('../../src/main/gnome');

// ---------- audio helpers
let seed = 7;
const rand = () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff - 0.5; };
function noise(ms, amp) { const n = Math.round((RATE * ms) / 1000); const a = new Int16Array(n); for (let i = 0; i < n; i++) a[i] = Math.round(rand() * 2 * amp); return a; }
// "speech": a voiced tone with syllable-like loudness changes, plus the room noise
function speech(ms, amp = 6000, floor = 60) {
  const n = Math.round((RATE * ms) / 1000); const a = new Int16Array(n);
  for (let i = 0; i < n; i++) { const env = 0.55 + 0.45 * Math.sin((2 * Math.PI * 4 * i) / RATE); a[i] = Math.round(amp * env * Math.sin((2 * Math.PI * 180 * i) / RATE) + rand() * 2 * floor); }
  return a;
}
function cat(...parts) { const n = parts.reduce((s, p) => s + p.length, 0); const o = new Int16Array(n); let off = 0; for (const p of parts) { o.set(p, off); off += p.length; } return o; }
function feed(seg, pcm, chunk = 1234) {
  const buf = Buffer.from(pcm.buffer);
  for (let i = 0; i < buf.length; i += chunk * 2) seg.push(buf.subarray(i, Math.min(buf.length, i + chunk * 2)));
}

test('VAD finds each utterance, with lead-in, and ignores room noise', () => {
  const seg = new Segmenter();
  const out = [];
  const acts = [];
  seg.on('segment', (s) => out.push(s));
  seg.on('activity', (a) => acts.push(a));
  feed(seg, cat(noise(1500, 60), speech(1500), noise(1200, 60), speech(2000), noise(1500, 60)));
  seg.flush();
  assert.equal(out.length, 2);
  assert.ok(Math.abs(out[0].startMs - 1500) <= 400, `start ${out[0].startMs}`);
  assert.ok(out[0].startMs < 1500, 'includes lead-in before speech');
  assert.ok(Math.abs(out[1].startMs - 4200) <= 400, `start ${out[1].startMs}`);
  assert.ok(out[1].endMs - out[1].startMs >= 2000);
  assert.deepEqual(acts, [true, false, true, false]);
});

test('VAD drops blips shorter than 400 ms and stays quiet on noise alone', () => {
  const seg = new Segmenter();
  const out = [];
  seg.on('segment', (s) => out.push(s));
  feed(seg, cat(noise(3000, 300), speech(150), noise(2000, 300)));
  seg.flush();
  assert.equal(out.length, 0);
});

test('VAD adapts to a loud steady fan', () => {
  const seg = new Segmenter();
  const out = [];
  seg.on('segment', (s) => out.push(s));
  feed(seg, cat(noise(4000, 900), speech(1500, 9000, 900), noise(2000, 900)));
  seg.flush();
  assert.equal(out.length, 1);
});

test('VAD splits a long monologue at a pause without losing audio', () => {
  const seg = new Segmenter({ maxMs: 6000 });
  const out = [];
  seg.on('segment', (s) => out.push(s));
  const parts = [noise(500, 60)];
  for (let i = 0; i < 8; i++) parts.push(speech(1800), noise(250, 60)); // short pauses below the 700 ms hang time
  parts.push(noise(1500, 60));
  feed(seg, cat(...parts));
  seg.flush();
  assert.ok(out.length >= 3, `got ${out.length}`);
  for (let i = 1; i < out.length; i++) assert.ok(Math.abs(out[i].startMs - out[i - 1].endMs) <= 31, 'segments are contiguous');
  for (const s of out) assert.ok(s.endMs - s.startMs <= 6100);
});

test('wavBuffer writes a valid 16 kHz mono header', () => {
  const w = wavBuffer(new Int16Array(1600));
  assert.equal(w.toString('ascii', 0, 4), 'RIFF');
  assert.equal(w.readUInt32LE(24), 16000);
  assert.equal(w.readUInt16LE(22), 1);
  assert.equal(w.length, 44 + 3200);
  assert.ok(frameDb(new Int16Array(480)) <= -120);
});

// ---------- transcript cleaning
test('Whisper hallucinations on silence are removed, real speech is kept', () => {
  assert.equal(cleanTranscript({ text: ' Thank you.', segments: [] }, 900), '');
  assert.equal(cleanTranscript({ text: 'Thanks for watching!', segments: [] }, 1500), '');
  assert.equal(cleanTranscript({ text: 'Subtitles by the Amara.org community', segments: [] }, 5000), '');
  assert.equal(cleanTranscript({ text: 'Thank you.', segments: [] }, 4000), 'Thank you.', 'a long real "thank you" stays');
  assert.equal(cleanTranscript({ text: 'the the the the the the the the the', segments: [] }, 4000), '');
  const segs = [
    { text: ' What is binary search?', no_speech_prob: 0.01, avg_logprob: -0.2, compression_ratio: 1.1 },
    { text: ' you', no_speech_prob: 0.9, avg_logprob: -1.4, compression_ratio: 0.5 },
  ];
  assert.equal(cleanTranscript({ text: 'What is binary search? you', segments: segs }, 3000), 'What is binary search?');
});

test('similarity measures word overlap', () => {
  assert.ok(similarity('Can you walk me through your last project?', 'can you walk me through your last project') > 0.95);
  assert.ok(similarity('I led the payments migration', 'What is your notice period?') < 0.2);
});

function fakeAi(map, delays = {}) {
  return {
    calls: [],
    async transcribe({ wav, prompt }) {
      const n = wav.length;
      this.calls.push({ n, prompt });
      await new Promise((r) => setTimeout(r, delays[n] || 5));
      const v = map[n];
      if (v instanceof Error) throw v;
      return { text: v ?? '', segments: [] };
    },
  };
}
const pcmOf = (samples) => new Int16Array(samples);
const settingsStub = () => ({ transcribeModel: 'w', language: 'en' });

test('Transcriber emits lines in time order even when requests finish out of order', async () => {
  const a = 44 + 32000 * 2; const b = 44 + 16000 * 2;
  const ai = fakeAi({ [a]: 'First sentence that is long.', [b]: 'Second one.' }, { [a]: 80, [b]: 5 });
  const t = new Transcriber({ ai, getSettings: settingsStub });
  const lines = [];
  t.on('line', (l) => lines.push(l.text));
  t.add('them', { startMs: 0, endMs: 2000, pcm: pcmOf(32000) });
  t.add('them', { startMs: 2100, endMs: 3100, pcm: pcmOf(16000) });
  await new Promise((r) => t.once('idle', r));
  assert.deepEqual(lines, ['First sentence that is long.', 'Second one.']);
  assert.equal(ai.calls[1].prompt, '', 'prompt context is per speaker and starts empty');
});

test('Transcriber drops the microphone echo of the other person', async () => {
  const them = 44 + 48000 * 2; const me = 44 + 47000 * 2; const real = 44 + 20000 * 2;
  const ai = fakeAi({ [them]: 'Tell me about a time you failed.', [me]: 'tell me about a time you failed', [real]: 'Sure, at my last job I missed a deadline.' }, { [them]: 60 });
  const t = new Transcriber({ ai, getSettings: settingsStub });
  const lines = []; const retracted = [];
  t.on('line', (l) => lines.push(`${l.role}:${l.text}`));
  t.on('retract', (l) => retracted.push(l.text));
  t.add('me', { startMs: 120, endMs: 3050, pcm: pcmOf(47000) }); // echo finishes first
  t.add('them', { startMs: 0, endMs: 3000, pcm: pcmOf(48000) });
  t.add('me', { startMs: 3500, endMs: 4750, pcm: pcmOf(20000) });
  await new Promise((r) => t.once('idle', r));
  assert.deepEqual(retracted, ['tell me about a time you failed']);
  assert.ok(lines.includes('them:Tell me about a time you failed.'));
  assert.ok(lines.includes('me:Sure, at my last job I missed a deadline.'));
});

test('Transcriber reports a rejected key once and keeps going', async () => {
  const err = Object.assign(new Error('bad key'), { status: 401 });
  const n = 44 + 16000 * 2;
  const ai = fakeAi({ [n]: err });
  const t = new Transcriber({ ai, getSettings: settingsStub });
  const errors = [];
  t.on('error', (e) => errors.push(e.message));
  t.add('me', { startMs: 0, endMs: 1000, pcm: pcmOf(16000) });
  await new Promise((r) => t.once('idle', r));
  assert.deepEqual(errors, ['bad key']);
  assert.equal(ai.calls.length, 1, 'no retries on 401');
});

// ---------- AI client
async function* chunks(...parts) { for (const p of parts) yield new TextEncoder().encode(p); }

test('SSE parser handles split lines and [DONE]', async () => {
  const got = [];
  for await (const d of sseData(chunks('data: {"a":', '1}\n\nda', 'ta: [DONE]\n'))) got.push(d);
  assert.deepEqual(got, ['{"a":1}', '[DONE]']);
});

test('ThinkFilter hides <think> blocks even when split across chunks', () => {
  const f = new ThinkFilter();
  let out = '';
  for (const p of ['<thi', 'nk>secret reasoning', '</th', 'ink>\n\nThe answer', ' is **391**.']) out += f.push(p);
  out += f.end();
  assert.equal(out, 'The answer is **391**.');
  const g = new ThinkFilter();
  assert.equal(g.push('a < b and c') + g.end(), 'a < b and c');
});

test('AiClient streams deltas from an OpenAI-compatible server', async () => {
  let seen;
  const fetchImpl = async (url, opts) => {
    seen = { url, body: JSON.parse(opts.body), auth: opts.headers.Authorization };
    const body = chunks(
      `data: ${JSON.stringify({ choices: [{ delta: { content: 'Hel' } }] })}\n\n`,
      `data: ${JSON.stringify({ choices: [{ delta: { content: 'lo' } }] })}\n\ndata: [DONE]\n\n`,
    );
    return { ok: true, body };
  };
  const ai = new AiClient(() => ({ baseUrl: 'https://api.groq.com/openai/v1/', key: 'k1' }), fetchImpl);
  assert.equal(await ai.complete({ model: 'openai/gpt-oss-120b', messages: [] }), 'Hello');
  assert.equal(seen.url, 'https://api.groq.com/openai/v1/chat/completions');
  assert.equal(seen.auth, 'Bearer k1');
  assert.equal(seen.body.stream, true);
  assert.equal(seen.body.reasoning_effort, 'low');
  assert.equal(seen.body.include_reasoning, false);
});

test('AiClient turns HTTP errors into readable messages', async () => {
  const ai = new AiClient(() => ({ baseUrl: 'http://x/v1', key: '' }), async () => ({ ok: false, status: 401, text: async () => '{"error":{"message":"Invalid API Key"}}' }));
  await assert.rejects(() => ai.complete({ model: 'm', messages: [] }), /API key was rejected \(Invalid API Key\)/);
});

test('modelParams: smart mode raises reasoning effort', () => {
  assert.equal(modelParams('https://api.groq.com/openai/v1', 'openai/gpt-oss-120b', true).reasoning_effort, 'high');
  assert.deepEqual(modelParams('http://localhost:11434/v1', 'llama3', false), {});
});

// ---------- prompts
test('buildMessages includes mode, files, transcript, screenshot and the action', () => {
  const mode = { name: 'Interview', instructions: 'I am the candidate.', files: [{ name: 'resume.txt', text: 'Asha Verma, 5 years of Go' }] };
  const transcript = [{ role: 'them', text: 'What is your strongest language?', startMs: 65000 }, { role: 'me', text: 'Let me think.', startMs: 70000 }];
  const msgs = prompts.buildMessages({ mode, transcript, question: '', action: 'say', screenshot: Buffer.from('png'), elapsedMs: 72000 });
  assert.equal(msgs[0].role, 'system');
  assert.match(msgs[0].content, /I am the candidate/);
  assert.match(msgs[0].content, /Asha Verma/);
  const user = msgs.at(-1);
  assert.equal(user.content[1].type, 'image_url');
  assert.match(user.content[1].image_url.url, /^data:image\/png;base64,/);
  assert.match(user.content[0].text, /\[01:05\] Them: What is your strongest language\?/);
  assert.match(user.content[0].text, /exactly what I should say next/);
});

test('transcriptText keeps the most recent lines within the budget', () => {
  const lines = Array.from({ length: 500 }, (_, i) => ({ role: i % 2 ? 'me' : 'them', text: `line number ${i} with some words`, startMs: i * 1000 }));
  const t = prompts.transcriptText(lines, 2000);
  assert.ok(t.length <= 2100);
  assert.match(t, /line number 499/);
  assert.match(t, /^\[earlier transcript omitted\]/);
});

test('parseNotes accepts fenced JSON and fills gaps', () => {
  const n = prompts.parseNotes('```json\n{"title":"Pricing call","summary":"S","keyPoints":["a"],"actionItems":"oops"}\n```');
  assert.equal(n.title, 'Pricing call');
  assert.deepEqual(n.actionItems, []);
  assert.deepEqual(n.questions, []);
});

// ---------- settings, store, keys
test('Settings: defaults, validation, key file permissions', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'saathi-unit-'));
  try {
    process.env.SAATHI_NO_IMPORT = '1';
    delete process.env.SAATHI_API_KEY; delete process.env.GROQ_API_KEY;
    const s = new Settings(dir);
    assert.equal(s.get().screenUse, 'required');
    assert.equal(s.get().shortcuts.ask, 'CommandOrControl+Enter');
    s.patch({ screenUse: 'bogus', opacity: 9, smartMode: 'yes' });
    assert.equal(s.get().screenUse, 'required');
    assert.equal(s.get().opacity, 1);
    assert.equal(s.get().smartMode, false, 'wrong type ignored');
    assert.equal(s.apiKey().source, 'none');
    s.setApiKey('gsk_test');
    assert.equal(s.apiKey().key, 'gsk_test');
    assert.equal(fs.statSync(path.join(dir, 'api-key')).mode & 0o777, 0o600);
    assert.equal(new Settings(dir).get().opacity, 1, 'persisted');
    assert.deepEqual(sanitize(null), DEFAULTS);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); delete process.env.SAATHI_NO_IMPORT; }
});

test('Store: modes with files and sessions round-trip', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'saathi-unit-'));
  try {
    const st = new Store(dir);
    assert.ok(st.listModes().find((m) => m.id === 'interview'));
    const m = st.saveMode({ name: 'Demo', instructions: 'x' });
    st.addModeFile(m.id, '/tmp/resume.txt', 'Hello\r\nWorld');
    assert.equal(st.getMode(m.id).files[0].text, 'Hello\nWorld');
    assert.throws(() => st.addModeFile(m.id, 'empty.txt', '   '), /No readable text/);
    const s = st.createSession(m.id);
    s.transcript.push({ role: 'me', text: 'hi', startMs: 0, endMs: 500 });
    st.saveSession(s);
    assert.equal(st.listSessions()[0].lines, 1);
    assert.throws(() => st.getSession('../../etc/passwd'), /bad session id/);
    st.deleteSession(s.id);
    assert.equal(st.listSessions().length, 0);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('Accelerators match key events like Cluely\'s defaults', () => {
  assert.ok(matchesAccelerator('CommandOrControl+Enter', { key: 'Enter', control: true }));
  assert.ok(!matchesAccelerator('CommandOrControl+Enter', { key: 'Enter', control: true, shift: true }));
  assert.ok(matchesAccelerator('CommandOrControl+\\', { key: '\\', code: 'Backslash', control: true }));
  assert.ok(matchesAccelerator('CommandOrControl+Shift+\\', { key: '|', code: 'Backslash', control: true, shift: true }));
  assert.ok(matchesAccelerator('CommandOrControl+Shift+Up', { key: 'ArrowUp', control: true, shift: true }));
  assert.ok(!matchesAccelerator('CommandOrControl+R', { key: 'r' }));
});

test('GNOME keybinding list parsing', () => {
  assert.deepEqual(parseList('@as []'), []);
  assert.deepEqual(parseList("['/a/', '/b/']"), ['/a/', '/b/']);
});
