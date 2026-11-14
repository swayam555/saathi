const $ = (id) => document.getElementById(id);
const S = window.saathi;
const content = $('content');
const q = $('q');
let state = null;
let tab = 'answers';
const turns = []; // { id, label, text, done, error, screen, model, el }
let transcript = [];
let pendingRender = null;
let stickToBottom = true;

function fmtTs(ms) {
  const s = Math.max(0, Math.round(ms / 1000));
  return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
}

// ---------- layout: the window grows with its content (main clamps it)
function fit() {
  const h = $('root').scrollHeight + 8;
  S.call('chat-height', { height: h });
}
new ResizeObserver(fit).observe($('root'));

function scrollEnd(force) {
  if (force || stickToBottom) content.scrollTop = content.scrollHeight;
}
content.addEventListener('scroll', () => {
  stickToBottom = content.scrollHeight - content.scrollTop - content.clientHeight < 40;
});

// ---------- answers
function turnEl(t) {
  const el = document.createElement('div');
  el.className = 'turn';
  el.dataset.id = t.id;
  el.innerHTML = '<div class="q"><span class="label"></span><span class="badge screen" hidden>Viewed screen</span><button class="copy-answer" hidden>Copy</button></div><div class="md answer"></div>';
  el.querySelector('.label').textContent = t.label;
  el.querySelector('.copy-answer').onclick = (e) => {
    navigator.clipboard.writeText(t.text);
    e.target.textContent = 'Copied';
    setTimeout(() => { e.target.textContent = 'Copy'; }, 1500);
  };
  t.el = el;
  return el;
}

function paintTurn(t) {
  const ans = t.el.querySelector('.answer');
  t.el.querySelector('.screen').hidden = !t.screen;
  t.el.querySelector('.copy-answer').hidden = !t.done || !t.text;
  if (t.error) {
    ans.innerHTML = '';
    if (t.text) window.renderMarkdown(ans, t.text);
    const e = document.createElement('div');
    e.className = 'err';
    e.textContent = t.error;
    ans.appendChild(e);
  } else if (!t.text) {
    ans.innerHTML = '<div class="thinking"><span></span><span></span><span></span></div>';
  } else {
    window.renderMarkdown(ans, t.text);
  }
}

function renderAnswers() {
  content.innerHTML = '';
  if (!turns.length) return;
  for (const t of turns) { content.appendChild(t.el || turnEl(t)); paintTurn(t); }
  scrollEnd(true);
}

function renderTranscript() {
  content.innerHTML = '';
  if (!transcript.length) {
    content.innerHTML = `<div class="empty">${state?.session ? 'Listening… lines appear here a moment after someone speaks.' : 'Press Listen on the pill to transcribe your meeting.'}</div>`;
    return;
  }
  for (const l of transcript) content.appendChild(lineEl(l));
  scrollEnd(true);
}

function lineEl(l) {
  const d = document.createElement('div');
  d.className = 'line';
  d.dataset.id = l.id || '';
  d.innerHTML = '<span class="ts"></span><span class="who"></span><span class="text"></span>';
  d.querySelector('.ts').textContent = fmtTs(l.startMs);
  d.querySelector('.who').textContent = l.role === 'me' ? 'Me' : 'Them';
  d.querySelector('.who').classList.add(l.role);
  d.querySelector('.text').textContent = l.text;
  return d;
}

function render() {
  const showTabs = !!state?.session || transcript.length > 0;
  $('tabs').hidden = !showTabs;
  if (!showTabs) tab = 'answers';
  for (const b of document.querySelectorAll('.tab')) b.classList.toggle('on', b.dataset.tab === tab);
  $('nLines').textContent = transcript.length ? `(${transcript.length})` : '';
  if (tab === 'answers') renderAnswers(); else renderTranscript();
}

function renderToggles() {
  const s = state.settings;
  $('screen').classList.toggle('on', s.screenUse === 'required');
  $('screen').title = s.screenUse === 'required' ? 'Screen context is ON: each question includes a screenshot. Click to turn off.' : 'Screen context is OFF. Click to include a screenshot with each question.';
  $('smart').classList.toggle('on', !!s.smartMode);
  const asking = !!state.asking;
  $('send').classList.toggle('stop', asking);
  $('send').title = asking ? 'Stop the answer' : 'Send (Ctrl+Enter)';
  const sel = $('mode');
  const cur = state.session?.modeId || s.activeModeId;
  sel.innerHTML = '';
  for (const m of state.modes) {
    const o = document.createElement('option');
    o.value = m.id; o.textContent = m.name; o.selected = m.id === cur;
    sel.appendChild(o);
  }
}

