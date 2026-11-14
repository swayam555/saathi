const S = window.saathi;
const main = document.getElementById('main');
let state = null;
let route = 'sessions';
let modeEditing = null;
const notesWorking = new Set();

// tiny DOM builder (text is always set as text, never as HTML)
function h(tag, attrs = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === undefined || v === null || v === false) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'class') el.className = v;
    else if (k === 'value') el.value = v;
    else if (k === 'checked') el.checked = !!v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const c of kids.flat()) if (c !== null && c !== undefined && c !== false) el.append(c instanceof Node ? c : String(c));
  return el;
}
const md = (text) => { const d = h('div', { class: 'md' }); window.renderMarkdown(d, text); return d; };
const when = (t) => new Date(t).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
const dur = (a, b) => { const m = Math.max(0, Math.round(((b || Date.now()) - a) / 60000)); return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${m % 60} min`; };
const ts = (ms) => { const s = Math.round(ms / 1000); return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`; };
function toast(message, kind = 'error') {
  const d = h('div', { class: `toast ${kind === 'info' ? 'info' : ''}` }, message);
  document.body.append(d);
  setTimeout(() => d.remove(), 6000);
}
async function guard(btn, fn) {
  const label = btn?.textContent;
  if (btn) { btn.disabled = true; btn.textContent = 'Working…'; }
  try { return await fn(); } catch (e) { toast(e.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '')); return undefined; } finally { if (btn) { btn.disabled = false; btn.textContent = label; } }
}

function go(r) {
  route = r;
  for (const b of document.querySelectorAll('nav [data-page]')) b.classList.toggle('on', r === b.dataset.page || (b.dataset.page === 'sessions' && r.startsWith('session/')));
  render();
}

async function render() {
  const r = route;
  let page;
  if (r === 'sessions') page = await pageSessions();
  else if (r.startsWith('session/')) page = await pageSession(r.slice(8));
  else if (r === 'ask') page = pageAsk();
  else if (r === 'modes') page = pageModes();
  else if (r === 'settings') page = pageSettings();
  else page = pageHelp();
  if (r !== route) return; // navigated away while loading
  main.replaceChildren(page);
}

// ---------------------------------------------------------------- sessions
function setupBanner() {
  if (state.hasKey) return null;
  return h('div', { class: 'card banner' },
    h('div', { class: 't' }, 'One step to get started: add a free AI key'),
    h('p', { class: 'meta' }, 'Saathi uses Groq\'s free tier for live transcription (Whisper large-v3) and answers. Create a key at console.groq.com/keys and paste it in Settings.'),
    h('button', { class: 'btn primary', onclick: () => go('settings') }, 'Open Settings'));
}

async function pageSessions() {
  const list = await S.call('sessions-list');
  const live = state.session;
  const wrap = h('div', {},
    h('h1', {}, 'Sessions'),
    h('p', { class: 'sub' }, 'Every time you press Listen, Saathi keeps the transcript, the answers it gave, and writes notes when you stop.'),
    setupBanner());
  const items = h('div', { class: 'list' });
  if (!list.length) items.append(h('div', { class: 'empty' }, 'No sessions yet. Press Listen on the floating pill (or Start listening here) when your meeting starts.'));
  for (const s of list) {
    const isLive = live && live.id === s.id;
    items.append(h('div', { class: 'card item', 'data-session': s.id, onclick: () => go(`session/${s.id}`) },
      h('div', { class: 'row' },
        h('span', { class: 't' }, isLive ? 'Live session' : s.title),
        isLive ? h('span', { class: 'pill live' }, 'Recording') : null,
        h('span', { class: 'meta', style: 'margin-left:auto' }, `${when(s.startedAt)} · ${dur(s.startedAt, s.endedAt)}`)),
      s.summary ? h('div', { class: 'meta', style: 'margin-top:6px' }, s.summary) : h('div', { class: 'meta', style: 'margin-top:6px' }, `${s.lines} transcript lines · ${s.messages / 2} answers`)));
  }
  wrap.append(items);
  return wrap;
}

