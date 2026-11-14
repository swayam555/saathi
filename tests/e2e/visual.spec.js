// Captures real screenshots of the running app (whole invisible screen) for review and docs.
//   tests/run_isolated.sh tests/e2e/visual.spec.js
const { test, expect, _electron: electron } = require('@playwright/test');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const ROOT = path.join(__dirname, '..', '..');
const FIX = path.join(ROOT, 'tests', 'fixtures');
const OUT = process.env.SAATHI_SHOTS || path.join(ROOT, 'docs', 'images');
const KEY = process.env.SAATHI_API_KEY || fs.readFileSync(path.join(os.homedir(), '.config', 'bolo', 'groq.key'), 'utf8').trim();
test.skip(!process.env.SAATHI_E2E, 'run through tests/run_isolated.sh');

const shot = (name) => execFileSync('/usr/bin/python3', ['-I', path.join(ROOT, 'src', 'helpers', 'gnome_screenshot.py'), path.join(OUT, name)]);

test('screenshots', async () => {
  test.setTimeout(240000);
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'saathi-vis-'));
  const app = await electron.launch({
    executablePath: path.join(ROOT, 'node_modules', 'electron', 'dist', 'electron'),
    args: [ROOT, '--ozone-platform=x11'],
    env: { ...process.env, SAATHI_USER_DATA: userData, SAATHI_NO_IMPORT: '1', SAATHI_API_KEY: KEY, SAATHI_HIDE_DASHBOARD: '1',
      SAATHI_TEST_PAGE: path.join(FIX, 'problem.html'), SAATHI_FFMPEG: path.join(os.homedir(), '.local', 'bin', 'ffmpeg'),
      SAATHI_FAKE_AUDIO_ME: path.join(FIX, 'interview_me.wav'), SAATHI_FAKE_AUDIO_THEM: path.join(FIX, 'interview_them.wav') },
  });
  const find = async (f) => { for (let i = 0; i < 40; i++) { const w = app.windows().find((x) => x.url().endsWith(f)); if (w) return w; await new Promise((r) => setTimeout(r, 250)); } throw new Error(f); };
  const control = await find('control.html');
  const chat = await find('chat.html');
  await new Promise((r) => setTimeout(r, 1500));
  shot('1-idle.png');
  await control.getByRole('button', { name: 'Listen' }).click();
  await chat.getByRole('button', { name: /Transcript/ }).click();
  await expect(chat.locator('.line', { hasText: /give me a second/i })).toBeVisible({ timeout: 30000 });
  await new Promise((r) => setTimeout(r, 500));
  shot('2-transcript.png');
  await chat.locator('#q').fill('Which option is correct for the question on my screen?');
  await chat.locator('#q').press('Enter');
  await expect(chat.locator('.turn').last().locator('.copy-answer')).toBeVisible({ timeout: 60000 });
  await new Promise((r) => setTimeout(r, 500));
  shot('3-screen-answer.png');
  await chat.locator('#screen').click();
  await chat.getByRole('button', { name: 'What should I say?' }).click();
  await expect(chat.locator('.turn').last().locator('.copy-answer')).toBeVisible({ timeout: 60000 });
  await new Promise((r) => setTimeout(r, 500));
  shot('4-what-to-say.png');
  await control.getByRole('button', { name: 'Stop' }).click();
  const dash = await find('dashboard.html');
  await expect(dash.getByText('Summary')).toBeVisible({ timeout: 60000 });
  await app.evaluate(({ BrowserWindow }) => { for (const w of BrowserWindow.getAllWindows()) if (w.webContents.getURL().endsWith('problem.html')) w.hide(); });
  await new Promise((r) => setTimeout(r, 800));
  shot('5-notes.png');
  await dash.getByRole('button', { name: 'Settings', exact: true }).click();
  await new Promise((r) => setTimeout(r, 500));
  shot('6-settings.png');
  const proc = app.process();
  await app.evaluate(({ app: a }) => a.exit(0)).catch(() => {});
  await new Promise((r) => { if (proc.exitCode !== null) r(); else proc.once('exit', r); });
  fs.rmSync(userData, { recursive: true, force: true });
});
