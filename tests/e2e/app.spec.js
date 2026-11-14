// End-to-end tests of the real app with the real AI provider (Groq), run inside an invisible
// GNOME session by tests/run_isolated.sh. The "meeting" is played from recorded speech files
// instead of the microphone and speakers; everything after that is the production path.
const { test, expect, _electron: electron } = require('@playwright/test');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const ROOT = path.join(__dirname, '..', '..');
const FIX = path.join(ROOT, 'tests', 'fixtures');
const ELECTRON = path.join(ROOT, 'node_modules', 'electron', 'dist', 'electron');
const KEY = process.env.SAATHI_API_KEY || fs.readFileSync(path.join(os.homedir(), '.config', 'bolo', 'groq.key'), 'utf8').trim();

test.skip(!process.env.SAATHI_E2E, 'run through tests/run_isolated.sh');
test.describe.configure({ mode: 'serial' });

let app;
let userData;
const pages = {};

function env(extra = {}) {
  return {
    ...process.env,
    SAATHI_USER_DATA: userData,
    SAATHI_NO_IMPORT: '1',
    SAATHI_FFMPEG: process.env.SAATHI_FFMPEG || path.join(os.homedir(), '.local', 'bin', 'ffmpeg'),
    SAATHI_TEST_PAGE: path.join(FIX, 'problem.html'),
    SAATHI_FAKE_AUDIO_ME: path.join(FIX, 'interview_me.wav'),
    SAATHI_FAKE_AUDIO_THEM: path.join(FIX, 'interview_them.wav'),
    SAATHI_TEST_UPLOAD: path.join(FIX, 'resume.txt'),
    SAATHI_API_KEY: '',
    PATH: `${path.join(__dirname, 'fakebin')}:${process.env.PATH}`,
    SAATHI_FAKE_GSETTINGS: path.join(userData, 'fake-gsettings.json'),
    GROQ_API_KEY: '',
    ...extra,
  };
}

// app.exit() skips Playwright's slow close; wait for the process to really be gone
async function quit() {
  if (!app) return;
  const proc = app.process();
  const gone = proc.exitCode !== null ? Promise.resolve() : new Promise((r) => proc.once('exit', r));
  await app.evaluate(({ app: a }) => a.exit(0)).catch(() => {});
  await Promise.race([gone, new Promise((r) => setTimeout(r, 10000))]);
  app = null;
}

async function launch(extra) {
  app = await electron.launch({ executablePath: ELECTRON, args: [ROOT, '--ozone-platform=x11'], env: env(extra) });
  app.process().stderr.on('data', (d) => { if (process.env.SAATHI_DEBUG) process.stderr.write(d); });
  const want = { control: 'control.html', chat: 'chat.html', dashboard: 'dashboard.html' };
  for (let i = 0; i < 60 && Object.keys(pages).length < 3; i++) {
    for (const w of app.windows()) for (const [k, f] of Object.entries(want)) if (w.url().endsWith(f)) pages[k] = w;
    await new Promise((r) => setTimeout(r, 250));
  }
  for (const p of Object.values(pages)) await p.waitForLoadState('domcontentloaded');
}

async function windowInfo() {
  return app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().map((w) => ({
    url: w.webContents.getURL().split('/').pop(), visible: w.isVisible(), onTop: w.isAlwaysOnTop(), bounds: w.getBounds(), skip: true,
  })));
}

test.beforeAll(() => { userData = fs.mkdtempSync(path.join(os.tmpdir(), 'saathi-e2e-data-')); });
test.afterAll(async () => {
  await quit();
  fs.rmSync(userData, { recursive: true, force: true });
});