async function pageSession(id) {
  const s = await S.call('sessions-get', { id });
  if (!s) return h('div', { class: 'empty' }, 'That session was deleted.');
  const isLive = state.session?.id === id;
  const mode = state.modes.find((m) => m.id === s.modeId);
  let tab = 'notes';
  const body = h('div');

  const title = h('input', { type: 'text', value: s.title || (isLive ? 'Live session' : 'Untitled session'), style: 'font-size:19px;font-weight:700;background:transparent;border-color:transparent;padding:4px 6px;margin-left:-6px',
    onchange: (e) => S.call('sessions-rename', { id, title: e.target.value }) });

  const tabs = h('div', { class: 'tabs2' });
  const tabNames = [['notes', 'Notes'], ['transcript', `Transcript (${s.transcript.length})`], ['answers', `AI answers (${s.messages.length / 2})`]];
  function paint() {
    tabs.replaceChildren(...tabNames.map(([k, label]) => h('button', { class: tab === k ? 'on' : '', onclick: () => { tab = k; paint(); } }, label)));
    body.replaceChildren(tab === 'notes' ? notesView(s, isLive) : tab === 'transcript' ? transcriptView(s) : answersView(s));
  }
  paint();

  const askBox = h('input', { type: 'text', placeholder: 'Ask anything about this meeting… e.g. "What did they say about pricing?"' });
  const askOut = h('div', { class: 'answer' });
  const askBtn = h('button', { class: 'btn primary', onclick: async () => {
    if (!askBox.value.trim()) return;
    const a = await guard(askBtn, () => S.call('ask-past', { id, question: askBox.value }));
    if (a !== undefined) askOut.replaceChildren(h('div', { class: 'card' }, md(a)));
  } }, 'Ask');
  askBox.addEventListener('keydown', (e) => { if (e.key === 'Enter') askBtn.click(); });

  return h('div', {},
    h('div', { class: 'row' }, title,
      isLive ? h('span', { class: 'pill live' }, 'Recording') : null),
    h('div', { class: 'meta' }, `${when(s.startedAt)} · ${dur(s.startedAt, s.endedAt)} · Mode: ${mode?.name || 'General'}`),
    h('div', { class: 'row', style: 'margin-top:12px' },
      askBox, askBtn),
    askOut,
    tabs, body,
    h('div', { class: 'row', style: 'margin-top:24px' },
      h('button', { class: 'btn', onclick: () => go('sessions') }, '← All sessions'),
      h('span', { style: 'flex:1' }),
      !isLive ? h('button', { class: 'btn danger', onclick: async (e) => { if (await guard(e.target, () => S.call('sessions-delete', { id })) !== undefined) go('sessions'); } }, 'Delete session') : null));
}

function notesView(s, isLive) {
  if (isLive) return h('div', { class: 'empty' }, 'Notes are written when you stop listening.');
  if (notesWorking.has(s.id) || !s.notes) {
    return h('div', { class: 'card' }, notesWorking.has(s.id) ? [h('span', { class: 'spin' }), ' Writing notes…'] : [
      'No notes yet. ', h('button', { class: 'btn', onclick: (e) => regen(e.target, s.id) }, 'Write notes')]);
  }
  const n = s.notes;
  const sec = (label, arr) => (arr.length ? h('div', { class: 'card' }, h('div', { class: 't' }, label), h('ul', { class: 'n' }, arr.map((x) => h('li', {}, x)))) : null);
  const text = [`# ${n.title}`, '', n.summary, '', '## Key points', ...n.keyPoints.map((x) => `- ${x}`), '', '## Action items', ...n.actionItems.map((x) => `- ${x}`), '', '## Questions', ...n.questions.map((x) => `- ${x}`)].join('\n');
  return h('div', {},
    h('div', { class: 'card' }, h('div', { class: 't' }, 'Summary'), h('p', { style: 'margin:6px 0 0;line-height:1.55' }, n.summary)),
    sec('Key points', n.keyPoints), sec('Action items / next steps', n.actionItems), sec('Questions raised', n.questions),
    n.followUpEmail ? h('div', { class: 'card' }, h('div', { class: 't' }, 'Follow-up email'), h('pre', { style: 'white-space:pre-wrap;font:inherit;line-height:1.5;margin:6px 0 0' }, n.followUpEmail)) : null,
    h('div', { class: 'row' },
      h('button', { class: 'btn', onclick: (e) => { navigator.clipboard.writeText(text); e.target.textContent = 'Copied'; } }, 'Copy notes as Markdown'),
      h('button', { class: 'btn', onclick: (e) => regen(e.target, s.id) }, 'Rewrite notes')));
}

async function regen(btn, id) {
  notesWorking.add(id);
  await guard(btn, () => S.call('sessions-notes', { id }));
  notesWorking.delete(id);
  render();
}

