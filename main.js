// ArtDesk desktop shell: runs web/index.html as a normal Windows program.
const { app, BrowserWindow, ipcMain, shell, protocol, net, Menu, globalShortcut, session, nativeImage } = require('electron');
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
  // microphone for voice commands
  session.defaultSession.setPermissionRequestHandler((_wc, perm, cb) => cb(perm === 'media' || perm === 'clipboard-read' || perm === 'clipboard-sanitized-write'));
  session.defaultSession.setPermissionCheckHandler((_wc, perm) => perm === 'media' || perm === 'clipboard-read' || perm === 'clipboard-sanitized-write');
  createWindow();
  // Global keys: work even when ArtDesk is minimized or behind other windows.
  const bring = (k) => { if (!win) return; if (win.isMinimized()) win.restore(); win.show(); win.focus(); win.webContents.send('hotkey', k); };
  try { globalShortcut.register('Control+Alt+Space', () => bring('search')); } catch (e) {}
  try { globalShortcut.register('Control+Alt+M', () => bring('mic')); } catch (e) {}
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
app.on('will-quit', () => globalShortcut.unregisterAll());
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
h('shell.openPath', async (p) => { if (!fs.existsSync(p)) { const a = altPaths(p).find((x) => fs.existsSync(x)); if (a) p = a; } const r = await shell.openPath(p); if (r) throw new Error(r); });
h('shell.showItemInFolder', (p) => shell.showItemInFolder(p));
// only ever to the Recycle Bin, never a permanent delete; files only
h('shell.trashItem', async (p) => { const st = await P.stat(p); if (!st.isFile()) throw new Error('not a file'); await shell.trashItem(p); });
h('shell.openExternal', (u) => shell.openExternal(u));
h('os.homedir', () => os.homedir());
h('win.hide', () => win && win.hide());
h('win.show', () => win && win.show());
h('win.setOptions', (o) => { if (!win || !o) return; if (o.minWidth && o.minHeight) win.setMinimumSize(o.minWidth, o.minHeight); if (o.backgroundColor) win.setBackgroundColor(o.backgroundColor); });
h('app.version', () => app.getVersion());
h('stt', async (o) => {
  if (!o || !/^https:\/\//.test(o.server || '')) return { ok: false, error: 'no-server' };
  let id = '';
  try { id = fs.readFileSync(path.join(os.homedir(), 'ArtDesk', 'install_id.txt'), 'utf8').trim(); } catch (e) {}
  const r = await fetch(o.server + '/stt', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ id, audio: o.audio, lang: o.lang, prompt: o.prompt }) });
  try { return await r.json(); } catch (e) { return { ok: false, error: 'http ' + r.status }; }
});