test('first run: overlay pill on top, dashboard asks for a key, key is saved and tested', async () => {
  await launch();
  const d = pages.dashboard;
  await expect(d.getByText('One step to get started')).toBeVisible();
  const info = await windowInfo();
  const control = info.find((w) => w.url === 'control.html');
  expect(control.visible).toBe(true);
  expect(control.onTop).toBe(true);
  expect(control.bounds.y).toBeLessThan(60); // top of the screen, centred
  const wa = await app.evaluate(({ screen }) => screen.getPrimaryDisplay().workArea);
  expect(Math.abs(control.bounds.x + control.bounds.width / 2 - (wa.x + wa.width / 2))).toBeLessThan(4);
  expect(info.find((w) => w.url === 'chat.html').onTop).toBe(true);

  await d.getByRole('button', { name: 'Settings', exact: true }).click();
  await d.getByLabel('API key').fill(KEY);
  await d.getByRole('button', { name: 'Save key' }).click();
  await expect(d.getByText('(saved on this computer)')).toBeVisible();
  await d.getByRole('button', { name: 'Test connection' }).click();
  await expect(d.getByText(/Connected\. \d+ models available, all configured models found\./)).toBeVisible({ timeout: 20000 });
  expect(fs.statSync(path.join(userData, 'api-key')).mode & 0o777).toBe(0o600);
});

test('live interview: both speakers transcribed, "What should I say?" answers the question', async () => {
  const c = pages.control;
  const chat = pages.chat;
  await c.getByRole('button', { name: 'Listen' }).click();
  await expect(c.locator('#listenLabel')).toHaveText('Stop');
  await expect(c.locator('#timer')).toBeVisible();
  await chat.getByRole('button', { name: /Transcript/ }).click();
  await expect(chat.locator('.line', { hasText: 'binary search' })).toBeVisible({ timeout: 30000 });
  await expect(chat.locator('.line .who.them').first()).toHaveText('Them');
  await expect(chat.locator('.line', { hasText: /give me a second/i })).toBeVisible({ timeout: 30000 });
  await expect(chat.locator('.line', { hasText: /give me a second/i }).locator('.who')).toHaveText('Me');

  await chat.locator('#screen').click(); // screen off for this one
  await expect(chat.locator('#screen')).not.toHaveClass(/on/);
  await chat.getByRole('button', { name: 'What should I say?' }).click();
  const turn = chat.locator('.turn').last();
  await expect(turn.locator('.label')).toHaveText('What should I say?');
  await expect(turn.locator('.copy-answer')).toBeVisible({ timeout: 40000 });
  await expect(turn.locator('.answer')).toContainText(/log/i);
  await expect(turn.locator('.screen')).toBeHidden();
});

test('second question arrives; Assist via Ctrl+Enter answers it from the transcript', async () => {
  const chat = pages.chat;
  await chat.getByRole('button', { name: /Transcript/ }).click();
  await expect(chat.locator('.line', { hasText: /duplicate/i })).toBeVisible({ timeout: 40000 });
  // Ctrl+Enter inside Saathi = Assist when the box is empty (Cluely's shortcut)
  await app.evaluate(({ BrowserWindow }) => {
    const w = BrowserWindow.getAllWindows().find((x) => x.webContents.getURL().endsWith('chat.html'));
    w.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Enter', modifiers: ['control'] });
    w.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'Enter', modifiers: ['control'] });
  });
  const turn = chat.locator('.turn').last();
  await expect(turn.locator('.label')).toHaveText('Assist', { timeout: 10000 });
  await expect(turn.locator('.copy-answer')).toBeVisible({ timeout: 40000 });
  await expect(turn.locator('.answer')).toContainText(/hash|set|sort|Floyd/i);
});

test('screen question: screenshot of the assessment page gives the right option', async () => {
  const chat = pages.chat;
  await chat.locator('#screen').click(); // screen context back on
  await expect(chat.locator('#screen')).toHaveClass(/on/);
  await chat.locator('#q').fill('Which option is correct for the question on my screen?');
  await chat.locator('#q').press('Enter');
  const turn = chat.locator('.turn').last();
  await expect(turn.locator('.label')).toHaveText('Which option is correct for the question on my screen?');
  await expect(turn.locator('.screen')).toBeVisible({ timeout: 15000 });
  await expect(turn.locator('.copy-answer')).toBeVisible({ timeout: 60000 });
  await expect(turn.locator('.answer')).toContainText(/\bB\b.*84|84.*\bB\b/s);
});