function transcriptView(s) {
  if (!s.transcript.length) return h('div', { class: 'empty' }, 'Nothing was transcribed.');
  return h('div', { class: 'card' },
    h('div', { class: 'row', style: 'justify-content:flex-end' }, h('button', { class: 'btn', onclick: (e) => {
      navigator.clipboard.writeText(s.transcript.map((l) => `[${ts(l.startMs)}] ${l.role === 'me' ? 'Me' : 'Them'}: ${l.text}`).join('\n'));
      e.target.textContent = 'Copied';
    } }, 'Copy transcript')),
    s.transcript.map((l) => h('div', { class: 'line' }, h('span', { class: 'ts' }, ts(l.startMs)), h('span', { class: `who ${l.role}` }, l.role === 'me' ? 'Me' : 'Them'), h('span', {}, l.text))));
}

function answersView(s) {
  if (!s.messages.length) return h('div', { class: 'empty' }, 'You did not ask Saathi anything in this session.');
  const out = h('div');
  for (let i = 0; i < s.messages.length; i += 2) {
    const qm = s.messages[i];
    const am = s.messages[i + 1];
    out.append(h('div', { class: 'card' },
      h('div', { class: 'row meta' }, h('b', { style: 'color:#c9d2ff' }, qm.content), qm.screenshot ? h('span', { class: 'pill' }, 'Viewed screen') : null, h('span', { style: 'margin-left:auto' }, new Date(qm.ts).toLocaleTimeString())),
      am ? h('div', { style: 'margin-top:8px' }, md(am.content)) : null));
  }
  return out;
}

// ---------------------------------------------------------------- ask past meetings
function pageAsk() {
  const box = h('textarea', { placeholder: 'e.g. "What did I promise to send the client last week?" or "Summarise every interview I did this month."', style: 'min-height:80px' });
  const out = h('div', { class: 'answer' });
  const btn = h('button', { class: 'btn primary', onclick: async () => {
    if (!box.value.trim()) return;
    const a = await guard(btn, () => S.call('ask-past', { question: box.value }));
    if (a !== undefined) out.replaceChildren(h('div', { class: 'card' }, md(a)));
  } }, 'Ask');
  return h('div', {}, h('h1', {}, 'Ask your meetings'), h('p', { class: 'sub' }, 'Questions are answered from the notes of your last 40 sessions.'), setupBanner(), box, h('div', { style: 'margin-top:10px' }, btn), out);
}

// ---------------------------------------------------------------- modes
function pageModes() {
  const wrap = h('div', {}, h('h1', {}, 'Modes'),
    h('p', { class: 'sub' }, 'A mode is extra context for a kind of meeting: your instructions plus files such as a resume, a pitch deck or product notes. The active mode is used for every answer.'));
  const active = state.settings.activeModeId;
  for (const m of state.modes) {
    const editing = modeEditing === m.id;
    if (!editing) {
      wrap.append(h('div', { class: 'card', 'data-mode': m.id },
        h('div', { class: 'row' }, h('span', { class: 't' }, m.name), m.id === active ? h('span', { class: 'pill', style: 'background:rgba(124,156,255,.18);color:#dbe4ff' }, 'Active') : null,
          h('span', { style: 'flex:1' }),
          m.id !== active ? h('button', { class: 'btn', onclick: () => S.call('settings-patch', { activeModeId: m.id }) }, 'Use this mode') : null,
          h('button', { class: 'btn', onclick: () => { modeEditing = m.id; render(); } }, 'Edit')),
        h('div', { class: 'meta', style: 'margin-top:6px' }, m.instructions ? m.instructions.slice(0, 220) + (m.instructions.length > 220 ? '…' : '') : 'No extra instructions.'),
        m.files.length ? h('div', { class: 'meta', style: 'margin-top:6px' }, `Files: ${m.files.map((f) => f.name).join(', ')}`) : null));
      continue;
    }
    const name = h('input', { type: 'text', value: m.name, 'aria-label': 'Mode name' });
    const ins = h('textarea', { value: m.instructions, placeholder: 'Tell Saathi who you are in these meetings, what you want help with, and how answers should sound.', 'aria-label': 'Instructions' });
    const files = h('div', {}, m.files.length ? m.files.map((f) => h('div', { class: 'file' }, h('span', {}, f.name), h('span', { class: 'meta' }, `${f.chars.toLocaleString()} characters${f.truncated ? ' (only the first 60,000 are used)' : ''}`), h('span', { style: 'flex:1' }),
      h('button', { class: 'btn', onclick: () => S.call('modes-remove-file', { id: m.id, fileId: f.id }) }, 'Remove'))) : h('div', { class: 'meta' }, 'No files yet.'));
    wrap.append(h('div', { class: 'card', 'data-mode': m.id },
      h('label', { class: 'f' }, 'Name'), name,
      h('label', { class: 'f' }, 'Instructions'), ins,
      h('label', { class: 'f' }, 'Files (PDF, DOCX, TXT, Markdown)'), files,
      h('div', { class: 'row', style: 'margin-top:12px' },
        h('button', { class: 'btn primary', onclick: async (e) => { if (await guard(e.target, () => S.call('modes-save', { id: m.id, name: name.value, instructions: ins.value })) !== undefined) { modeEditing = null; render(); } } }, 'Save'),
        h('button', { class: 'btn', onclick: async (e) => { await S.call('modes-save', { id: m.id, name: name.value, instructions: ins.value }); const r = await guard(e.target, () => S.call('modes-add-file', { id: m.id })); if (r) toast(`Added ${r.name} (${r.chars.toLocaleString()} characters)`, 'info'); } }, 'Add file…'),
        h('button', { class: 'btn', onclick: () => { modeEditing = null; render(); } }, 'Cancel'),
        h('span', { style: 'flex:1' }),
        h('button', { class: 'btn danger', onclick: async (e) => { if (await guard(e.target, () => S.call('modes-delete', { id: m.id })) !== undefined) { modeEditing = null; } } }, 'Delete mode'))));
  }
  wrap.append(h('button', { class: 'btn primary', onclick: async () => { const id = await S.call('modes-save', { name: 'New mode', instructions: '' }); modeEditing = id; render(); } }, '+ New mode'));
  return wrap;
}

