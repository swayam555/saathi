// Saathi main process: three windows (the floating control pill, the answer panel under it,
// and the dashboard), the live session (audio -> VAD -> Whisper -> transcript), and AI answers.
const path = require('node:path');
const fs = require('node:fs');
const { execFile } = require('node:child_process');
const electron = require('electron');

const { app, BrowserWindow, ipcMain, globalShortcut, screen, Tray, Menu, nativeImage, dialog, shell } = electron;

// Overlay windows need X11 semantics (always on top, positioning), which native Wayland
// does not give apps. XWayland does, and it is present on every GNOME Wayland desktop.
if (process.platform === 'linux' && !process.env.SAATHI_NATIVE_WAYLAND) app.commandLine.appendSwitch('ozone-platform', 'x11');
if (process.env.SAATHI_USER_DATA) app.setPath('userData', path.resolve(process.env.SAATHI_USER_DATA));
app.setName('Saathi');

const { Settings, PROVIDERS } = require('./settings');
const { Store } = require('./store');
const { Segmenter } = require('./vad');
const { Capture } = require('./audio');
const { Transcriber } = require('./transcriber');
const { AiClient } = require('./ai');
const prompts = require('./prompts');
const screenshot = require('./screenshot');
const gnome = require('./gnome');
const { matchesAccelerator } = require('./keys');

const ROOT = path.join(__dirname, '..', '..');
const RENDERER = path.join(__dirname, '..', 'renderer');
const ICON = path.join(ROOT, 'assets', 'saathi.png');
const COMMANDS = ['--assist', '--say', '--followup', '--recap', '--toggle', '--session', '--dashboard', '--quit'];

const CONTROL_W = 340;
const CONTROL_H = 56;
const CHAT_W = 580;
const CHAT_MIN_H = 132;
const CHAT_MAX_H = 640;

let settings;
let store;
let ai;
const win = { control: null, chat: null, dashboard: null, testPage: null };
let tray = null;
let quitting = false;
let gnomeShortcuts = false; // cached: checking runs gsettings

// ---------------------------------------------------------------- session state
const live = {
  session: null, // stored session object
  captures: [],
  segmenters: {},
  transcriber: null,
  activity: { me: false, them: false },
  errors: [],
  ask: null, // { id, controller }
  inactivityTimer: null,
};

function sendAll(channel, payload) {
  for (const w of Object.values(win)) if (w && !w.isDestroyed()) w.webContents.send(channel, payload);
}

function publicState() {
  const s = settings.get();
  const key = settings.apiKey();
  return {
    settings: s,
    keySource: key.source,
    hasKey: !!key.key,
    providers: PROVIDERS,
    modes: store.listModes().map((m) => ({ id: m.id, name: m.name, instructions: m.instructions, builtIn: !!m.builtIn, files: (m.files || []).map(({ text, ...f }) => f) })),
    session: live.session && {
      id: live.session.id, startedAt: live.session.startedAt, modeId: live.session.modeId,
      transcript: live.session.transcript, messages: live.session.messages,
    },
    activity: live.activity,
    asking: !!live.ask,
    chatVisible: !!(win.chat && win.chat.isVisible()),
    gnomeShortcuts,
    shortcutBindings: gnome.BINDINGS,
    platform: process.platform,
    wayland: !!process.env.WAYLAND_DISPLAY,
    version: app.getVersion(),
  };
}

function broadcastState() { sendAll('state', publicState()); app.emit('saathi-state'); }

function notifyError(message) {
  console.error('[saathi]', message);
  sendAll('toast', { kind: 'error', message: String(message) });
}

// ---------------------------------------------------------------- windows
function webPrefs() {
  return { preload: path.join(__dirname, '..', 'preload.js'), contextIsolation: true, sandbox: true, nodeIntegration: false, spellcheck: false };
}

