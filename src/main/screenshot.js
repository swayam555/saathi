// Full-screen screenshot for "ask about my screen", as a PNG Buffer at most 1920 px wide
// (enough for a vision model to read code and text, small enough to upload quickly).
const { execFile } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { which } = require('./audio');

const MAX_SIDE = 1920;
const HELPER = path.join(__dirname, '..', 'helpers', 'gnome_screenshot.py');

function cleanEnv() {
  const env = { ...process.env };
  // VS Code's snap leaks its own GTK paths, which break system Python's GI.
  for (const k of Object.keys(env)) {
    if (k.endsWith('_VSCODE_SNAP_ORIG')) {
      const o = k.slice(0, -'_VSCODE_SNAP_ORIG'.length);
      if (env[k]) env[o] = env[k]; else delete env[o];
      delete env[k];
    }
  }
  for (const k of ['GSETTINGS_SCHEMA_DIR', 'GTK_EXE_PREFIX', 'GTK_PATH', 'GIO_MODULE_DIR', 'GTK_IM_MODULE_FILE', 'LOCPATH', 'PYTHONPATH', 'PYTHONHOME']) delete env[k];
  return env;
}

function run(bin, args, timeout = 10000) {
  return new Promise((resolve, reject) => {
    execFile(bin, args, { timeout, env: cleanEnv() }, (err, stdout, stderr) => {
      if (err) reject(new Error(`${path.basename(bin)}: ${(stderr || err.message).toString().trim().slice(-300)}`));
      else resolve(stdout);
    });
  });
}

function isGnome() { return /gnome|ubuntu|unity/i.test(`${process.env.XDG_CURRENT_DESKTOP} ${process.env.DESKTOP_SESSION}`) || !!process.env.SAATHI_ISOLATED; }

async function captureToFile(file, electron) {
  if (isGnome() && fs.existsSync('/usr/bin/python3')) {
    try { await run('/usr/bin/python3', ['-I', HELPER, file]); return 'gnome-shell'; } catch (e) { if (!process.env.WAYLAND_DISPLAY) throw e; }
  }
  if (process.env.WAYLAND_DISPLAY && which('grim')) { await run(which('grim'), [file]); return 'grim'; }
  // X11 (or XWayland on a desktop that allows it)
  const { desktopCapturer, screen } = electron;
  const d = screen.getPrimaryDisplay();
  const sources = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: d.size.width * d.scaleFactor, height: d.size.height * d.scaleFactor } });
  const src = sources.find((s) => s.display_id === String(d.id)) || sources[0];
  if (!src || src.thumbnail.isEmpty()) throw new Error('This desktop did not allow a screenshot');
  fs.writeFileSync(file, src.thumbnail.toPNG());
  return 'desktopCapturer';
}

// hideWindows: Saathi's own overlay windows are made fully transparent for the capture,
// so they never cover what the user is asking about.
async function capture(electron, hideWindows = []) {
  const { nativeImage } = electron;
  const file = path.join(os.tmpdir(), `saathi-shot-${process.pid}-${Date.now()}.png`);
  const restore = hideWindows.filter((w) => w && !w.isDestroyed() && w.isVisible()).map((w) => [w, w.getOpacity()]);
  try {
    for (const [w] of restore) w.setOpacity(0);
    if (restore.length) await new Promise((r) => setTimeout(r, 120));
    const method = await captureToFile(file, electron);
    let img = nativeImage.createFromPath(file);
    if (img.isEmpty()) throw new Error('Screenshot was empty');
    const { width, height } = img.getSize();
    const big = Math.max(width, height);
    if (big > MAX_SIDE) img = img.resize({ width: Math.round((width * MAX_SIDE) / big), height: Math.round((height * MAX_SIDE) / big), quality: 'good' });
    return { png: img.toPNG(), width: img.getSize().width, height: img.getSize().height, method };
  } finally {
    for (const [w, o] of restore) if (!w.isDestroyed()) w.setOpacity(o);
    fs.rmSync(file, { force: true });
  }
}

module.exports = { capture, cleanEnv };