// ---------------------------------------------------------------- settings
function sw(label, desc, checked, onchange) {
  return h('div', { class: 'switch' }, h('div', {}, h('div', {}, label), h('div', { class: 'd' }, desc)),
    h('input', { type: 'checkbox', checked, onchange: (e) => onchange(e.target.checked), 'aria-label': label }));
}

function pageSettings() {
  const s = state.settings;
  const p = state.providers[s.provider];
  const keySrc = { environment: 'from the SAATHI_API_KEY / GROQ_API_KEY environment variable', saved: 'saved on this computer', bolo: 'found in Bolo\'s settings on this computer', none: 'not set' }[state.keySource];
  const key = h('input', { type: 'password', placeholder: state.hasKey ? '•••••••• (saved; paste a new one to replace)' : 'Paste your API key', 'aria-label': 'API key' });
  const status = h('span', { class: 'meta' });
  const models = ['chatModel', 'smartModel', 'visionModel', 'transcribeModel'];
  const labels = { chatModel: 'Answer model', smartModel: 'Smart mode model', visionModel: 'Screen (vision) model', transcribeModel: 'Transcription model' };
  const inputs = Object.fromEntries(models.map((k) => [k, h('input', { type: 'text', value: s[k], 'aria-label': labels[k] })]));
  const base = h('input', { type: 'text', value: s.baseUrl, 'aria-label': 'Server URL' });
  const lang = h('select', { 'aria-label': 'Language', onchange: (e) => S.call('settings-patch', { language: e.target.value }) },
    [['auto', 'Detect automatically'], ['en', 'English'], ['hi', 'Hindi'], ['es', 'Spanish'], ['fr', 'French'], ['de', 'German'], ['pt', 'Portuguese'], ['zh', 'Chinese'], ['ja', 'Japanese'], ['ko', 'Korean'], ['ar', 'Arabic'], ['ru', 'Russian'], ['it', 'Italian']]
      .map(([v, l]) => h('option', { value: v, selected: s.language === v ? 'selected' : null }, l)));

  return h('div', {},
    h('h1', {}, 'Settings'),
    h('h2', {}, 'AI provider'),
    h('div', { class: 'card' },
      h('label', { class: 'f' }, 'Provider'),
      h('select', { 'aria-label': 'Provider', onchange: (e) => S.call('settings-provider', { provider: e.target.value }) },
        Object.entries(state.providers).map(([k, v]) => h('option', { value: k, selected: k === s.provider ? 'selected' : null }, v.label))),
      h('label', { class: 'f' }, 'API key ', h('span', { class: state.hasKey ? 'key-ok' : 'key-bad' }, `(${keySrc})`)),
      h('div', { class: 'row' }, key,
        h('button', { class: 'btn primary', onclick: async (e) => { if (!key.value.trim()) return; await guard(e.target, () => S.call('settings-key', { key: key.value })); key.value = ''; toast('Key saved', 'info'); } }, 'Save key')),
      p.keyUrl ? h('div', { class: 'meta', style: 'margin-top:6px' }, `Get a key: ${p.keyUrl}`) : null,
      h('details', { style: 'margin-top:12px' }, h('summary', { class: 'meta', style: 'cursor:pointer' }, 'Server and models'),
        h('label', { class: 'f' }, 'Server URL (OpenAI-compatible)'), base,
        h('div', { class: 'grid2' }, models.map((k) => h('div', {}, h('label', { class: 'f' }, labels[k]), inputs[k]))),
        h('div', { style: 'margin-top:10px' }, h('button', { class: 'btn', onclick: async (e) => {
          await guard(e.target, () => S.call('settings-patch', { baseUrl: base.value.trim(), ...Object.fromEntries(models.map((k) => [k, inputs[k].value.trim()])) }));
          toast('Saved', 'info');
        } }, 'Save models'))),
      h('div', { class: 'row', style: 'margin-top:12px' },
        h('button', { class: 'btn', onclick: async (e) => {
          const r = await guard(e.target, () => S.call('test-connection'));
          if (r) status.replaceChildren(h('span', { class: r.missing.length ? 'key-bad' : 'key-ok' }, r.missing.length ? `Connected, but these models are not available: ${r.missing.join(', ')}` : `Connected. ${r.count} models available, all configured models found.`));
        } }, 'Test connection'), status)),

    h('h2', {}, 'Listening'),
    h('div', { class: 'card' },
      sw('Microphone ("Me")', 'Your voice from the default microphone.', s.captureMic, (v) => S.call('settings-patch', { captureMic: v })),
      sw('Computer audio ("Them")', 'Everything your computer plays, so the other people in Zoom, Meet, Teams or a browser tab are heard. Saathi never joins the call.', s.captureSystem, (v) => S.call('settings-patch', { captureSystem: v })),
      h('label', { class: 'f' }, 'Spoken language'), lang,
      h('div', { class: 'meta', style: 'margin-top:6px' }, 'Pick the language if you know it: it is more accurate than detection for short sentences.')),

    h('h2', {}, 'Answers'),
    h('div', { class: 'card' },
      sw('Screen context', 'Attach a screenshot of your screen to each question, so Saathi can read code, questions and slides. Saathi\'s own windows are hidden in the screenshot.', s.screenUse === 'required', (v) => S.call('settings-patch', { screenUse: v ? 'required' : 'off' })),
      sw('Smart mode', 'Deeper reasoning for code and hard problems. Slower.', s.smartMode, (v) => S.call('settings-patch', { smartMode: v }))),

    h('h2', {}, 'Keyboard shortcuts'),
    h('div', { class: 'card' },
      state.wayland
        ? h('div', {},
          h('p', { style: 'margin:0 0 8px' }, 'On Wayland, apps cannot listen to keys system-wide. Saathi can add GNOME shortcuts that work in every app:'),
          h('table', { class: 'kb' }, state.shortcutBindings.map((b) => h('tr', {}, h('td', {}, h('kbd', {}, b.binding.replace(/</g, '').replace(/>/g, '+').replace('Return', 'Enter').replace('backslash', '\\'))), h('td', {}, b.name.replace('Saathi: ', ''))))),
          h('div', { class: 'row', style: 'margin-top:10px' },
            state.gnomeShortcuts
              ? [h('span', { class: 'key-ok' }, 'Installed.'), h('button', { class: 'btn', onclick: (e) => guard(e.target, () => S.call('gnome-shortcuts', { install: false })) }, 'Remove them')]
              : h('button', { class: 'btn primary', onclick: (e) => guard(e.target, () => S.call('gnome-shortcuts', { install: true })) }, 'Add GNOME shortcuts')))
        : h('p', { style: 'margin:0' }, 'Global shortcuts are active (X11). See "Shortcuts & help".')),
  );
}

