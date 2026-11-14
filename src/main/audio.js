// Audio capture on Linux. "me" is the default microphone; "them" is whatever the computer
// plays (the default speaker's monitor), which is how the other side of any meeting app is
// heard without joining the call. Both arrive as 16 kHz mono s16 PCM.
//
// PipeWire's pw-record is used when present (Ubuntu 22.10+), PulseAudio's parec otherwise.
// For tests, SAATHI_FAKE_AUDIO_ME / SAATHI_FAKE_AUDIO_THEM play a file in real time instead.
const { spawn, spawnSync } = require('node:child_process');
const { EventEmitter } = require('node:events');

function which(cmd) {
  const r = spawnSync('sh', ['-c', `command -v ${cmd}`], { encoding: 'utf8' });
  return r.status === 0 ? r.stdout.trim() : '';
}

function captureCommand(role) {
  const fake = process.env[role === 'me' ? 'SAATHI_FAKE_AUDIO_ME' : 'SAATHI_FAKE_AUDIO_THEM'];
  if (fake !== undefined) {
    if (!fake) return null; // set but empty: this side stays silent
    const ffmpeg = process.env.SAATHI_FFMPEG || which('ffmpeg');
    if (!ffmpeg) throw new Error('ffmpeg is needed for SAATHI_FAKE_AUDIO_*');
    // -re plays at real speed; 3 s of silence at the end lets the last utterance close.
    return [ffmpeg, ['-hide_banner', '-loglevel', 'error', '-re', '-i', fake, '-af', 'apad=pad_dur=3',
      '-ar', '16000', '-ac', '1', '-f', 's16le', '-']];
  }
  const pw = which('pw-record');
  if (pw) {
    const name = role === 'me' ? 'Saathi microphone' : 'Saathi meeting audio';
    const props = role === 'me'
      ? `{ media.name="${name}" node.name="saathi-mic" }`
      : `{ media.name="${name}" node.name="saathi-system" stream.capture.sink=true }`;
    // SAATHI_MIC_TARGET / SAATHI_SYSTEM_TARGET pick a device by node name (default: the system default)
    const target = process.env[role === 'me' ? 'SAATHI_MIC_TARGET' : 'SAATHI_SYSTEM_TARGET'];
    return [pw, [...(target ? ['--target', target] : []), '--rate', '16000', '--channels', '1', '--format', 's16', '-P', props, '-']];
  }
  const parec = which('parec');
  if (parec) {
    const dev = role === 'me' ? '@DEFAULT_SOURCE@' : '@DEFAULT_MONITOR@';
    return [parec, [`--device=${dev}`, '--rate=16000', '--channels=1', '--format=s16le', '--raw']];
  }
  throw new Error('No audio recorder found. Install pipewire-bin (pw-record) or pulseaudio-utils (parec).');
}

class Capture extends EventEmitter {
  constructor(role) {
    super();
    this.role = role;
    this.proc = null;
    this.stopped = false;
  }

  start() {
    const cmd = captureCommand(this.role);
    if (!cmd) return false;
    const [bin, args] = cmd;
    this.proc = spawn(bin, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    let err = '';
    this.proc.stdout.on('data', (b) => this.emit('data', b));
    this.proc.stderr.on('data', (b) => { err = (err + b).slice(-2000); });
    this.proc.on('error', (e) => this.emit('error', e));
    this.proc.on('close', (code) => {
      this.proc = null;
      if (!this.stopped && code && code !== 0) this.emit('error', new Error(`${bin} exited with ${code}: ${err.trim()}`));
      this.emit('end');
    });
    return true;
  }

  stop() {
    this.stopped = true;
    if (this.proc) this.proc.kill('SIGTERM');
  }
}

module.exports = { Capture, captureCommand, which };