// ---- real program icons and picture thumbnails (for the page) ----
const ICONS = new Map();
// icons are remembered on disk so they show instantly on the next start
const ICON_FILE = () => path.join(os.homedir(), 'ArtDesk', 'icons-cache.json');
try { const j = JSON.parse(fs.readFileSync(ICON_FILE(), 'utf8')); for (const k in j) if (j[k]) ICONS.set(k, j[k]); } catch (e) {}
let icoSaveT = null;
const saveIcons = () => { clearTimeout(icoSaveT); icoSaveT = setTimeout(() => { try { const o = {}; for (const [k, v] of ICONS) if (v) o[k] = v; fs.writeFileSync(ICON_FILE(), JSON.stringify(o)); } catch (e) {} }, 1500); };
h('app.iconCache', () => { const o = {}; for (const [k, v] of ICONS) if (v) o[k] = v; return o; });
// Windows: ask Windows itself for the icon (resolves .lnk/.url targets and icon locations), many at once
let icoQ = [], icoT = null;
const PS_ICONS = `param($list,$out)
Add-Type -AssemblyName System.Drawing
$sh = New-Object -ComObject WScript.Shell
$i = 0
foreach ($p in Get-Content -LiteralPath $list -Encoding UTF8) {
  $dst = Join-Path $out ("$i.png"); $i++
  try {
    $src = $p; $idx = 0
    if ($p -match '\\.lnk$') { $l = $sh.CreateShortcut($p); $loc = [Environment]::ExpandEnvironmentVariables($l.IconLocation); if ($loc -match '^(.*),(-?\\d+)$' -and $matches[1] -and (Test-Path -LiteralPath $matches[1])) { $src = $matches[1]; $idx = [int]$matches[2] } elseif ($l.TargetPath -and (Test-Path -LiteralPath $l.TargetPath)) { $src = $l.TargetPath } }
    elseif ($p -match '\\.url$') { $m = Select-String -LiteralPath $p -Pattern '^IconFile=(.+)$' | Select-Object -First 1; if ($m) { $f = [Environment]::ExpandEnvironmentVariables($m.Matches[0].Groups[1].Value.Trim()); if (Test-Path -LiteralPath $f) { $src = $f } } }
    $ico = $null
    if ($src -match '\\.ico$') { $ico = New-Object System.Drawing.Icon($src, 48, 48) } else { $ico = [System.Drawing.Icon]::ExtractAssociatedIcon($src) }
    if ($ico) { $bmp = $ico.ToBitmap(); $bmp.Save($dst, [System.Drawing.Imaging.ImageFormat]::Png) }
  } catch {}
}`;
const flushIcons = async () => {
  const batch = icoQ; icoQ = []; icoT = null;
  const dir = path.join(os.tmpdir(), 'artdesk-icons-' + Date.now());
  const done = (vals) => batch.forEach((b, i) => b.res(vals[i] || ''));
  try {
    await P.mkdir(dir, { recursive: true });
    const ps1 = path.join(dir, 'icons.ps1'), list = path.join(dir, 'list.txt');
    await P.writeFile(ps1, '\ufeff' + PS_ICONS, 'utf8');
    await P.writeFile(list, '\ufeff' + batch.map((b) => b.p).join('\r\n'), 'utf8');
    await new Promise((r) => exec(`powershell -NoProfile -STA -ExecutionPolicy Bypass -File "${ps1}" "${list}" "${dir}"`, { timeout: 60000, windowsHide: true }, (err, so, se) => { if (err || se) iconLog('ps-run ' + (err ? err.message : '') + ' ' + String(se || '').slice(0, 400).replace(/\s+/g, ' ')); r(); }));
    const vals = [];
    for (let i = 0; i < batch.length; i++) { try { const img = nativeImage.createFromPath(path.join(dir, i + '.png')); vals.push(img.isEmpty() ? '' : img.resize({ width: 32, height: 32, quality: 'best' }).toDataURL()); } catch (e) { vals.push(''); } }
    done(vals);
  } catch (e) { done([]); }
  P.rm(dir, { recursive: true, force: true }).catch(() => {});
};
const winIcon = (p) => new Promise((res) => { icoQ.push({ p, res }); if (!icoT) icoT = setTimeout(flushIcons, 150); });
// same item may live under OneDrive\Desktop or the plain Desktop (OneDrive backup on/off); try both
const altPaths = (p) => { const H = os.homedir(), L = p.toLowerCase(), out = [p];
  const roots = [path.join(H, 'OneDrive', 'Desktop'), path.join(H, 'OneDrive', 'Робочий стіл'), path.join(H, 'Desktop')];
  for (const r of roots) if (L.startsWith(r.toLowerCase() + path.sep)) { const rest = p.slice(r.length); for (const r2 of roots) if (r2 !== r) out.push(r2 + rest); }
  return out; };
