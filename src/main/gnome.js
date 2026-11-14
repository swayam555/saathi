// Global shortcuts on GNOME Wayland. Wayland gives apps no global key grabs and Ubuntu's
// GNOME has no GlobalShortcuts portal, so Saathi adds GNOME custom shortcuts that run
// `saathi --assist` etc.; the running instance receives the command (single-instance).
// Super-based keys are used so nothing is taken away from other apps (Ctrl+Enter, Ctrl+\).
const { execFile } = require('node:child_process');

const SCHEMA = 'org.gnome.settings-daemon.plugins.media-keys';
const BASE = '/org/gnome/settings-daemon/plugins/media-keys/custom-keybindings';

const BINDINGS = [
  { id: 'saathi-assist', name: 'Saathi: Assist', arg: '--assist', binding: '<Super>Return' },
  { id: 'saathi-toggle', name: 'Saathi: Show / hide', arg: '--toggle', binding: '<Super>backslash' },
  { id: 'saathi-session', name: 'Saathi: Start / stop listening', arg: '--session', binding: '<Super><Shift>backslash' },
  { id: 'saathi-say', name: 'Saathi: What should I say?', arg: '--say', binding: '<Super><Shift>Return' },
];

// Async with a timeout: a stuck settings daemon must never freeze the app.
function gs(args) {
  return new Promise((resolve, reject) => {
    execFile('gsettings', args, { encoding: 'utf8', timeout: 8000 }, (err, out, errOut) => {
      if (err) reject(new Error(`gsettings ${args[0]} failed: ${(errOut || err.message).trim()}`));
      else resolve(out.trim());
    });
  });
}

function parseList(text) {
  // "@as []" or "['/a/', '/b/']"
  return [...text.matchAll(/'([^']+)'/g)].map((m) => m[1]);
}

async function currentPaths() { return parseList(await gs(['get', SCHEMA, 'custom-keybindings'])); }

function quote(list) { return `[${list.map((p) => `'${p}'`).join(', ')}]`; }

// launcher: array, e.g. ['/home/u/.local/bin/saathi']
async function install(launcher) {
  const paths = await currentPaths();
  for (const b of BINDINGS) {
    const p = `${BASE}/${b.id}/`;
    const rel = `${SCHEMA}.custom-keybinding:${p}`;
    const cmd = [...launcher, b.arg].map((a) => (/\s/.test(a) ? `'${a}'` : a)).join(' ');
    await gs(['set', rel, 'name', b.name]);
    await gs(['set', rel, 'command', cmd]);
    await gs(['set', rel, 'binding', b.binding]);
    if (!paths.includes(p)) paths.push(p);
  }
  await gs(['set', SCHEMA, 'custom-keybindings', quote(paths)]);
  return BINDINGS;
}

async function uninstall() {
  const ours = new Set(BINDINGS.map((b) => `${BASE}/${b.id}/`));
  const paths = await currentPaths();
  await gs(['set', SCHEMA, 'custom-keybindings', quote(paths.filter((p) => !ours.has(p)))]);
  for (const p of ours) {
    try { await gs(['reset-recursively', `${SCHEMA}.custom-keybinding:${p}`]); } catch { /* fine */ }
  }
}

async function installed() {
  try {
    const paths = await currentPaths();
    return BINDINGS.every((b) => paths.includes(`${BASE}/${b.id}/`));
  } catch { return false; }
}

module.exports = { install, uninstall, installed, BINDINGS, parseList };
