// Voice-activity segmenter for 16 kHz mono s16 PCM.
//
// Energy-based with an adaptive noise floor, so a fan or room hum does not count as speech.
// It cuts the stream into utterances (speech + 300 ms lead-in) that are short enough for a
// low-latency Whisper request: an utterance ends after `hangMs` of quiet or at `maxMs`.
// Thresholds follow what Cluely tunes its Silero VAD to (min speech 400 ms, 300 ms pre-pad).
const { EventEmitter } = require('node:events');

const RATE = 16000;
const FRAME = 480; // 30 ms

function frameDb(samples) {
  let sum = 0;
  for (let i = 0; i < samples.length; i++) sum += samples[i] * samples[i];
  const rms = Math.sqrt(sum / samples.length) / 32768;
  return rms > 0 ? 20 * Math.log10(rms) : -120;
}

class Segmenter extends EventEmitter {
  constructor(opts = {}) {
    super();
    this.minDb = opts.minDb ?? -50; // anything quieter is never speech
    this.marginDb = opts.marginDb ?? 10; // speech must be this far above the noise floor
    this.startFrames = opts.startFrames ?? 3; // 90 ms of speech to open an utterance
    this.hangMs = opts.hangMs ?? 700;
    this.maxMs = opts.maxMs ?? 14000;
    this.minSpeechMs = opts.minSpeechMs ?? 400;
    this.prePadMs = opts.prePadMs ?? 300;
    this.floorDb = opts.initialFloorDb ?? -60;
    this.pending = new Int16Array(0);
    this.preRoll = []; // recent quiet frames, for the lead-in
    this.utter = null; // { frames: Int16Array[], startMs, speechFrames, quietFrames }
    this.run = 0; // consecutive loud frames while idle
    this.posMs = 0;
    this.active = false;
    this.warm = 0;
  }

  threshold() { return Math.max(this.minDb, this.floorDb + this.marginDb); }

  push(buf) {
    const incoming = new Int16Array(buf.buffer, buf.byteOffset, Math.floor(buf.byteLength / 2));
    const all = new Int16Array(this.pending.length + incoming.length);
    all.set(this.pending); all.set(incoming, this.pending.length);
    let off = 0;
    for (; off + FRAME <= all.length; off += FRAME) this.frame(all.slice(off, off + FRAME));
    this.pending = all.slice(off);
  }

  frame(f) {
    const db = frameDb(f);
    // The first 300 ms only measure the room, so a noisy start is not taken for speech.
    if (this.warm < 10) {
      this.warm++;
      this.floorDb = this.warm === 1 ? db : Math.min(this.floorDb * 0.5 + db * 0.5, Math.max(this.floorDb, db));
      this.preRoll.push(f);
      if (this.preRoll.length > 13) this.preRoll.shift();
      this.posMs += (FRAME / RATE) * 1000;
      return;
    }
    const loud = db > this.threshold();
    // Noise floor: falls fast to quiet frames, rises slowly so speech does not drag it up.
    if (!loud) this.floorDb = db < this.floorDb ? this.floorDb * 0.7 + db * 0.3 : this.floorDb * 0.995 + db * 0.005;
    else if (!this.utter) this.floorDb = this.floorDb * 0.99 + db * 0.01;
    const frameMs = (FRAME / RATE) * 1000;

    if (!this.utter) {
      this.preRoll.push(f);
      const maxPre = Math.ceil(this.prePadMs / frameMs) + this.startFrames;
      if (this.preRoll.length > maxPre) this.preRoll.shift();
      this.run = loud ? this.run + 1 : 0;
      if (this.run >= this.startFrames) {
        const frames = this.preRoll.slice();
        this.utter = { frames, startMs: this.posMs - (frames.length - 1) * frameMs, speechFrames: this.run, quietFrames: 0 };
        this.preRoll = [];
        this.run = 0;
        this.setActive(true);
      }
    } else {
      const u = this.utter;
      u.frames.push(f);
      if (loud) { u.speechFrames++; u.quietFrames = 0; } else u.quietFrames++;
      const lenMs = u.frames.length * frameMs;
      if (u.quietFrames * frameMs >= this.hangMs) this.close(u.quietFrames - Math.round(150 / frameMs));
      else if (lenMs >= this.maxMs) this.splitAtQuietest();
    }
    this.posMs += frameMs;
  }

  // Ends the utterance, dropping `trimFrames` of trailing quiet.
  close(trimFrames) {
    const u = this.utter;
    this.utter = null;
    this.setActive(false);
    const frameMs = (FRAME / RATE) * 1000;
    const keep = u.frames.slice(0, u.frames.length - Math.max(0, trimFrames));
    if (u.speechFrames * frameMs < this.minSpeechMs) return;
    const pcm = new Int16Array(keep.length * FRAME);
    keep.forEach((fr, i) => pcm.set(fr, i * FRAME));
    this.emit('segment', { startMs: Math.max(0, Math.round(u.startMs)), endMs: Math.round(u.startMs + keep.length * frameMs), pcm });
  }

  // A long utterance is cut at its quietest frame in the last 1.5 s (usually a pause between
  // words), and the rest carries on as a new utterance, so no word is split or lost.
  splitAtQuietest() {
    const u = this.utter;
    const frameMs = (FRAME / RATE) * 1000;
    const look = Math.min(u.frames.length - 1, Math.round(1500 / frameMs));
    let cut = u.frames.length - 1;
    let best = Infinity;
    for (let i = u.frames.length - look; i < u.frames.length; i++) {
      const db = frameDb(u.frames[i]);
      if (db < best) { best = db; cut = i; }
    }
    const rest = u.frames.slice(cut + 1);
    this.utter = { frames: u.frames.slice(0, cut + 1), startMs: u.startMs, speechFrames: u.speechFrames, quietFrames: 0 };
    this.close(0);
    this.utter = { frames: rest, startMs: u.startMs + (cut + 1) * frameMs, speechFrames: rest.length, quietFrames: 0 };
    this.setActive(true);
  }

  flush() { if (this.utter) this.close(0); }

  setActive(on) {
    if (this.active !== on) { this.active = on; this.emit('activity', on); }
  }
}

function wavBuffer(pcm, rate = RATE) {
  const data = Buffer.from(pcm.buffer, pcm.byteOffset, pcm.byteLength);
  const h = Buffer.alloc(44);
  h.write('RIFF', 0); h.writeUInt32LE(36 + data.length, 4); h.write('WAVE', 8);
  h.write('fmt ', 12); h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(1, 22);
  h.writeUInt32LE(rate, 24); h.writeUInt32LE(rate * 2, 28); h.writeUInt16LE(2, 32); h.writeUInt16LE(16, 34);
  h.write('data', 36); h.writeUInt32LE(data.length, 40);
  return Buffer.concat([h, data]);
}

module.exports = { Segmenter, wavBuffer, frameDb, RATE, FRAME };