test('answers render maths, code and prices correctly, and scripts are stripped', async () => {
  const out = await pages.chat.evaluate(() => {
    const el = document.createElement('div');
    window.renderMarkdown(el, 'Speed is \\( \\frac{420}{5} = 84 \\) km/h, costs $20 or $30.\n\n- **Total:** $240 \\text{ km} + 180 \\text{ km} = 420 \\text{ km}$\n\n$$x^2$$\n\n```js\nconst a = "\\(not maths\\)";\n```\n<img src=x onerror="window.pwned=1"><script>window.pwned=2</script>');
    return { katex: el.querySelectorAll('.katex').length, text: el.textContent, code: el.querySelector('pre code')?.textContent, copy: !!el.querySelector('pre .copy'), html: el.innerHTML, pwned: window.pwned };
  });
  expect(out.katex).toBe(3);
  expect(out.text).not.toContain('\\text');
  expect(out.text).toContain('$20 or $30');
  expect(out.text).not.toMatch(/SAATHI(MATH|CODE)/);
  expect(out.code).toContain('\\(not maths\\)');
  expect(out.copy).toBe(true);
  expect(out.html).not.toMatch(/onerror|<script/);
  expect(out.pwned).toBeUndefined();
});

test('stop: session saved with transcript, answers and AI notes', async () => {
  await pages.control.getByRole('button', { name: 'Stop' }).click();
  const d = pages.dashboard;
  await expect(d.getByText('Summary')).toBeVisible({ timeout: 60000 });
  await expect(d.locator('main')).toContainText(/binary search/i);
  await d.getByRole('button', { name: /Transcript \(\d+\)/ }).click();
  await expect(d.locator('.line', { hasText: 'binary search' })).toBeVisible();
  await d.getByRole('button', { name: /AI answers \(3\)/ }).click();
  await expect(d.locator('.card', { hasText: 'What should I say?' })).toBeVisible();
  await expect(d.locator('.card .pill', { hasText: 'Viewed screen' })).toHaveCount(1);
  // ask this one meeting a question
  await d.getByPlaceholder(/Ask anything about this meeting/).fill('What were the two questions the interviewer asked?');
  await d.getByRole('button', { name: 'Ask', exact: true }).click();
  await expect(d.locator('.answer')).toContainText(/binary search/i, { timeout: 40000 });
  await expect(d.locator('.answer')).toContainText(/duplicate/i);
  const files = fs.readdirSync(path.join(userData, 'sessions'));
  expect(files.length).toBe(1);
  const saved = JSON.parse(fs.readFileSync(path.join(userData, 'sessions', files[0]), 'utf8'));
  expect(saved.endedAt).toBeGreaterThan(saved.startedAt);
  expect(saved.notes.summary.length).toBeGreaterThan(20);
  expect(saved.transcript.filter((l) => l.role === 'me').length).toBeGreaterThanOrEqual(1);
  expect(saved.transcript.filter((l) => l.role === 'them').length).toBeGreaterThanOrEqual(2);
});

test('modes: custom mode with an uploaded resume grounds the answer', async () => {
  const d = pages.dashboard;
  await d.getByRole('button', { name: 'Modes', exact: true }).click();
  await d.getByRole('button', { name: '+ New mode' }).click();
  const card = d.locator('[data-mode]').last();
  await card.getByLabel('Mode name').fill('My interviews');
  await card.getByLabel('Instructions').fill('I am the candidate. Answer as me, using my resume.');
  await card.getByRole('button', { name: 'Add file…' }).click();
  await expect(d.getByText(/Added resume\.txt/)).toBeVisible();
  await card.getByRole('button', { name: 'Save' }).click();
  const saved = d.locator('[data-mode]', { hasText: 'My interviews' });
  await saved.getByRole('button', { name: 'Use this mode' }).click();
  await expect(saved.getByText('Active')).toBeVisible();
  await expect(pages.chat.locator('#mode option:checked')).toHaveText('My interviews');

  const chat = pages.chat;
  // the panel hides when a session stops; the pill's Ask button brings it back
  await expect.poll(async () => (await windowInfo()).find((w) => w.url === 'chat.html').visible).toBe(false);
  await pages.control.getByRole('button', { name: /^Ask/ }).click();
  await expect.poll(async () => (await windowInfo()).find((w) => w.url === 'chat.html').visible).toBe(true);
  await chat.locator('#screen').click(); // screen off: answer from the resume only
  await chat.locator('#q').fill('Where do I work now and what did I build there? One sentence.');
  await chat.locator('#q').press('Enter');
  const turn = chat.locator('.turn').last();
  await expect(turn.locator('.copy-answer')).toBeVisible({ timeout: 40000 });
  await expect(turn.locator('.answer')).toContainText(/Razorpay/);
  await expect(turn.locator('.answer')).toContainText(/reconciliation|payout/i);
});