const iconLog = (line) => { try { fs.appendFileSync(path.join(os.homedir(), 'ArtDesk', 'icons-log.txt'), new Date().toISOString() + ' ' + line + '\n'); } catch (e) {} };
const sig = (u) => u ? require('crypto').createHash('md5').update(u).digest('hex').slice(0, 8) + '/' + u.length : 'none';
h('app.icon', async (p0) => {
  if (ICONS.has(p0)) return ICONS.get(p0);
  const cands = altPaths(p0).filter((x) => { try { return fs.existsSync(x); } catch (e) { return false; } });
  const p = cands[0] || p0;
  let tgt = '';
  if (/\.lnk$/i.test(p)) { try { const l = shell.readShortcutLink(p); tgt = l.icon && fs.existsSync(l.icon) ? l.icon : (l.target || ''); } catch (e) { iconLog('readShortcutLink failed ' + p + ' ' + e.message); } }
  if (process.platform === 'win32') {
    for (const c of [tgt && fs.existsSync(tgt) ? tgt : '', p].filter(Boolean)) {
      const u = await winIcon(c); if (!u) iconLog('ps none ' + c);
      if (u) { ICONS.set(p0, u); saveIcons(); return u; }
    }
  }
  if (tgt && fs.existsSync(tgt)) { try { const img = await app.getFileIcon(tgt, { size: 'large' }); if (!img.isEmpty()) { const u = img.resize({ width: 32, height: 32, quality: 'best' }).toDataURL(); ICONS.set(p0, u); saveIcons(); return u; } } catch (e) {} }
  iconLog('fallback exists=' + (cands.length > 0) + ' ' + p0);
  let out = '';
  try {
    let t = p, icoFile = '';
    if (/\.lnk$/i.test(p)) { try { const l = shell.readShortcutLink(p); if (l.icon && /\.ico$/i.test(l.icon) && fs.existsSync(l.icon)) icoFile = l.icon; else if (l.icon && fs.existsSync(l.icon)) t = l.icon; else if (l.target && fs.existsSync(l.target)) t = l.target; } catch (e) {} }
    if (/\.url$/i.test(p)) { try { const m = fs.readFileSync(p, 'utf8').match(/^IconFile=(.+)$/mi); if (m && fs.existsSync(m[1].trim())) { const f = m[1].trim(); if (/\.ico$/i.test(f)) icoFile = f; else t = f; } } catch (e) {} }
    let img = icoFile ? nativeImage.createFromPath(icoFile) : null;
    if (!img || img.isEmpty()) img = await app.getFileIcon(t, { size: 'large' });
    if (img && !img.isEmpty()) out = img.resize({ width: 32, height: 32, quality: 'best' }).toDataURL();
  } catch (e) {}
  ICONS.set(p0, out); if (out) saveIcons(); return out;
});
const THUMBS = new Map();
h('thumb', async (p, size) => {
  const k = p + '|' + (size || 160);
  if (THUMBS.has(k)) return THUMBS.get(k);
  let out = '';
  try { const img = await nativeImage.createThumbnailFromPath(p, { width: size || 160, height: size || 160 }); if (!img.isEmpty()) out = img.toDataURL(); } catch (e) {
    try { if (/\.(png|jpe?g|webp|gif|bmp)$/i.test(p)) { const img = nativeImage.createFromPath(p); if (!img.isEmpty()) out = img.resize({ width: size || 160 }).toDataURL(); } } catch (e2) {}
  }
  if (THUMBS.size > 800) THUMBS.clear();
  THUMBS.set(k, out); return out;
});
// newest pictures inside a folder (and its subfolders, 2 levels), for folder previews
const PIC = /\.(png|jpe?g|webp|gif|kra|psd|ai|clip|tiff?|bmp)$/i;
h('folder.pics', async (dir, n) => {
  if (!fs.existsSync(dir)) dir = altPaths(dir).find((x) => fs.existsSync(x)) || dir;
  const out = [];
  const walk = async (d, depth) => { let E; try { E = await P.readdir(d, { withFileTypes: true }); } catch (e) { return; }
    for (const e of E) { const f = path.join(d, e.name); if (e.isFile() && PIC.test(e.name)) { try { out.push({ f, t: (await P.stat(f)).mtimeMs }); } catch (x) {} } else if (e.isDirectory() && depth < 2 && !e.name.startsWith('.')) await walk(f, depth + 1); if (out.length > 3000) return; } };
  await walk(dir, 0);
  return out.sort((a, b) => b.t - a.t).slice(0, n || 4).map((x) => x.f);
});
