// ArtDesk desktop shell: runs web/index.html as a normal Windows program.
const { app, BrowserWindow, ipcMain, shell, protocol, net, Menu } = require('electron');
const path = require('path');
const fs = require('fs');
const os = require('os');
const { exec } = require('child_process');
const { pathToFileURL } = require('url');

protocol.registerSchemesAsPrivileged([{ scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true } }]);
if (!app.requestSingleInstanceLock()) app.quit();

let win;
const WEB = path.join(__dirname, 'web');

function createWindow() {
  win = new BrowserWindow({
    width: 1320, height: 840, minWidth: 900, minHeight: 600,
    backgroundColor: '#161a22', title: 'ArtDesk', show: false,
    icon: path.join(__dirname, 'build', 'icon.png'),
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: false, nodeIntegration: false, sandbox: false, spellcheck: false },
  });
  Menu.setApplicationMenu(null);
  win.once('ready-to-show', () => win.show());
  win.webContents.setWindowOpenHandler(({ url }) => { if (/^https?:/i.test(url)) shell.openExternal(url); return { action: 'deny' }; });
  win.webContents.on('will-navigate', (e, url) => { if (!url.startsWith('app://')) { e.preventDefault(); if (/^https?:/i.test(url)) shell.openExternal(url); } });
  win.loadURL('app://artdesk/index.html');
}

app.on('second-instance', () => { if (win) { if (win.isMinimized()) win.restore(); win.show(); win.focus(); } });

app.whenReady().then(() => {
  protocol.handle('app', (req) => {
    const u = new URL(req.url);
    const rel = decodeURIComponent(u.pathname).replace(/^\/+/, '') || 'index.html';
    const file = path.normalize(path.join(WEB, rel));
    if (!file.startsWith(WEB)) return new Response('no', { status: 403 });
    return net.fetch(pathToFileURL(file).toString());
  });
  createWindow();
  try {
    // Updates: download quietly in the background, install silently when ArtDesk is closed,
    // so the next time the person opens ArtDesk it is already the new version.
    const { autoUpdater } = require('electron-updater');
    autoUpdater.autoDownload = true;
    autoUpdater.autoInstallOnAppQuit = true;
    autoUpdater.on('update-downloaded', (i) => { if (win) win.webContents.send('upd', 'Завантажено нову версію ArtDesk ' + i.version + '. Вона встановиться сама, коли наступного разу закриєш і відкриєш ArtDesk.'); });
    const check = () => autoUpdater.checkForUpdates().catch(() => {});
    check(); setInterval(check, 3 * 3600e3);
  } catch (e) {}
});
app.on('window-all-closed', () => app.quit());

// ---- desktop API used by the page (same shape as before) ----
const h = (name, fn) => ipcMain.handle(name, async (_e, ...a) => fn(...a));
const P = fs.promises;
h('fs.exists', (p) => fs.existsSync(p));
h('fs.readFile', (p, enc) => P.readFile(p, enc || 'utf8'));
h('fs.writeFile', (p, data, enc) => P.writeFile(p, data, enc || 'utf8'));
h('fs.mkdir', (p, o) => P.mkdir(p, o || {}));
h('fs.rename', (a, b) => P.rename(a, b));
h('fs.readdir', async (p) => (await P.readdir(p, { withFileTypes: true })).map((d) => ({ name: d.name, isDirectory: d.isDirectory(), isFile: d.isFile() })));
h('fs.stat', async (p) => { const s = await P.stat(p); return { isDirectory: s.isDirectory(), isFile: s.isFile(), size: s.size, mtimeMs: s.mtimeMs }; });
h('exec', (cmd, o) => new Promise((res) => exec(cmd, { timeout: (o && o.timeout) || 30000, windowsHide: true, maxBuffer: 64 * 1024 * 1024 }, (err, stdout, stderr) => res({ code: err ? (typeof err.code === 'number' ? err.code : 1) : 0, stdout: String(stdout || ''), stderr: String(stderr || (err && !stdout ? err.message : '') || '') }))));
h('shell.openPath', async (p) => { const r = await shell.openPath(p); if (r) throw new Error(r); });
h('shell.showItemInFolder', (p) => shell.showItemInFolder(p));
h('shell.openExternal', (u) => shell.openExternal(u));
h('os.homedir', () => os.homedir());
h('win.hide', () => win && win.hide());
h('win.show', () => win && win.show());
h('win.setOptions', (o) => { if (!win || !o) return; if (o.minWidth && o.minHeight) win.setMinimumSize(o.minWidth, o.minHeight); if (o.backgroundColor) win.setBackgroundColor(o.backgroundColor); });
h('app.version', () => app.getVersion());
