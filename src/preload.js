// The only bridge between Saathi's pages and the main process: a fixed list of calls and events.
const { contextBridge, ipcRenderer } = require('electron');

const CALLS = [
  'get-state', 'ask', 'cancel-ask', 'session-start', 'session-stop', 'chat-show', 'chat-hide', 'chat-height',
  'overlay-toggle', 'open-dashboard', 'control-move-by', 'control-drag', 'control-drag-end', 'control-bounds', 'quit',
  'settings-patch', 'settings-provider', 'settings-key', 'test-connection', 'gnome-shortcuts',
  'modes-save', 'modes-delete', 'modes-add-file', 'modes-remove-file',
  'sessions-list', 'sessions-get', 'sessions-delete', 'sessions-notes', 'sessions-rename', 'ask-past',
];
const EVENTS = [
  'state', 'toast', 'transcript-line', 'transcript-retract', 'activity', 'answer-start', 'answer-screen', 'answer-delta',
  'answer-done', 'answer-error', 'session-ended', 'notes-status', 'navigate', 'focus-input', 'submit', 'clear', 'scroll',
];

contextBridge.exposeInMainWorld('saathi', {
  call(name, arg) {
    if (!CALLS.includes(name)) throw new Error(`unknown call ${name}`);
    return ipcRenderer.invoke(name, arg);
  },
  on(name, fn) {
    if (!EVENTS.includes(name)) throw new Error(`unknown event ${name}`);
    const h = (_e, payload) => fn(payload);
    ipcRenderer.on(name, h);
    return () => ipcRenderer.off(name, h);
  },
});
