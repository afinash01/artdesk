// Gives the page the same "desktop" API it had inside Claude, backed by this program.
const { ipcRenderer, webUtils } = require('electron');
const call = (n) => (...a) => ipcRenderer.invoke(n, ...a);
const desktop = {
  fs: { exists: call('fs.exists'), readFile: call('fs.readFile'), writeFile: call('fs.writeFile'), mkdir: call('fs.mkdir'), rename: call('fs.rename'), readdir: call('fs.readdir'), stat: call('fs.stat') },
  childProcess: { exec: call('exec') },
  shell: { openPath: call('shell.openPath'), showItemInFolder: call('shell.showItemInFolder'), trashItem: call('shell.trashItem'), openExternal: call('shell.openExternal') },
  os: { homedir: call('os.homedir') },
  permissions: { state: async () => 'granted', request: async () => ({ 'full-access': 'granted' }), manage: async () => {} },
  window: { hide: call('win.hide'), show: call('win.show'), setOptions: call('win.setOptions') },
  app: { dock: { setIcon: async () => {} }, version: call('app.version'), icon: call('app.icon'), iconCache: call('app.iconCache'), pathForFile: (f) => { try { return webUtils.getPathForFile(f); } catch (e) { return f && f.path || ''; } }, thumb: call('thumb'), folderPics: call('folder.pics'), onUpdate: (cb) => ipcRenderer.on('upd', (_e, t) => cb(t)) },
};

// ---- voice: record a short phrase, send it to the ArtDesk server, get text back ----
function makeDictation() {
  const L = { partial: [], final: [], state: [] };
  const emit = (k, v) => L[k].forEach((f) => { try { f(v); } catch (e) {} });
  let rec = null, stream = null, ctx = null, timer = null, busy = false, heard = false;
  const wav = (buf) => {
    const n = buf.length, b = new ArrayBuffer(44 + n * 2), v = new DataView(b);
    const W = (o, t) => { for (let i = 0; i < t.length; i++) v.setUint8(o + i, t.charCodeAt(i)); };
    W(0, 'RIFF'); v.setUint32(4, 36 + n * 2, true); W(8, 'WAVE'); W(12, 'fmt '); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
    v.setUint32(24, 16000, true); v.setUint32(28, 32000, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true); W(36, 'data'); v.setUint32(40, n * 2, true);
    for (let i = 0; i < n; i++) { const x = Math.max(-1, Math.min(1, buf[i])); v.setInt16(44 + i * 2, x < 0 ? x * 0x8000 : x * 0x7fff, true); }
    return Buffer.from(b).toString('base64');
  };
  const finish = async (blob) => {
    try {
      if (!heard) { emit('partial', { text: 'Нічого не почув. Спробуй ще раз.' }); busy = false; emit('state', { state: 'idle' }); return; }
      emit('partial', { text: 'Розпізнаю…' });
      const ab = await blob.arrayBuffer();
      const ac = new AudioContext(); const dec = await ac.decodeAudioData(ab); ac.close();
      const off = new OfflineAudioContext(1, Math.ceil(dec.duration * 16000), 16000);
      const src = off.createBufferSource(); src.buffer = dec; src.connect(off.destination); src.start();
      const out = await off.startRendering();
      const meta = document.querySelector('meta[name="artdesk-server"]');
      const server = (localStorage.getItem('artdesk-server') || (meta && meta.content) || '').replace(/\/+$/, '');
      const r = await ipcRenderer.invoke('stt', { server, audio: wav(out.getChannelData(0)), lang: window.ARTDESK_LANG || 'uk', prompt: window.ARTDESK_VOICE_HINT || '' });
      if (!r || !r.ok) throw new Error((r && r.error) || 'server');
      // Whisper sometimes "hears" stock phrases in noise; ignore them
      if (/(дякую за перегляд|субтитр|продовження слідує|thanks for watching|thank you for watching|підписуйтесь)/i.test(r.text || '')) r.text = '';
      emit('final', { text: r.text || '' });
      if (!r.text) emit('partial', { text: 'Нічого не почув. Спробуй ще раз.' });
    } catch (e) { emit('partial', { text: 'Не вдалося розпізнати. Перевір інтернет або напиши команду.' }); }
    busy = false; emit('state', { state: 'idle' });
  };
  const stop = async () => { clearInterval(timer); timer = null; if (rec && rec.state !== 'inactive') rec.stop(); if (stream) stream.getTracks().forEach((t) => t.stop()); if (ctx) ctx.close().catch(() => {}); stream = ctx = null; };
  const start = async () => {
    if (busy) return; busy = true;
    try { stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } }); }
    catch (e) { busy = false; const er = new Error('mic'); er.code = 'not_granted'; throw er; }
    heard = false; const chunks = []; rec = new MediaRecorder(stream); rec.ondataavailable = (e) => e.data.size && chunks.push(e.data);
    rec.onstop = () => finish(new Blob(chunks, { type: rec.mimeType }));
    // stop by itself after a pause in speech (or after 10 s)
    ctx = new AudioContext(); const an = ctx.createAnalyser(); an.fftSize = 1024; ctx.createMediaStreamSource(stream).connect(an);
    const d = new Float32Array(an.fftSize); const t0 = Date.now(); let spoke = false, quietSince = 0;
    timer = setInterval(() => {
      an.getFloatTimeDomainData(d); let e = 0; for (const x of d) e += x * x; const lvl = Math.sqrt(e / d.length);
      if (lvl > 0.03) { spoke = true; heard = true; quietSince = 0; } else if (spoke && !quietSince) quietSince = Date.now();
      const el = Date.now() - t0;
      if ((spoke && quietSince && Date.now() - quietSince > 1200) || el > 10000 || (!spoke && el > 6000)) stop();
    }, 100);
    rec.start(); emit('state', { state: 'listening' }); emit('partial', { text: 'Слухаю…' });
  };
  return {
    start, stop,
    onPartial: (f) => L.partial.push(f), onFinal: (f) => L.final.push(f), onState: (f) => L.state.push(f),
  };
}
const dictation = makeDictation();
desktop.app.onHotkey = (cb) => ipcRenderer.on('hotkey', (_e, k) => cb(k));
window.ARTDESK_NATIVE = true;
window.claude = { use: async (name) => (name === 'desktop' ? desktop : name === 'dictation' ? dictation : null) };
