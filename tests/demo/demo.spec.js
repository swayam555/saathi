// Scripted demo of the real app with the real AI provider, recorded by tests/demo/record.sh.
// A recorded interview plays as the call audio; captions on the mock call explain each step.
const { test, expect, _electron: electron } = require('@playwright/test');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const ROOT = path.join(__dirname, '..', '..');
const FIX = path.join(ROOT, 'tests', 'fixtures');
const KEY = process.env.SAATHI_API_KEY || fs.readFileSync(path.join(os.homedir(), '.config', 'bolo', 'groq.key'), 'utf8').trim();
const EVENTS = process.env.SAATHI_DEMO_EVENTS;
test.skip(!EVENTS, 'run through tests/demo/record.sh');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const events = {};

test('demo', async () => {
  test.setTimeout(300000);
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'saathi-demo-'));
  const app = await electron.launch({
    executablePath: path.join(ROOT, 'node_modules', 'electron', 'dist', 'electron'),
    args: [ROOT, '--ozone-platform=x11'],
    env: { ...process.env, SAATHI_USER_DATA: userData, SAATHI_NO_IMPORT: '1', SAATHI_API_KEY: KEY, SAATHI_HIDE_DASHBOARD: '1',
      SAATHI_TEST_PAGE: path.join(__dirname, 'call.html'), SAATHI_FFMPEG: path.join(os.homedir(), '.local', 'bin', 'ffmpeg'),
      SAATHI_FAKE_AUDIO_ME: path.join(FIX, 'interview_me.wav'), SAATHI_FAKE_AUDIO_THEM: path.join(FIX, 'interview_them.wav') },
  });
  const find = async (f) => { for (let i = 0; i < 40; i++) { const w = app.windows().find((x) => x.url().endsWith(f)); if (w) return w; await sleep(250); } throw new Error(f); };
  const control = await find('control.html');
  const chat = await find('chat.html');
  const call = await find('call.html');
  const caption = (html) => call.evaluate((h) => window.caption(h), html);
  const answered = () => expect(chat.locator('.turn').last().locator('.copy-answer')).toBeVisible({ timeout: 60000 });
  await sleep(1500);
  events.start = Date.now();

  await caption('<b>Saathi</b> sits at the top of the screen, over any app: Meet, Zoom, Teams, a browser…');
  await sleep(4000);
  await caption('Click <b>Listen</b>. Saathi hears both sides of the call: your mic and the computer\'s audio.');
  await sleep(2500);
  await control.getByRole('button', { name: 'Listen' }).click();
  events.listen = Date.now();
  await chat.getByRole('button', { name: /Transcript/ }).click();
  await caption('Live transcript: <b>Them</b> = the interviewer, <b>Me</b> = you');
  await expect(chat.locator('.line', { hasText: /give me a second/i })).toBeVisible({ timeout: 40000 });
  await sleep(1500);

  await caption('Stuck? Click <b>What should I say?</b>');
  const away = () => chat.mouse.move(5, 5);
  await chat.locator('#screen').click(); // this one is about the conversation, not the screen
  await away(); await sleep(1200);
  await chat.getByRole('button', { name: 'What should I say?' }).click(); await away();
  await answered();
  await caption('A short answer you can say out loud, ready in about a second');
  await sleep(5000);

  await chat.getByRole('button', { name: /Transcript/ }).click();
  await caption('The interviewer asks a second question…');
  await expect(chat.locator('.line', { hasText: /duplicate/i })).toBeVisible({ timeout: 40000 });
  await sleep(2500);
  await caption('<b>Ctrl+Enter</b> = Assist: Saathi works out what you need right now');
  await sleep(1500);
  await app.evaluate(({ BrowserWindow }) => {
    const w = BrowserWindow.getAllWindows().find((x) => x.webContents.getURL().endsWith('chat.html'));
    w.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Enter', modifiers: ['control'] });
    w.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'Enter', modifiers: ['control'] });
  });
  await answered();
  await sleep(6000);

  await caption('Now a question about the <b>screen</b>: turn on screen context and ask');
  await chat.locator('#screen').click(); await away();
  await sleep(1200);
  await chat.locator('#q').pressSequentially('Which option is correct for the question on my screen?', { delay: 35 });
  await sleep(600);
  await chat.locator('#q').press('Enter');
  await answered();
  await expect(chat.locator('.turn').last().locator('.answer')).toContainText(/\bB\b.*84|84.*\bB\b/s);
  await expect(chat.locator('.turn').last().locator('.answer')).not.toContainText('\\text');
  await caption('Saathi took a screenshot, read the question and picked <b>(B) 84</b>');
  await sleep(6000);

  await caption('Click <b>Stop</b> when the call ends…');
  await sleep(2000);
  await control.getByRole('button', { name: 'Stop' }).click();
  const dash = await find('dashboard.html');
  await caption('…and Saathi writes the notes: summary, action items, a follow-up email');
  await expect(dash.getByText('Summary', { exact: true })).toBeVisible({ timeout: 60000 });
  await sleep(5000);
  await dash.locator('main').evaluate((m) => m.scrollBy({ top: 420, behavior: 'smooth' }));
  await sleep(4000);
  await dash.getByRole('button', { name: /AI answers/ }).click();
  await caption('Every answer from the call is saved with the session, on your computer');
  await sleep(5000);
  events.end = Date.now();
  fs.writeFileSync(EVENTS, JSON.stringify(events));

  const proc = app.process();
  await app.evaluate(({ app: a }) => a.exit(0)).catch(() => {});
  await new Promise((r) => { if (proc.exitCode !== null) r(); else proc.once('exit', r); });
  fs.rmSync(userData, { recursive: true, force: true });
});
