// Matches an Electron accelerator string against a before-input-event key event.
function matchesAccelerator(acc, input) {
  const parts = acc.split('+');
  const key = parts.pop().toLowerCase();
  const want = new Set(parts.map((p) => p.toLowerCase()));
  const ctrl = want.has('commandorcontrol') || want.has('control') || want.has('ctrl') || want.has('cmdorctrl');
  if (ctrl !== !!(input.control || input.meta)) return false;
  if (want.has('shift') !== !!input.shift) return false;
  if (want.has('alt') !== !!input.alt) return false;
  const k = String(input.key).toLowerCase();
  const names = { enter: ['enter', 'return'], up: ['arrowup'], down: ['arrowdown'], left: ['arrowleft'], right: ['arrowright'], '\\': ['\\', '|'] };
  return (names[key] || [key]).includes(k) || (key === '\\' && input.code === 'Backslash');
}

module.exports = { matchesAccelerator };
