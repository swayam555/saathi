// Sessions (one per meeting) and modes (custom instructions + files), stored as JSON files.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const MAX_FILE_CHARS = 60000; // per uploaded file, after text extraction
const MAX_FILES_PER_MODE = 10;

const DEFAULT_MODES = [
  {
    id: 'general',
    name: 'General',
    instructions: '',
    builtIn: true,
  },
  {
    id: 'interview',
    name: 'Job interview',
    instructions:
      'I am the candidate in a job interview. When the interviewer asks a question, give me a strong answer I can say in my own voice, '
      + 'grounded in my resume (if attached). For behavioural questions use a short STAR structure. For technical questions give the '
      + 'direct answer first, then the reasoning, then edge cases. Never claim experience my resume does not show.',
    builtIn: true,
  },
  {
    id: 'sales',
    name: 'Sales call',
    instructions:
      'I am selling on this call. Spot objections, pricing questions and buying signals. Suggest concise replies that move the deal '
      + 'forward, and questions that uncover budget, authority, need and timeline. Use facts from the attached files only.',
    builtIn: true,
  },
  {
    id: 'lecture',
    name: 'Lecture / study',
    instructions:
      'I am listening to a lecture or study session. Explain new terms simply, keep track of key points and formulas, '
      + 'and solve any problem that appears on screen step by step.',
    builtIn: true,
  },
];

function id() { return crypto.randomUUID(); }

function readJson(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fallback; }
}

function writeJson(file, data) {
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify(data, null, 2)}\n`);
  fs.renameSync(tmp, file);
}

class Store {
  constructor(dir) {
    this.dir = dir;
    this.sessionsDir = path.join(dir, 'sessions');
    this.modesFile = path.join(dir, 'modes.json');
    fs.mkdirSync(this.sessionsDir, { recursive: true });
  }

  // ---- modes ----
  listModes() {
    const saved = readJson(this.modesFile, null);
    if (Array.isArray(saved) && saved.length) return saved;
    return DEFAULT_MODES.map((m) => ({ ...m, files: [] }));
  }

  getMode(modeId) {
    const modes = this.listModes();
    return modes.find((m) => m.id === modeId) || modes[0];
  }

  saveMode({ id: modeId, name, instructions }) {
    const modes = this.listModes();
    const clean = { name: String(name || '').trim().slice(0, 80) || 'Untitled mode', instructions: String(instructions || '').slice(0, 8000) };
    let mode = modes.find((m) => m.id === modeId);
    if (mode) Object.assign(mode, clean);
    else { mode = { id: id(), ...clean, files: [], builtIn: false }; modes.push(mode); }
    writeJson(this.modesFile, modes);
    return mode;
  }

  deleteMode(modeId) {
    const modes = this.listModes().filter((m) => m.id !== modeId);
    if (!modes.length) throw new Error('At least one mode must remain');
    writeJson(this.modesFile, modes);
    return modes;
  }

  addModeFile(modeId, name, text) {
    const modes = this.listModes();
    const mode = modes.find((m) => m.id === modeId);
    if (!mode) throw new Error('No such mode');
    mode.files ||= [];
    if (mode.files.length >= MAX_FILES_PER_MODE) throw new Error(`A mode can hold at most ${MAX_FILES_PER_MODE} files`);
    const body = String(text || '').replace(/\r\n/g, '\n').trim();
    if (!body) throw new Error('No readable text found in that file');
    const file = { id: id(), name: path.basename(name), chars: body.length, truncated: body.length > MAX_FILE_CHARS, text: body.slice(0, MAX_FILE_CHARS) };
    mode.files.push(file);
    writeJson(this.modesFile, modes);
    return { mode, file };
  }

  removeModeFile(modeId, fileId) {
    const modes = this.listModes();
    const mode = modes.find((m) => m.id === modeId);
    if (!mode) throw new Error('No such mode');
    mode.files = (mode.files || []).filter((f) => f.id !== fileId);
    writeJson(this.modesFile, modes);
    return mode;
  }

  // ---- sessions ----
  sessionFile(sessionId) {
    if (!/^[0-9a-f-]{36}$/.test(sessionId)) throw new Error('bad session id');
    return path.join(this.sessionsDir, `${sessionId}.json`);
  }

  createSession(modeId) {
    const s = { id: id(), title: '', modeId, startedAt: Date.now(), endedAt: null, transcript: [], messages: [], notes: null };
    this.saveSession(s);
    return s;
  }

  saveSession(s) { writeJson(this.sessionFile(s.id), s); }

  getSession(sessionId) { return readJson(this.sessionFile(sessionId), null); }

  deleteSession(sessionId) { fs.rmSync(this.sessionFile(sessionId), { force: true }); }

  listSessions() {
    const out = [];
    for (const f of fs.readdirSync(this.sessionsDir)) {
      if (!f.endsWith('.json')) continue;
      const s = readJson(path.join(this.sessionsDir, f), null);
      if (!s) continue;
      out.push({
        id: s.id, title: s.title || 'Untitled session', startedAt: s.startedAt, endedAt: s.endedAt, modeId: s.modeId,
        lines: s.transcript.length, messages: s.messages.length, summary: s.notes?.summary || '',
      });
    }
    return out.sort((a, b) => b.startedAt - a.startedAt);
  }
}

module.exports = { Store, DEFAULT_MODES, MAX_FILE_CHARS };