function lockDown(w) {
  w.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  w.webContents.on('will-navigate', (e, url) => {
    if (!url.startsWith('file://')) { e.preventDefault(); if (/^https?:\/\//.test(url)) shell.openExternal(url); }
  });
  w.webContents.on('before-input-event', (e, input) => localShortcut(e, input));
}

function defaultControlPos() {
  const wa = screen.getPrimaryDisplay().workArea;
  return { x: Math.round(wa.x + (wa.width - CONTROL_W) / 2), y: wa.y + 12 };
}

function clampToScreen({ x, y }) {
  const d = screen.getDisplayNearestPoint({ x, y }).workArea;
  return {
    x: Math.min(Math.max(x, d.x), d.x + d.width - CONTROL_W),
    y: Math.min(Math.max(y, d.y), d.y + d.height - CONTROL_H),
  };
}

function overlayWindow(opts) {
  const w = new BrowserWindow({
    frame: false, transparent: true, resizable: false, movable: true, minimizable: false, maximizable: false,
    fullscreenable: false, skipTaskbar: true, alwaysOnTop: true, hasShadow: false, show: false,
    backgroundColor: '#00000000', icon: ICON, webPreferences: webPrefs(), ...opts,
  });
  w.setAlwaysOnTop(true, 'screen-saver');
  w.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  w.setMenuBarVisibility(false);
  lockDown(w);
  return w;
}

function createControl() {
  const pos = clampToScreen(settings.get().controlPosition || defaultControlPos());
  win.control = overlayWindow({ width: CONTROL_W, height: CONTROL_H, x: pos.x, y: pos.y, title: 'Saathi', focusable: true });
  win.control.loadFile(path.join(RENDERER, 'control.html'));
  win.control.once('ready-to-show', () => { win.control.showInactive(); });
  let saveTimer = null;
  win.control.on('move', () => {
    placeChat();
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => { if (win.control) settings.patch({ controlPosition: win.control.getBounds() }); }, 400);
  });
  win.control.on('closed', () => { win.control = null; });
}

function createChat() {
  win.chat = overlayWindow({ width: CHAT_W, height: CHAT_MIN_H, title: 'Saathi answers', focusable: true });
  win.chat.loadFile(path.join(RENDERER, 'chat.html'));
  win.chat.on('closed', () => { win.chat = null; });
  placeChat();
}

function placeChat() {
  if (!win.control || !win.chat) return;
  const c = win.control.getBounds();
  const h = win.chat.getBounds().height;
  const d = screen.getDisplayMatching(c).workArea;
  let x = Math.round(c.x + (c.width - CHAT_W) / 2);
  x = Math.min(Math.max(x, d.x), d.x + d.width - CHAT_W);
  let y = c.y + c.height + 4;
  if (y + h > d.y + d.height) y = Math.max(d.y, c.y - h - 4); // no room below: open above
  win.chat.setBounds({ x, y, width: CHAT_W, height: h });
}

function setChatHeight(h) {
  if (!win.chat) return;
  const height = Math.round(Math.min(CHAT_MAX_H, Math.max(CHAT_MIN_H, h)));
  const b = win.chat.getBounds();
  if (b.height !== height) { win.chat.setBounds({ ...b, height }); placeChat(); }
}

function showChat(focus = true) {
  if (!win.chat) return;
  placeChat();
  if (!win.chat.isVisible()) { if (focus) win.chat.show(); else win.chat.showInactive(); }
  if (focus) { win.chat.focus(); win.chat.webContents.send('focus-input'); }
  broadcastState();
}

function hideChat() { if (win.chat?.isVisible()) { win.chat.hide(); broadcastState(); } }

function toggleOverlay() {
  if (!win.control) return;
  if (win.control.isVisible()) { win.control.hide(); win.chat?.hide(); } else { win.control.showInactive(); if (live.session) showChat(false); }
  broadcastState();
}

function createDashboard() {
  if (win.dashboard) { win.dashboard.show(); win.dashboard.focus(); return win.dashboard; }
  win.dashboard = new BrowserWindow({
    width: 1100, height: 720, minWidth: 820, minHeight: 520, title: 'Saathi', icon: ICON, show: false,
    backgroundColor: '#0f1115', autoHideMenuBar: true, webPreferences: webPrefs(),
  });
  lockDown(win.dashboard);
  win.dashboard.loadFile(path.join(RENDERER, 'dashboard.html'));
  win.dashboard.once('ready-to-show', () => { if (!process.env.SAATHI_HIDE_DASHBOARD) win.dashboard.show(); });
  win.dashboard.on('close', (e) => { if (!quitting) { e.preventDefault(); win.dashboard.hide(); } });
  win.dashboard.on('closed', () => { win.dashboard = null; });
  return win.dashboard;
}

function openDashboard(route) {
  const w = createDashboard();
  w.show(); w.focus();
  if (route) w.webContents.send('navigate', route);
}

// ---------------------------------------------------------------- shortcuts
// Inside Saathi's own windows the Cluely-style keys always work.
const LOCAL_ACTIONS = {
  toggleVisibility: () => toggleOverlay(),
  ask: () => askFromShortcut(),
  clear: () => win.chat?.webContents.send('clear'),
  toggleSession: () => toggleSession(),
  moveUp: () => moveControl(0, -80),
  moveDown: () => moveControl(0, 80),
  moveLeft: () => moveControl(-80, 0),
  moveRight: () => moveControl(80, 0),
  scrollUp: () => win.chat?.webContents.send('scroll', -240),
  scrollDown: () => win.chat?.webContents.send('scroll', 240),
};

function localShortcut(e, input) {
  if (input.type !== 'keyDown') return;
  const sc = settings.get().shortcuts;
  for (const [name, acc] of Object.entries(sc)) {
    if (matchesAccelerator(acc, input)) {
      // Ctrl+R would reload the page; in Saathi it clears the answer instead.
      e.preventDefault();
      LOCAL_ACTIONS[name]();
      return;
    }
  }
}

// On X11 desktops Electron can grab keys system-wide, like Cluely does on Windows/macOS.
function registerGlobalShortcuts() {
  globalShortcut.unregisterAll();
  if (process.platform !== 'linux' || process.env.WAYLAND_DISPLAY || process.env.SAATHI_NO_GLOBAL_KEYS) return;
  for (const [name, acc] of Object.entries(settings.get().shortcuts)) {
    try { if (!globalShortcut.register(acc, LOCAL_ACTIONS[name])) console.warn(`[saathi] could not register ${acc}`); } catch (err) { console.warn(err.message); }
  }
}

function moveControl(dx, dy) {
  if (!win.control) return;
  const b = win.control.getBounds();
  const p = clampToScreen({ x: b.x + dx, y: b.y + dy });
  win.control.setPosition(p.x, p.y);
  placeChat();
  settings.patch({ controlPosition: p });
}

function launcherCommand() {
  if (app.isPackaged) return [process.execPath];
  const bin = path.join(ROOT, 'bin', 'saathi');
  return [bin];
}

// ---------------------------------------------------------------- live session
function elapsed() { return live.session ? Date.now() - live.session.startedAt : 0; }

function startSession() {
  if (live.session) return live.session;
  const s = settings.get();
  if (!settings.apiKey().key) {
    notifyError('Add an API key first (Dashboard, Settings). Groq keys are free.');
    openDashboard('settings');
    return null;
  }
  live.session = store.createSession(s.activeModeId);
  live.errors = [];
  live.transcriber = new Transcriber({ ai, getSettings: () => settings.get() });
  live.transcriber.on('line', (line) => {
    if (!live.session) return;
    live.session.transcript.push(line);
    store.saveSession(live.session);
    sendAll('transcript-line', line);
    resetInactivity();
  });
  live.transcriber.on('retract', (line) => {
    if (!live.session) return;
    live.session.transcript = live.session.transcript.filter((l) => l.id !== line.id);
    store.saveSession(live.session);
    sendAll('transcript-retract', line);
  });
  live.transcriber.on('error', (e) => notifyError(`Transcription: ${e.message}`));

  const t0 = Date.now();
  for (const role of ['me', 'them']) {
    if (role === 'me' && !s.captureMic) continue;
    if (role === 'them' && !s.captureSystem) continue;
    const seg = new Segmenter();
    // A capture may start a little after the session; keep timestamps on the session clock.
    const offset = Date.now() - t0;
    seg.on('segment', (sg) => live.transcriber?.add(role, { ...sg, startMs: sg.startMs + offset, endMs: sg.endMs + offset }));
    seg.on('activity', (on) => { live.activity[role] = on; sendAll('activity', live.activity); });
    const cap = new Capture(role);
    cap.on('data', (b) => seg.push(b));
    cap.on('end', () => seg.flush());
    cap.on('error', (e) => notifyError(`${role === 'me' ? 'Microphone' : 'Computer audio'}: ${e.message}`));
    try {
      if (cap.start()) { live.captures.push(cap); live.segmenters[role] = seg; }
    } catch (e) { notifyError(e.message); }
  }
  resetInactivity();
  if (!win.control.isVisible()) win.control.showInactive();
  showChat(false);
  broadcastState();
  return live.session;
}

function resetInactivity() {
  clearTimeout(live.inactivityTimer);
  // Like Cluely: a session with no speech and no questions for 10 minutes ends itself.
  const ms = Number(process.env.SAATHI_INACTIVITY_MS) || 10 * 60 * 1000;
  live.inactivityTimer = setTimeout(() => { if (live.session) { sendAll('toast', { kind: 'info', message: 'Session ended after 10 minutes of silence.' }); stopSession(); } }, ms);
}

async function stopSession() {
  const s = live.session;
  if (!s) return null;
  clearTimeout(live.inactivityTimer);
  for (const c of live.captures) c.stop();
  for (const seg of Object.values(live.segmenters)) seg.flush();
  live.captures = [];
  live.segmenters = {};
  // let in-flight transcriptions land (max 8 s)
  const tr = live.transcriber;
  if (tr && !tr.idle()) await Promise.race([new Promise((r) => tr.once('idle', r)), new Promise((r) => setTimeout(r, 8000))]);
  tr?.close();
  live.transcriber = null;
  live.activity = { me: false, them: false };
  s.endedAt = Date.now();
  store.saveSession(s);
  live.session = null;
  hideChat(); // the answers are in the dashboard now, next to the notes
  broadcastState();
  sendAll('session-ended', { id: s.id });
  openDashboard(`session/${s.id}`);
  generateNotes(s.id).catch((e) => { sendAll('notes-status', { id: s.id, status: 'error' }); notifyError(`Notes: ${e.message}`); });
  return s;
}

function toggleSession() { if (live.session) stopSession(); else startSession(); }

async function generateNotes(sessionId) {
  const s = store.getSession(sessionId);
  if (!s) throw new Error('No such session');
  if (!s.transcript.length) {
    s.notes = { title: 'Empty session', summary: 'Nothing was transcribed in this session.', keyPoints: [], actionItems: [], questions: [], followUpEmail: '' };
    s.title ||= s.notes.title;
  } else {
    sendAll('notes-status', { id: sessionId, status: 'working' });
    const text = await ai.complete({ model: settings.get().chatModel, messages: prompts.notesMessages(s.transcript, store.getMode(s.modeId)), maxTokens: 2500 });
    s.notes = prompts.parseNotes(text);
    s.title = s.notes.title || s.title;
  }
  store.saveSession(s);
  sendAll('notes-status', { id: sessionId, status: 'done' });
  return s;
}

// ---------------------------------------------------------------- asking
async function ask({ question = '', action = null } = {}) {
  question = String(question || '').trim().slice(0, 4000);
  if (action && !prompts.ACTIONS[action]) throw new Error('unknown action');
  if (!question && !action) action = 'assist';
  const key = settings.apiKey().key;
  if (!key) { notifyError('Add an API key first (Dashboard, Settings).'); openDashboard('settings'); return null; }
  if (live.ask) live.ask.controller.abort();
  const s = settings.get();
  const id = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const controller = new AbortController();
  live.ask = { id, controller };
  showChat(false);
  const label = action ? prompts.ACTIONS[action].label : question;
  sendAll('answer-start', { id, label, action, question });
  broadcastState();
  resetInactivity();

  let shot = null;
  let answer = '';
  try {
    if (s.screenUse === 'required') {
      try {
        shot = await screenshot.capture(electron, [win.control, win.chat, win.dashboard]);
        sendAll('answer-screen', { id, width: shot.width, height: shot.height });
      } catch (e) {
        sendAll('toast', { kind: 'info', message: `No screenshot (${e.message}); answering from the conversation.` });
      }
    }
    const session = live.session;
    const mode = store.getMode(session?.modeId || s.activeModeId);
    const history = (session?.messages || []).map((m) => ({ role: m.role, content: m.content }));
    const messages = prompts.buildMessages({ mode, transcript: session?.transcript || [], history, question, action, screenshot: shot?.png, elapsedMs: elapsed() });
    const model = shot ? s.visionModel : s.smartMode ? s.smartModel : s.chatModel;
    for await (const delta of ai.chat({ model, messages, smart: s.smartMode, maxTokens: s.smartMode ? 6000 : 2500, signal: controller.signal })) {
      answer += delta;
      sendAll('answer-delta', { id, delta });
    }
    if (!answer.trim()) throw new Error('The model returned an empty answer. Try again or switch model in Settings.');
    if (session && live.session === session) {
      const t = Date.now();
      session.messages.push({ role: 'user', content: label, action, screenshot: !!shot, ts: t });
      session.messages.push({ role: 'assistant', content: answer, model, ts: t });
      store.saveSession(session);
    }
    sendAll('answer-done', { id, text: answer, model, screenshot: !!shot });
    return { id, text: answer, model, screenshot: !!shot };
  } catch (e) {
    if (controller.signal.aborted) { sendAll('answer-done', { id, text: answer, aborted: true }); return null; }
    sendAll('answer-error', { id, message: e.message });
    return null;
  } finally {
    if (live.ask?.id === id) live.ask = null;
    broadcastState();
  }
}

function askFromShortcut(action = null) {
  // Like Cluely's Ctrl+Enter: send what is typed, or Assist when the box is empty.
  if (!win.chat) return;
  if (action) { ask({ action }); return; }
  win.chat.webContents.send('submit');
}

// ---------------------------------------------------------------- files for modes
async function extractText(file) {
  const ext = path.extname(file).toLowerCase();
  const st = fs.statSync(file);
  if (st.size > 15 * 1024 * 1024) throw new Error('File is larger than 15 MB');
  if (ext === '.pdf') {
    return await new Promise((resolve, reject) => {
      execFile('pdftotext', ['-layout', '-enc', 'UTF-8', file, '-'], { maxBuffer: 20 * 1024 * 1024, timeout: 30000 }, (err, out) => {
        if (err) reject(new Error(err.code === 'ENOENT' ? 'Reading PDFs needs pdftotext (sudo apt install poppler-utils)' : `Could not read the PDF: ${err.message}`));
        else resolve(out);
      });
    });
  }
  if (ext === '.docx') {
    return await new Promise((resolve, reject) => {
      execFile('unzip', ['-p', file, 'word/document.xml'], { maxBuffer: 20 * 1024 * 1024 }, (err, xml) => {
        if (err) reject(new Error('Could not read the .docx file'));
        else resolve(xml.replace(/<\/w:p>/g, '\n').replace(/<[^>]+>/g, '').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'"));
      });
    });
  }
  const buf = fs.readFileSync(file);
  if (buf.includes(0)) throw new Error('That looks like a binary file. Use PDF, DOCX, TXT or Markdown.');
  return buf.toString('utf8');
}

// ---------------------------------------------------------------- IPC
function trusted(e) {
  const url = e.senderFrame?.url || '';
  return url.startsWith(`file://${RENDERER}`) || url.startsWith(`file://${encodeURI(RENDERER)}`);
}

function handle(channel, fn) {
  ipcMain.handle(channel, async (e, arg) => {
    if (!trusted(e)) throw new Error('untrusted sender');
    return fn(arg ?? {}, e);
  });
}

function setupIpc() {
  handle('get-state', () => publicState());
  handle('ask', (a) => ask(a));
  handle('cancel-ask', () => { live.ask?.controller.abort(); });
  handle('session-start', () => { const s = startSession(); return s ? s.id : null; });
  handle('session-stop', async () => (await stopSession())?.id || null);
  handle('chat-show', ({ focus }) => showChat(focus !== false));
  handle('chat-hide', () => hideChat());
  handle('chat-height', ({ height }) => setChatHeight(Number(height) || CHAT_MIN_H));
  handle('overlay-toggle', () => toggleOverlay());
  handle('open-dashboard', ({ route }) => openDashboard(route));
  handle('control-move-by', ({ dx, dy }) => moveControl(Number(dx) || 0, Number(dy) || 0));
  handle('control-drag', ({ x, y }) => {
    if (!win.control) return;
    const p = clampToScreen({ x: Math.round(x), y: Math.round(y) });
    win.control.setPosition(p.x, p.y); placeChat();
  });
  handle('control-drag-end', () => { if (win.control) settings.patch({ controlPosition: win.control.getBounds() }); });
  handle('control-bounds', () => win.control?.getBounds());
  handle('quit', () => { quitting = true; app.quit(); });

  handle('settings-patch', (changes) => {
    const allowed = ['language', 'screenUse', 'smartMode', 'captureMic', 'captureSystem', 'activeModeId', 'theme', 'opacity', 'baseUrl', 'chatModel', 'smartModel', 'visionModel', 'transcribeModel', 'shortcuts', 'finishedOnboarding'];
    const clean = Object.fromEntries(Object.entries(changes).filter(([k]) => allowed.includes(k)));
    if (clean.activeModeId && live.session) { live.session.modeId = clean.activeModeId; store.saveSession(live.session); }
    settings.patch(clean);
    registerGlobalShortcuts();
    broadcastState();
    return publicState();
  });
  handle('settings-provider', ({ provider }) => { settings.setProvider(provider); broadcastState(); return publicState(); });
  handle('settings-key', ({ key }) => { settings.setApiKey(key); broadcastState(); return publicState(); });
  handle('test-connection', async () => {
    const s = settings.get();
    const models = await ai.listModels();
    const missing = [s.chatModel, s.visionModel, s.transcribeModel].filter((m) => m && !models.includes(m));
    return { ok: true, count: models.length, missing, models };
  });
  handle('gnome-shortcuts', async ({ install }) => {
    if (install) await gnome.install(launcherCommand()); else await gnome.uninstall();
    settings.patch({ gnomeShortcutsInstalled: !!install });
    gnomeShortcuts = await gnome.installed();
    broadcastState();
    return gnomeShortcuts;
  });

  handle('modes-save', (m) => { const mode = store.saveMode(m); broadcastState(); return mode.id; });
  handle('modes-delete', ({ id }) => {
    store.deleteMode(id);
    if (settings.get().activeModeId === id) settings.patch({ activeModeId: store.listModes()[0].id });
    broadcastState();
  });
  handle('modes-add-file', async ({ id }, e) => {
    const parent = BrowserWindow.fromWebContents(e.sender);
    const picked = process.env.SAATHI_TEST_UPLOAD
      ? { canceled: false, filePaths: [process.env.SAATHI_TEST_UPLOAD] }
      : await dialog.showOpenDialog(parent, { properties: ['openFile'], filters: [{ name: 'Documents', extensions: ['pdf', 'docx', 'txt', 'md', 'markdown', 'csv', 'json'] }] });
    if (picked.canceled || !picked.filePaths[0]) return null;
    const text = await extractText(picked.filePaths[0]);
    const { file } = store.addModeFile(id, path.basename(picked.filePaths[0]), text);
    broadcastState();
    return { name: file.name, chars: file.chars, truncated: file.truncated };
  });
  handle('modes-remove-file', ({ id, fileId }) => { store.removeModeFile(id, fileId); broadcastState(); });

  handle('sessions-list', () => store.listSessions());
  handle('sessions-get', ({ id }) => store.getSession(id));
  handle('sessions-delete', ({ id }) => { if (live.session?.id === id) throw new Error('Stop the session first'); store.deleteSession(id); });
  handle('sessions-notes', ({ id }) => generateNotes(id));
  handle('sessions-rename', ({ id, title }) => { const s = store.getSession(id); if (s) { s.title = String(title).slice(0, 120); store.saveSession(s); } });
  handle('ask-past', async ({ question, id }) => {
    const sessions = id ? [store.getSession(id)].filter(Boolean) : store.listSessions().slice(0, 40).map((x) => store.getSession(x.id)).filter(Boolean);
    const msgs = id && sessions[0]
      ? [{ role: 'system', content: `Answer questions about this meeting using only its transcript and notes.\n\nNotes: ${JSON.stringify(sessions[0].notes || {})}\n\nTranscript:\n${prompts.transcriptText(sessions[0].transcript, 60000)}` }, { role: 'user', content: String(question) }]
      : prompts.pastMessages(String(question), sessions);
    return ai.complete({ model: settings.get().chatModel, messages: msgs, maxTokens: 1500 });
  });
}

// ---------------------------------------------------------------- tray, commands, lifecycle
function createTray() {
  if (process.env.SAATHI_ISOLATED) return; // headless test session has no tray host
  try {
    tray = new Tray(nativeImage.createFromPath(ICON).resize({ width: 22, height: 22 }));
    const menu = () => Menu.buildFromTemplate([
      { label: live.session ? 'Stop listening' : 'Start listening', click: toggleSession },
      { label: 'Show / hide overlay', click: toggleOverlay },
      { label: 'Open dashboard', click: () => openDashboard() },
      { type: 'separator' },
      { label: 'Quit Saathi', click: () => { quitting = true; app.quit(); } },
    ]);
    tray.setToolTip('Saathi');
    tray.setContextMenu(menu());
    app.on('saathi-state', () => tray?.setContextMenu(menu()));
  } catch (e) { console.warn('[saathi] no tray:', e.message); }
}

function runCommand(argv) {
  const cmd = argv.find((a) => COMMANDS.includes(a));
  switch (cmd) {
    case '--assist': ask({ action: 'assist' }); break;
    case '--say': ask({ action: 'say' }); break;
    case '--followup': ask({ action: 'followup' }); break;
    case '--recap': ask({ action: 'recap' }); break;
    case '--toggle': toggleOverlay(); break;
    case '--session': toggleSession(); break;
    case '--quit': quitting = true; app.quit(); break;
    case '--dashboard':
    default: if (!cmd) { if (!win.control?.isVisible()) win.control?.showInactive(); openDashboard(); } else openDashboard();
  }
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', (_e, argv) => runCommand(argv));
  app.whenReady().then(() => {
    settings = new Settings(app.getPath('userData'));
    store = new Store(app.getPath('userData'));
    ai = new AiClient(() => ({ baseUrl: settings.get().baseUrl, key: settings.apiKey().key }));
    if (process.platform === 'linux') gnome.installed().then((v) => { gnomeShortcuts = v; broadcastState(); });
    setupIpc();
    createControl();
    createChat();
    createDashboard();
    createTray();
    registerGlobalShortcuts();
    if (process.env.SAATHI_TEST_PAGE) {
      win.testPage = new BrowserWindow({ x: 0, y: 0, width: 1280, height: 800, show: false, frame: false, webPreferences: { sandbox: true } });
      win.testPage.loadFile(process.env.SAATHI_TEST_PAGE).then(() => win.testPage?.showInactive());
    }
    const cmd = process.argv.find((a) => COMMANDS.includes(a));
    if (cmd && cmd !== '--dashboard') setTimeout(() => runCommand(process.argv), 1500);
  });
  app.on('before-quit', () => { quitting = true; for (const c of live.captures) c.stop(); });
  app.on('will-quit', () => globalShortcut.unregisterAll());
  app.on('window-all-closed', () => app.quit());
}