function pageHelp() {
  const sc = state.settings.shortcuts;
  const pretty = (a) => a.replace('CommandOrControl', 'Ctrl').replace('Enter', '↵');
  const rows = [['ask', 'Ask: send what you typed, or Assist if the box is empty'], ['toggleVisibility', 'Show / hide Saathi'], ['toggleSession', 'Start / stop listening'], ['clear', 'Clear answers'],
    ['moveUp', 'Move the overlay up'], ['moveDown', 'Move down'], ['moveLeft', 'Move left'], ['moveRight', 'Move right'], ['scrollUp', 'Scroll the answer up'], ['scrollDown', 'Scroll down']];
  return h('div', {}, h('h1', {}, 'Shortcuts & help'),
    h('div', { class: 'card' }, h('div', { class: 't' }, 'Inside Saathi' + (state.wayland ? '' : ' (and everywhere, on X11)')),
      h('table', { class: 'kb' }, rows.map(([k, d]) => h('tr', {}, h('td', {}, h('kbd', {}, pretty(sc[k]))), h('td', {}, d))))),
    state.wayland ? h('div', { class: 'card' }, h('div', { class: 't' }, 'Everywhere (GNOME shortcuts, add them in Settings)'),
      h('table', { class: 'kb' }, state.shortcutBindings.map((b) => h('tr', {}, h('td', {}, h('kbd', {}, b.binding.replace(/</g, '').replace(/>/g, '+').replace('Return', 'Enter').replace('backslash', '\\'))), h('td', {}, b.name.replace('Saathi: ', '')))))) : null,
    h('div', { class: 'card' }, h('div', { class: 't' }, 'How it works'),
      h('ul', { class: 'n' },
        h('li', {}, 'Press Listen. Saathi transcribes your microphone ("Me") and your computer\'s audio ("Them") live. It never joins the meeting.'),
        h('li', {}, 'Press Assist, "What should I say?", "Follow-up questions" or "Recap", or type a question. With screen context on, Saathi also reads your screen.'),
        h('li', {}, 'Press Stop. Notes (summary, key points, action items, follow-up email) appear here.'),
        h('li', {}, 'Use headphones in meetings: without them the microphone also hears the other person. Saathi removes most of that echo, not all of it.'),
        h('li', {}, 'Privacy: audio clips and screenshots are sent only to the AI provider you chose, only while listening or when you ask. Sessions are stored on this computer only.'),
        h('li', {}, 'Screen sharing: on Linux no app can hide its window from a screen share. If you share your whole screen, others will see Saathi. Share a single window instead.'))));
}