test('commands from a second launch (GNOME shortcuts) control the running app', async () => {
  const run = (arg) => spawnSync(ELECTRON, [ROOT, '--ozone-platform=x11', arg], { env: env(), timeout: 20000 });
  run('--toggle');
  await expect.poll(async () => (await windowInfo()).find((w) => w.url === 'control.html').visible).toBe(false);
  run('--toggle');
  await expect.poll(async () => (await windowInfo()).find((w) => w.url === 'control.html').visible).toBe(true);
  // GNOME shortcut installation writes the expected bindings (in-memory settings backend here)
  const d = pages.dashboard;
  await d.getByRole('button', { name: 'Settings', exact: true }).click();
  await d.getByRole('button', { name: 'Add GNOME shortcuts' }).click();
  await expect(d.getByText('Installed.')).toBeVisible();
  const gs = (...a) => spawnSync('gsettings', a, { env: env(), encoding: 'utf8' }).stdout.trim();
  const list = gs('get', 'org.gnome.settings-daemon.plugins.media-keys', 'custom-keybindings');
  expect(list).toContain('/saathi-assist/');
  const rel = 'org.gnome.settings-daemon.plugins.media-keys.custom-keybinding:/org/gnome/settings-daemon/plugins/media-keys/custom-keybindings/saathi-assist/';
  expect(gs('get', rel, 'binding')).toBe("'<Super>Return'");
  expect(gs('get', rel, 'command')).toMatch(/bin\/saathi --assist'$/);
  await d.getByRole('button', { name: 'Remove them' }).click();
  await expect(d.getByRole('button', { name: 'Add GNOME shortcuts' })).toBeVisible();
  expect(gs('get', 'org.gnome.settings-daemon.plugins.media-keys', 'custom-keybindings')).not.toContain('saathi');
});

test('meeting notes: a second session gives owners and dates in action items', async () => {
  await quit();
  for (const k of Object.keys(pages)) delete pages[k];
  await launch({ SAATHI_FAKE_AUDIO_THEM: path.join(FIX, 'meeting_them.wav'), SAATHI_FAKE_AUDIO_ME: '' });
  await expect(pages.dashboard.getByText('One step to get started')).toBeHidden(); // key persisted
  await pages.control.getByRole('button', { name: 'Listen' }).click();
  await pages.chat.getByRole('button', { name: /Transcript/ }).click();
  await expect(pages.chat.locator('.line', { hasText: /login bug/i })).toBeVisible({ timeout: 40000 });
  await pages.control.getByRole('button', { name: 'Stop' }).click();
  const d = pages.dashboard;
  await expect(d.getByText('Action items / next steps')).toBeVisible({ timeout: 60000 });
  const items = d.locator('.card', { hasText: 'Action items / next steps' });
  await expect(items).toContainText(/Priya/);
  await expect(items).toContainText(/Rahul/);

  await d.getByRole('button', { name: 'Ask your meetings' }).click();
  await d.getByPlaceholder(/What did I promise/).fill('Who is sending the pricing sheet, and when does the Phoenix beta go live?');
  await d.getByRole('button', { name: 'Ask', exact: true }).click();
  await expect(d.locator('.answer')).toContainText(/Priya/, { timeout: 40000 });
  await expect(d.locator('.answer')).toContainText(/March\s*3/i);
  await d.getByRole('button', { name: 'Sessions', exact: true }).click();
  await expect(d.locator('[data-session]')).toHaveCount(2);
});
