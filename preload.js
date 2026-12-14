// Gives the page the same "desktop" API it had inside Claude, backed by this program.
const { ipcRenderer } = require('electron');
const call = (n) => (...a) => ipcRenderer.invoke(n, ...a);
const desktop = {
  fs: { exists: call('fs.exists'), readFile: call('fs.readFile'), writeFile: call('fs.writeFile'), mkdir: call('fs.mkdir'), rename: call('fs.rename'), readdir: call('fs.readdir'), stat: call('fs.stat') },
  childProcess: { exec: call('exec') },
  shell: { openPath: call('shell.openPath'), showItemInFolder: call('shell.showItemInFolder'), openExternal: call('shell.openExternal') },
  os: { homedir: call('os.homedir') },
  permissions: { state: async () => 'granted', request: async () => ({ 'full-access': 'granted' }), manage: async () => {} },
  window: { hide: call('win.hide'), show: call('win.show'), setOptions: call('win.setOptions') },
  app: { dock: { setIcon: async () => {} }, version: call('app.version'), onUpdate: (cb) => ipcRenderer.on('upd', (_e, t) => cb(t)) },
};
window.ARTDESK_NATIVE = true;
window.claude = { use: async (name) => (name === 'desktop' ? desktop : null) };