// ---------------------------------------------------------------- wiring
for (const b of document.querySelectorAll('nav [data-page]')) b.onclick = () => go(b.dataset.page);
document.getElementById('quit').onclick = () => S.call('quit');
document.getElementById('start').onclick = async (e) => {
  e.target.disabled = true;
  try { const id = state.session ? await S.call('session-stop') : await S.call('session-start'); if (id && !state.session) go(`session/${id}`); } finally { e.target.disabled = false; }
};

function paintNav() {
  const b = document.getElementById('start');
  b.textContent = state.session ? 'Stop listening' : 'Start listening';
  b.classList.toggle('on', !!state.session);
  document.getElementById('ver').textContent = `Saathi ${state.version}`;
}

let lastKey = '';
S.on('state', (s) => {
  state = s;
  paintNav();
  // re-render only when something shown here changed (not on every voice-activity blip)
  const key = JSON.stringify([s.settings, s.modes, s.hasKey, s.keySource, s.session?.id, s.gnomeShortcuts]);
  if (key !== lastKey) { lastKey = key; if (!(route === 'settings' && document.activeElement?.tagName === 'INPUT')) render(); }
});
S.on('navigate', (r) => go(r));
S.on('session-ended', ({ id }) => { notesWorking.add(id); go(`session/${id}`); });
S.on('notes-status', ({ id, status }) => { if (status === 'working') notesWorking.add(id); else notesWorking.delete(id); if (route === `session/${id}` || route === 'sessions') render(); });
S.on('transcript-line', () => { if (route === `session/${state.session?.id}` && !['INPUT', 'TEXTAREA'].includes(document.activeElement?.tagName)) render(); });
S.on('toast', ({ kind, message }) => toast(message, kind));
S.call('get-state').then((s) => { state = s; lastKey = JSON.stringify([s.settings, s.modes, s.hasKey, s.keySource, s.session?.id, s.gnomeShortcuts]); paintNav(); render(); });
