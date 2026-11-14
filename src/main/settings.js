// Persistent settings and the API key. Plain JSON in the user-data folder, written
// atomically. The key lives in its own 0600 file so settings can be shared or logged.
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');

const PROVIDERS = {
  groq: {
    label: 'Groq (free tier)',
    baseUrl: 'https://api.groq.com/openai/v1',
    chatModel: 'openai/gpt-oss-120b',
    smartModel: 'openai/gpt-oss-120b',
    visionModel: 'qwen/qwen3.8-27b',
    transcribeModel: 'whisper-large-v3-turbo',
    keyUrl: 'https://console.groq.com/keys',
  },
  openai: {
    label: 'OpenAI',
    baseUrl: 'https://api.openai.com/v1',
    chatModel: 'gpt-4.1-mini',
    smartModel: 'gpt-4.1',
    visionModel: 'gpt-4.1-mini',
    transcribeModel: 'whisper-1',
    keyUrl: 'https://platform.openai.com/api-keys',
  },
  custom: {
    label: 'Other OpenAI-compatible server',
    baseUrl: 'http://localhost:11434/v1',
    chatModel: '',
    smartModel: '',
    visionModel: '',
    transcribeModel: '',
    keyUrl: '',
  },
};

// Same defaults as the shortcuts Cluely ships, so muscle memory carries over.
const DEFAULT_SHORTCUTS = {
  toggleVisibility: 'CommandOrControl+\\',
  ask: 'CommandOrControl+Enter',
  clear: 'CommandOrControl+R',
  toggleSession: 'CommandOrControl+Shift+\\',
  moveUp: 'CommandOrControl+Up',
  moveDown: 'CommandOrControl+Down',
  moveLeft: 'CommandOrControl+Left',
  moveRight: 'CommandOrControl+Right',
  scrollUp: 'CommandOrControl+Shift+Up',
  scrollDown: 'CommandOrControl+Shift+Down',
};

const DEFAULTS = {
  provider: 'groq',
  baseUrl: PROVIDERS.groq.baseUrl,
  chatModel: PROVIDERS.groq.chatModel,
  smartModel: PROVIDERS.groq.smartModel,
  visionModel: PROVIDERS.groq.visionModel,
  transcribeModel: PROVIDERS.groq.transcribeModel,
  language: 'auto', // ISO-639-1 code or 'auto'
  screenUse: 'required', // 'required' = attach a screenshot to every question, 'off' = never
  smartMode: false,
  captureMic: true,
  captureSystem: true,
  activeModeId: 'general',
  theme: 'dark',
  opacity: 0.92,
  shortcuts: DEFAULT_SHORTCUTS,
  gnomeShortcutsInstalled: false,
  controlPosition: null,
  finishedOnboarding: false,
};

function sanitize(raw) {
  const out = { ...DEFAULTS };
  if (!raw || typeof raw !== 'object') return out;
  for (const [k, def] of Object.entries(DEFAULTS)) {
    const v = raw[k];
    if (v === undefined) continue;
    if (k === 'shortcuts') {
      out.shortcuts = { ...DEFAULT_SHORTCUTS };
      if (v && typeof v === 'object') {
        for (const s of Object.keys(DEFAULT_SHORTCUTS)) if (typeof v[s] === 'string') out.shortcuts[s] = v[s];
      }
    } else if (k === 'controlPosition') {
      out.controlPosition = v && Number.isFinite(v.x) && Number.isFinite(v.y) ? { x: v.x, y: v.y } : null;
    } else if (def === null || typeof v === typeof def) {
      out[k] = v;
    }
  }
  if (!['required', 'off'].includes(out.screenUse)) out.screenUse = 'required';
  if (!PROVIDERS[out.provider]) out.provider = 'groq';
  out.opacity = Math.min(1, Math.max(0.4, Number(out.opacity) || DEFAULTS.opacity));
  return out;
}

function writeAtomic(file, text, mode) {
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, text, { mode: mode ?? 0o644 });
  fs.renameSync(tmp, file);
}

class Settings {
  constructor(dir) {
    this.dir = dir;
    this.file = path.join(dir, 'settings.json');
    this.keyFile = path.join(dir, 'api-key');
    fs.mkdirSync(dir, { recursive: true });
    let raw = null;
    try { raw = JSON.parse(fs.readFileSync(this.file, 'utf8')); } catch { /* first run or broken file */ }
    this.data = sanitize(raw);
  }

  get() { return structuredClone(this.data); }

  patch(changes) {
    this.data = sanitize({ ...this.data, ...changes });
    writeAtomic(this.file, `${JSON.stringify(this.data, null, 2)}\n`);
    return this.get();
  }

  setProvider(name) {
    const p = PROVIDERS[name];
    if (!p) throw new Error(`unknown provider ${name}`);
    return this.patch({
      provider: name, baseUrl: p.baseUrl, chatModel: p.chatModel, smartModel: p.smartModel,
      visionModel: p.visionModel, transcribeModel: p.transcribeModel,
    });
  }

  // Key order: environment, our own file, then the Groq key Bolo saved on this machine.
  apiKey() {
    const env = process.env.SAATHI_API_KEY || (this.data.provider === 'groq' ? process.env.GROQ_API_KEY : '');
    if (env) return { key: env.trim(), source: 'environment' };
    try {
      const k = fs.readFileSync(this.keyFile, 'utf8').trim();
      if (k) return { key: k, source: 'saved' };
    } catch { /* none saved */ }
    if (this.data.provider === 'groq' && !process.env.SAATHI_NO_IMPORT) {
      try {
        const k = fs.readFileSync(path.join(os.homedir(), '.config', 'bolo', 'groq.key'), 'utf8').trim();
        if (k) return { key: k, source: 'bolo' };
      } catch { /* Bolo not set up */ }
    }
    return { key: '', source: 'none' };
  }

  setApiKey(key) {
    const k = String(key || '').trim();
    if (!k) { fs.rmSync(this.keyFile, { force: true }); return; }
    writeAtomic(this.keyFile, `${k}\n`, 0o600);
    fs.chmodSync(this.keyFile, 0o600);
  }
}

module.exports = { Settings, DEFAULTS, DEFAULT_SHORTCUTS, PROVIDERS, sanitize };
