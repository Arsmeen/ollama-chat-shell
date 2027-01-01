// Screenshots for the model: any monitor, or a window of a program that has "screenshot": true
// in config.json. Saved to chat_history/screens/<date>/.
const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');
const confirm = require('./confirm.js');
const apps = require('./apps.js');

const screensDir = () => path.join(path.dirname(process.env.SOULCHAT_IMAGES || path.resolve('chat_history', 'images')), 'screens');
const displays = () => require('electron').screen.getAllDisplays();

function targets() {
  let monitors = [];
  try { monitors = displays().map((d, i) => `desktop${i} (${d.size.width}x${d.size.height})`); } catch {}
  return [...monitors, ...apps.withScreenshot()];
}

// which process owns each window: the title alone could be faked by any web page
function owners(handles, signal) {
  const script = `Add-Type -Name W -Namespace U -MemberDefinition '[DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(System.IntPtr h, out uint pid);'
foreach ($h in @(${handles.join(',')})) { $p = 0; [void][U.W]::GetWindowThreadProcessId([System.IntPtr][long]$h, [ref]$p); "$h $((Get-Process -Id $p -ErrorAction SilentlyContinue).ProcessName)" }`;
  return new Promise((ok, no) => execFile('powershell.exe',
    ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')],
    { windowsHide: true, timeout: 30000, signal }, (e, out) => e ? no(new Error('cannot list the windows: ' + e.message))
      : ok(new Map(String(out).split(/\r?\n/).map(l => l.trim().split(' ')).map(([h, ...n]) => [h, n.join(' ').toLowerCase()])))));
}

async function grab(target, signal) {
  const { desktopCapturer } = require('electron');
  const monitor = /^desktop(\d+)$/i.exec(target);
  if (monitor) {
    const list = displays(), d = list[Number(monitor[1])];
    if (!d) throw new Error('no such monitor. There are: ' + targets().join(', '));
    const sources = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: {
      width: Math.round(d.size.width * d.scaleFactor), height: Math.round(d.size.height * d.scaleFactor) } });
    const s = sources.find(x => x.display_id === String(d.id)) || sources[Number(monitor[1])];
    if (!s || s.thumbnail.isEmpty()) throw new Error('the screen could not be captured');
    return { img: s.thumbnail, label: 'Desktop' + monitor[1] };
  }
  const app = apps.withScreenshot().includes(target) && apps.get(target);
  if (!app) throw new Error('screenshots are not allowed for this. Possible: ' + targets().join(', '));
  if (process.platform !== 'win32') throw new Error('window screenshots work on Windows only');
  const sources = await desktopCapturer.getSources({ types: ['window'], thumbnailSize: { width: 2560, height: 2560 } });
  if (!sources.length) throw new Error('no windows to capture');
  const handle = s => s.id.split(':')[1];
  const who = await owners(sources.map(handle).filter(h => /^\d+$/.test(h)), signal);
  const wanted = apps.processName(app).replace(/\.exe$/i, '').toLowerCase();
  const area = s => s.thumbnail.getSize().width * s.thumbnail.getSize().height;
  const best = sources.filter(s => who.get(handle(s)) === wanted && !s.thumbnail.isEmpty()).sort((a, b) => area(b) - area(a))[0];
  if (!best) throw new Error(`no visible window of ${target}: it is not running or minimized. A monitor (desktop0) can be captured instead.`);
  return { img: best.thumbnail, label: target.replace(/[^\p{L}\p{N}_-]+/gu, '_'), title: best.name };
}

const save = (img, label) => store(img.toJPEG(90), label);
// also used by the browser tools
function store(data, label) {
  const d = new Date(), two = n => String(n).padStart(2, '0');
  const day = `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`;
  const stamp = day.replace(/-/g, '') + two(d.getHours()) + two(d.getMinutes()) + two(d.getSeconds());
  const dir = path.join(screensDir(), day);
  fs.mkdirSync(dir, { recursive: true });
  for (let n = 1; ; n++) {
    const file = path.join(dir, `${label}_${stamp}${n > 1 ? ` (${n})` : ''}.jpg`);
    try { fs.writeFileSync(file, data, { flag: 'wx' }); return file; }
    catch (e) { if (e.code !== 'EEXIST' || n > 99) throw e; }
  }
}

// a camera click for the person who is looking elsewhere
function click(cfg) {
  const win = require('electron').BrowserWindow.getAllWindows()[0];
  if (cfg.screenshot_sound !== false && win && (!win.isVisible() || win.isMinimized() || !win.isFocused())) win.webContents.send('tool:shutter');
}

module.exports = { targets, store, tools: {
  screenshot: {
    description: 'Take a screenshot and look at it (you see it in the next message).',      // the targets are added in index.js
    parameters: { type: 'object', properties: { target: { type: 'string' } }, required: ['target'] },
    async run({ target }, cfg, signal, images) {
      target = String(target || '').trim();
      if (cfg.auto_approve !== true && !await confirm('Let the model take a screenshot?',
        `${target}\nIt is saved in chat_history/screens.`)) return 'The user denied the screenshot.';
      if (signal?.aborted) return 'Cancelled.';
      await new Promise(r => setTimeout(r, 400));                    // the question has to leave the screen
      const { img, label, title } = await grab(target, signal);
      if (signal?.aborted) return 'Cancelled.';
      const file = save(img, label), { width, height } = img.getSize();
      const small = Math.max(width, height) <= 1600 ? img : img.resize(width > height ? { width: 1600 } : { height: 1600 });
      images.push(small.toJPEG(85).toString('base64'));
      click(cfg);
      return `Screenshot ${images.length} of ${target}${title ? ` (window "${title}")` : ''}, ${width}x${height}, saved: ${file}`;
    }
  }
} };
