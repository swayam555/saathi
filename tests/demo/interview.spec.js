// Resume interview demo: a mode built from the user's resume, then a mock interview whose
// questions come from that resume, answered live with "What should I say?". Recorded by
// SAATHI_DEMO_SPEC=interview.spec.js tests/demo/record.sh (see demo-private/ for the inputs).
const { test, expect, _electron: electron } = require('@playwright/test');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const ROOT = path.join(__dirname, '..', '..');
const KEY = process.env.SAATHI_API_KEY || fs.readFileSync(path.join(os.homedir(), '.config', 'bolo', 'groq.key'), 'utf8').trim();
const { SAATHI_DEMO_EVENTS: EVENTS, SAATHI_DEMO_PAGE: PAGE, SAATHI_DEMO_ME: ME, SAATHI_DEMO_THEM: THEM, SAATHI_DEMO_RESUME: RESUME } = process.env;
test.skip(!EVENTS || !RESUME, 'run through tests/demo/record.sh with the demo-private inputs');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const QUESTIONS = [
  { heard: /when one of them is down/i, expect: /CompletableFuture|parallel|partial/i },
  { heard: /how did you fix it/i, expect: /string|precision/i },
  { heard: /roll back a bad release/i, expect: /blue|green|traffic|roll/i },
];

test('resume interview', async () => {
  test.setTimeout(400000);
  const events = {};
  const answers = [];
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'saathi-demo-'));
  const app = await electron.launch({
    executablePath: path.join(ROOT, 'node_modules', 'electron', 'dist', 'electron'),
    args: [ROOT, '--ozone-platform=x11'],
    env: { ...process.env, SAATHI_USER_DATA: userData, SAATHI_NO_IMPORT: '1', SAATHI_API_KEY: KEY, SAATHI_HIDE_DASHBOARD: '1',
      SAATHI_TEST_PAGE: PAGE, SAATHI_TEST_UPLOAD: RESUME, SAATHI_FFMPEG: path.join(os.homedir(), '.local', 'bin', 'ffmpeg'),
      SAATHI_FAKE_AUDIO_ME: ME, SAATHI_FAKE_AUDIO_THEM: THEM },
  });
  const find = async (f) => { for (let i = 0; i < 40; i++) { const w = app.windows().find((x) => x.url().endsWith(f)); if (w) return w; await sleep(250); } throw new Error(f); };
  const control = await find('control.html');
  const chat = await find('chat.html');
  const call = await find(path.basename(PAGE));
  const caption = (html) => call.evaluate((h) => window.caption(h), html);
  const away = () => chat.mouse.move(5, 5);
  await sleep(1500);
  events.start = Date.now();

  await caption('Before the interview: give Saathi your <b>resume</b> in a mode');
  await sleep(2500);
  await control.locator('#dash').click();
  const dash = await find('dashboard.html');
  await dash.getByRole('button', { name: 'Modes', exact: true }).click();
  await sleep(1200);
  await dash.getByRole('button', { name: '+ New mode' }).click();
  const card = dash.locator('[data-mode]').last();
  await card.getByLabel('Mode name').fill('');
  await card.getByLabel('Mode name').pressSequentially('My interview', { delay: 40 });
  await card.getByLabel('Instructions').pressSequentially('I am the candidate, Swayam. Answer as me in the first person, using only what my resume says.', { delay: 18 });
  await sleep(500);
  await card.getByRole('button', { name: 'Add file…' }).click();
  await expect(dash.getByText(/Added .*\.pdf/)).toBeVisible();
  await caption('Resume PDF added: Saathi reads it and uses it in every answer');
  await sleep(2500);
  await card.getByRole('button', { name: 'Save' }).click();
  const saved = dash.locator('[data-mode]', { hasText: 'My interview' });
  await saved.getByRole('button', { name: 'Use this mode' }).click();
  await expect(saved.getByText('Active')).toBeVisible();
  await sleep(2000);
  await app.evaluate(({ BrowserWindow }) => { for (const w of BrowserWindow.getAllWindows()) if (w.webContents.getURL().endsWith('dashboard.html')) w.hide(); });

  await caption('The interview starts. Click <b>Listen</b>');
  await sleep(2000);
  await control.getByRole('button', { name: 'Listen' }).click();
  events.listen = Date.now();
  await chat.locator('#screen').click(); // nothing to read on screen in this call
  await away();
  await expect(chat.locator('#screen')).not.toHaveClass(/on/);
  await chat.getByRole('button', { name: /Transcript/ }).click();
  await caption('Live transcript: <b>Them</b> = interviewer, <b>Me</b> = you');

  for (const [i, q] of QUESTIONS.entries()) {
    await chat.getByRole('button', { name: /Transcript/ }).click();
    if (i) await caption(`Question ${i + 1}…`);
    await expect(chat.locator('.line', { hasText: q.heard })).toBeVisible({ timeout: 60000 });
    await sleep(1800);
    await caption('Click <b>What should I say?</b>');
    await sleep(800);
    await chat.getByRole('button', { name: 'What should I say?' }).click();
    await away();
    const turn = chat.locator('.turn').last();
    await expect(turn.locator('.copy-answer')).toBeVisible({ timeout: 60000 });
    await expect(turn.locator('.answer')).toContainText(q.expect);
    answers.push(await turn.locator('.answer').innerText());
    await caption('Your answer, from your resume: read it out loud');
    await sleep(9000);
  }

  await caption('Click <b>Stop</b> when the interview ends…');
  await sleep(1500);
  await control.getByRole('button', { name: 'Stop' }).click();
  await caption('…and Saathi writes the notes');
  await expect(dash.getByText('Summary', { exact: true })).toBeVisible({ timeout: 60000 });
  await sleep(6000);
  await dash.getByRole('button', { name: /Transcript \(\d+\)/ }).click();
  await sleep(4000);
  await dash.getByRole('button', { name: /AI answers/ }).click();
  await sleep(5000);
  events.end = Date.now();
  events.answers = answers;
  fs.writeFileSync(EVENTS, JSON.stringify(events));

  const proc = app.process();
  await app.evaluate(({ app: a }) => a.exit(0)).catch(() => {});
  await new Promise((r) => { if (proc.exitCode !== null) r(); else proc.once('exit', r); });
  fs.rmSync(userData, { recursive: true, force: true });
});
