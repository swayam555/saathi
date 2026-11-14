const $ = (id) => document.getElementById(id);
const S = window.saathi;
let state = null;
let tick = null;

function fmt(ms) {
  const s = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(s / 3600);
  const mm = String(Math.floor((s % 3600) / 60)).padStart(2, '0');
  const ss = String(s % 60).padStart(2, '0');
  return h ? `${h}:${mm}:${ss}` : `${mm}:${ss}`;
}

function render() {
  const on = !!state?.session;
  $('pill').classList.toggle('on-air', on);
  $('listen').classList.toggle('on', on);
  $('listenLabel').textContent = on ? 'Stop' : 'Listen';
  $('listen').title = on ? 'Stop listening and write notes (Ctrl+Shift+\\)' : 'Start listening (Ctrl+Shift+\\)';
  $('timer').hidden = !on;
  clearInterval(tick);
  if (on) {
    const t0 = state.session.startedAt;
    const upd = () => { $('timer').textContent = fmt(Date.now() - t0); };
    upd();
    tick = setInterval(upd, 1000);
  }
  renderActivity(state?.activity);
}

function renderActivity(a) {
  $('vuMe').classList.toggle('live', !!a?.me);
  $('vuThem').classList.toggle('live', !!a?.them);
}

$('listen').onclick = async () => {
  $('listen').disabled = true;
  try { await S.call(state?.session ? 'session-stop' : 'session-start'); } finally { $('listen').disabled = false; }
};
$('ask').onclick = () => S.call(state?.chatVisible ? 'chat-hide' : 'chat-show', { focus: true });
$('dash').onclick = () => S.call('open-dashboard', {});
$('hide').onclick = () => S.call('overlay-toggle');

S.on('state', (s) => { state = s; render(); });
S.on('activity', renderActivity);
S.call('get-state').then((s) => { state = s; render(); });
