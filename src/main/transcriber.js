// Turns VAD utterances into transcript lines: one Whisper request per utterance, results
// kept in time order, with the known Whisper failure modes filtered out.
const { EventEmitter } = require('node:events');
const { wavBuffer } = require('./vad');

// Phrases Whisper is known to invent on silence, music or noise (from its subtitle data).
const HALLUCINATIONS = [
  'thank you', 'thank you.', 'thanks for watching', 'thanks for watching!', 'thank you for watching',
  'please subscribe', 'like and subscribe', 'subtitles by the amara.org community', 'you', 'bye', 'bye.',
  'okay.', 'so', '.', 'uh', 'um', 'hmm', 'mm', 'ugh',
];
const HALLU_SET = new Set(HALLUCINATIONS.map((h) => h.replace(/[.!?,]/g, '').trim()));

function normalize(text) {
  return text.toLowerCase().replace(/[^\p{L}\p{N}\s']/gu, ' ').replace(/\s+/g, ' ').trim();
}

// Keeps segments Whisper itself believes are speech.
function cleanTranscript({ text, segments }, durationMs) {
  let kept = text;
  if (segments.length) {
    const good = segments.filter((s) => !(s.no_speech_prob > 0.6 && s.avg_logprob < -0.7) && !(s.compression_ratio > 2.6));
    kept = good.map((s) => s.text).join('').trim();
  }
  kept = kept.replace(/\s+/g, ' ').trim();
  const n = normalize(kept);
  if (!n) return '';
  // Short utterances that are only a stock phrase are almost always invented.
  if (HALLU_SET.has(n) && durationMs < 2500) return '';
  if (/(subtitles|captions) by|amara\.org|transcribed by/i.test(kept)) return '';
  // The same word repeated many times is a decoding loop.
  const words = n.split(' ');
  if (words.length >= 8 && new Set(words).size <= 2) return '';
  return kept;
}

function similarity(a, b) {
  const wa = new Set(normalize(a).split(' ').filter(Boolean));
  const wb = new Set(normalize(b).split(' ').filter(Boolean));
  if (!wa.size || !wb.size) return 0;
  let common = 0;
  for (const w of wa) if (wb.has(w)) common++;
  return common / Math.min(wa.size, wb.size);
}

class Transcriber extends EventEmitter {
  // opts: { ai, getSettings, concurrency }
  constructor(opts) {
    super();
    this.ai = opts.ai;
    this.getSettings = opts.getSettings;
    this.concurrency = opts.concurrency ?? 3;
    this.queue = [];
    this.running = 0;
    this.seq = 0;
    this.nextEmit = 0;
    this.done = new Map(); // seq -> line | null
    this.lastText = { me: '', them: '' };
    this.recent = []; // emitted lines, for echo checks
    this.closed = false;
    this.abort = new AbortController();
  }

  add(role, seg) {
    if (this.closed) return;
    this.queue.push({ seq: this.seq++, role, seg });
    this.pump();
  }

  pump() {
    while (this.running < this.concurrency && this.queue.length) {
      const job = this.queue.shift();
      this.running++;
      this.run(job).finally(() => { this.running--; this.pump(); if (this.idle()) this.emit('idle'); });
    }
  }

  idle() { return this.running === 0 && this.queue.length === 0; }

  async run({ seq, role, seg }) {
    const s = this.getSettings();
    const durationMs = seg.endMs - seg.startMs;
    let line = null;
    for (let attempt = 0; attempt < 3 && !this.abort.signal.aborted; attempt++) {
      try {
        const r = await this.ai.transcribe({
          wav: wavBuffer(seg.pcm), model: s.transcribeModel, language: s.language,
          prompt: this.lastText[role].slice(-200), signal: this.abort.signal,
        });
        const text = cleanTranscript(r, durationMs);
        if (text) line = { role, text, startMs: seg.startMs, endMs: seg.endMs };
        break;
      } catch (e) {
        if (this.abort.signal.aborted) break;
        if (e.status === 401 || attempt === 2) { this.emit('error', e); break; }
        await new Promise((r) => setTimeout(r, 800 * (attempt + 1)));
      }
    }
    this.done.set(seq, line);
    this.flushInOrder();
  }

  flushInOrder() {
    while (this.done.has(this.nextEmit)) {
      const line = this.done.get(this.nextEmit);
      this.done.delete(this.nextEmit);
      this.nextEmit++;
      if (line && !this.isEcho(line)) {
        if (line.role === 'them') {
          // the echo may have been emitted first; take it back
          for (const o of this.recent.filter((r) => this.echoes(r, line))) {
            this.recent.splice(this.recent.indexOf(o), 1);
            this.emit('retract', o);
          }
        }
        line.id = `${line.role}-${line.startMs}-${this.nextEmit}`;
        this.lastText[line.role] = `${this.lastText[line.role]} ${line.text}`.slice(-400);
        this.recent.push(line);
        if (this.recent.length > 20) this.recent.shift();
        this.emit('line', line);
      }
    }
  }

  // Without headphones the microphone also hears the speakers, so the other person's words
  // come back as "me". Drop a "me" line that overlaps a "them" line in time and in words.
  isEcho(line) {
    return line.role === 'me' && this.recent.some((o) => this.echoes(line, o));
  }

  echoes(me, them) {
    return me.role === 'me' && them.role === 'them'
      && me.startMs < them.endMs + 1500 && me.endMs > them.startMs - 1500
      && similarity(me.text, them.text) >= 0.6;
  }

  close() { this.closed = true; this.abort.abort(); }
}

module.exports = { Transcriber, cleanTranscript, similarity, normalize };
