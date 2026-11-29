// Older NTS episodes (before NTS moved its archive to SoundCloud) are on NTS's Mixcloud.
//
// Mixcloud's embedded player won't talk to the app's page (a local file has no web address
// for it to answer), so it isn't embedded. Instead its player page opens in a hidden window
// of its own, where it's an ordinary web page, and the app works its audio element directly:
// play, pause, seek, volume, and the position for the app's own controls.
//
// If Mixcloud changes its player page this can stop working; the app then says the episode
// couldn't be played (with a link to open it on Mixcloud) rather than guessing.

const { BrowserWindow } = require('electron');

const DEBUG = process.argv.includes('--nts-debug');
const log = (...a) => { if (DEBUG) console.log('[mixcloud]', ...a); };
let win = null;
let send = () => {};          // state updates to the player page
let timer = null;
let wanted = { key: '', start: 0, fraction: 0, volume: 0.8 };
let jumped = false, startedAt = 0, lastState = '', lastText = '', triedFull = false;
const widgetUrl = (feed) => `https://player-widget.mixcloud.com/?${new URLSearchParams({ feed, hide_cover: '1', mini: '1', hide_artwork: '1', autoplay: '1' })}`;

function ensureWindow() {
  if (win && !win.isDestroyed()) return win;
  win = new BrowserWindow({
    show: false, width: 480, height: 200, title: 'Mixcloud (NTS older episodes)',
    webPreferences: {
      partition: 'persist:mixcloud', sandbox: true, contextIsolation: true, nodeIntegration: false,
      backgroundThrottling: false, autoplayPolicy: 'no-user-gesture-required'
    }
  });
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.on('closed', () => { win = null; });
  if (DEBUG) win.showInactive();                 // npm run debug: see what Mixcloud's page shows
  if (DEBUG) win.webContents.on('console-message', (_e, level, message) => { if (level >= 3 && !/Electron Security Warning/.test(message)) log('page:', message.slice(0, 200)); });
  return win;
}

// In the player page: find its audio, start it, and report (or apply a command)
const PAGE = (cmd) => `(() => {
  const a = document.querySelector('audio, video');
  const c = ${JSON.stringify(cmd || {})};
  if (!a) {
    // no audio element yet: press the page's own play button, once it's there
    const b = document.querySelector('[aria-label*="play" i], [title*="play" i], button[class*="play" i], [class*="PlayButton" i], [data-testid*="play" i]');
    if (b && c.press) b.click();
    const text = (document.body?.innerText || '').trim().slice(0, 160);
    const buttons = [...document.querySelectorAll('button, [role=button]')].slice(0, 8).map((x) => x.getAttribute('aria-label') || x.title || x.innerText.trim().slice(0, 20) || String(x.className).slice(0, 30));
    return { audio: false, button: !!b, notFound: /can.?t find/i.test(text), text, buttons };
  }
  if (c.volume != null) a.volume = Math.max(0, Math.min(1, c.volume));
  if (c.seek != null && isFinite(c.seek)) a.currentTime = c.seek;
  if (c.play) a.play().catch(() => {});
  if (c.pause) a.pause();
  return { audio: true, playing: !a.paused && !a.ended, position: a.currentTime || 0, duration: isFinite(a.duration) ? a.duration : 0, ended: a.ended, error: a.error ? a.error.code : null, ready: a.readyState };
})()`;

async function run(cmd) {
  if (!win || win.isDestroyed()) return null;
  try { return await win.webContents.executeJavaScript(PAGE(cmd)); } catch { return null; }
}

// keep an eye on the page: start it, jump to the place asked for, and pass the state on
async function tick() {
  const s = await run(jumped ? {} : { press: true, play: true, volume: wanted.volume });
  if (!s) return;
  if (!s.audio) {
    const t = Date.now() - startedAt;
    if (s.text !== lastText) { lastText = s.text; log('page says:', JSON.stringify(s.text), '| buttons:', JSON.stringify(s.buttons)); }
    if (s.notFound && !triedFull) {             // try the episode as a full Mixcloud address instead
      triedFull = true;
      log('Mixcloud says it can’t find it: trying the full address');
      win.loadURL(widgetUrl(`https://www.mixcloud.com${wanted.key}`)).catch(() => {});
      startedAt = Date.now() - 5000;
      return;
    }
    if (s.notFound && t > 8000) { stopTimer(); send({ error: 'Mixcloud says it can’t find it.' }); log('not found, both ways', wanted.key); return; }
    if (t > 30000) { stopTimer(); send({ error: 'Mixcloud didn’t start it.' }); log('no audio after 30s', s); }
    return;
  }
  if (!jumped && s.duration > 0) {
    jumped = true;
    const to = wanted.start > 0 ? wanted.start : wanted.fraction > 0 ? s.duration * wanted.fraction : 0;
    if (to > 0) { await run({ seek: to }); log('jumped to', Math.round(to) + 's of', Math.round(s.duration) + 's'); }
  }
  if (s.error) { send({ error: 'Mixcloud couldn’t play it.' }); log('audio error', s.error); stopTimer(); return; }
  const out = { playing: s.playing, position: Math.round(s.position * 1000), duration: Math.round(s.duration * 1000), ended: s.ended };
  const sig = JSON.stringify(out);
  if (sig !== lastState) { lastState = sig; send(out); }
}
function stopTimer() { clearInterval(timer); timer = null; }

function load(key, start = 0, fraction = 0, volume = 0.8) {
  if (!/^\/NTSRadio\/[a-z0-9-]+\/$/.test(key)) return false;
  wanted = { key, start: +start || 0, fraction: +fraction || 0, volume: +volume };
  jumped = false; triedFull = false; lastText = '';
  startedAt = Date.now(); lastState = '';
  const w = ensureWindow();
  const url = widgetUrl(key);
  log('loading', key);
  w.loadURL(url).then(() => log('page loaded')).catch((e) => log('page failed', e.message));
  stopTimer();
  timer = setInterval(tick, 500);
  return true;
}
const play = () => run({ play: true, press: true });
const pause = () => run({ pause: true });
const seek = (sec) => run({ seek: +sec });
const volume = (v) => { wanted.volume = +v; return run({ volume: +v }); };
function stop() { stopTimer(); if (win && !win.isDestroyed()) win.webContents.loadURL('about:blank').catch(() => {}); }

function init(ipcMain, mainWindow) {
  send = (s) => { if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('mix:state', s); };
  ipcMain.handle('mix:load', (_e, a = {}) => load(String(a.key || ''), a.start, a.fraction, a.volume));
  ipcMain.handle('mix:play', () => play());
  ipcMain.handle('mix:pause', () => pause());
  ipcMain.handle('mix:seek', (_e, sec) => seek(sec));
  ipcMain.handle('mix:volume', (_e, v) => volume(v));
  ipcMain.handle('mix:stop', () => stop());
}

module.exports = { init };