// ---------- actions
async function send(action) {
  if (state?.asking && !action) { S.call('cancel-ask'); return; }
  const question = q.value.trim();
  q.value = '';
  autoGrow();
  tab = 'answers';
  await S.call('ask', { question, action: action || (question ? null : 'assist') });
}

for (const b of document.querySelectorAll('[data-action]')) b.onclick = () => send(b.dataset.action);
$('send').onclick = () => send();
$('close').onclick = () => S.call('chat-hide');
$('screen').onclick = () => S.call('settings-patch', { screenUse: state.settings.screenUse === 'required' ? 'off' : 'required' });
$('smart').onclick = () => S.call('settings-patch', { smartMode: !state.settings.smartMode });
$('mode').onchange = (e) => S.call('settings-patch', { activeModeId: e.target.value });
for (const b of document.querySelectorAll('.tab')) b.onclick = () => { tab = b.dataset.tab; render(); };

function autoGrow() {
  q.style.height = 'auto';
  q.style.height = `${Math.min(110, q.scrollHeight + 2)}px`;
  q.style.overflowY = q.scrollHeight > 110 ? 'auto' : 'hidden';
}
q.addEventListener('input', autoGrow);
q.addEventListener('keydown', (e) => {
  // Enter sends, Shift+Enter is a new line. (Ctrl+Enter is handled by the app shortcut.)
  if (e.key === 'Enter' && !e.shiftKey && !e.ctrlKey && !e.metaKey && !e.isComposing) { e.preventDefault(); send(); }
  if (e.key === 'Escape') { if (q.value) q.value = ''; else S.call('chat-hide'); }
});

// ---------- events from main
S.on('state', (s) => {
  const hadSession = !!state?.session;
  const before = state?.session?.id;
  state = s;
  if (s.session && s.session.id !== before) {
    transcript = s.session.transcript.slice();
    if (!hadSession) { turns.length = 0; }
  }
  renderToggles();
  render();
});
S.on('transcript-line', (l) => {
  transcript.push(l);
  if (tab === 'transcript') {
    if (content.querySelector('.empty')) content.innerHTML = '';
    content.appendChild(lineEl(l)); scrollEnd();
  }
  $('nLines').textContent = `(${transcript.length})`;
  $('tabs').hidden = false;
});
S.on('transcript-retract', (l) => {
  transcript = transcript.filter((x) => x.id !== l.id);
  content.querySelector(`.line[data-id="${CSS.escape(l.id)}"]`)?.remove();
  $('nLines').textContent = transcript.length ? `(${transcript.length})` : '';
});
S.on('answer-start', ({ id, label }) => {
  turns.push({ id, label, text: '', done: false });
  if (turns.length > 30) turns.shift();
  tab = 'answers';
  render();
});
S.on('answer-screen', ({ id }) => {
  const t = turns.find((x) => x.id === id);
  if (t) { t.screen = true; paintTurn(t); }
});
S.on('answer-delta', ({ id, delta }) => {
  const t = turns.find((x) => x.id === id);
  if (!t) return;
  t.text += delta;
  if (!pendingRender) {
    pendingRender = requestAnimationFrame(() => {
      pendingRender = null;
      if (t.el && tab === 'answers') { paintTurn(t); scrollEnd(); }
    });
  }
});
S.on('answer-done', ({ id, text, model, aborted }) => {
  const t = turns.find((x) => x.id === id);
  if (!t) return;
  t.done = true;
  t.text = text ?? t.text;
  t.model = model;
  if (aborted && !t.text) t.error = 'Stopped.';
  if (t.el && tab === 'answers') { paintTurn(t); scrollEnd(); }
});
S.on('answer-error', ({ id, message }) => {
  const t = turns.find((x) => x.id === id);
  if (!t) return;
  t.done = true;
  t.error = message;
  if (t.el) paintTurn(t);
});
S.on('focus-input', () => { q.focus(); });
S.on('submit', () => send());
S.on('clear', () => { turns.length = 0; q.value = ''; render(); });
S.on('scroll', (dy) => { content.scrollBy({ top: dy, behavior: 'smooth' }); });
S.on('session-ended', () => { transcript = []; render(); });
S.on('toast', ({ kind, message }) => {
  const d = document.createElement('div');
  d.className = `toast ${kind === 'info' ? 'info' : ''}`;
  d.textContent = message;
  document.body.appendChild(d);
  setTimeout(() => d.remove(), 6000);
});

S.call('get-state').then((s) => {
  state = s;
  if (s.session) transcript = s.session.transcript.slice();
  renderToggles();
  render();
});
