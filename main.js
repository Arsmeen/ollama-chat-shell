const { app, BrowserWindow, ipcMain, Tray, Menu } = require('electron');
const path = require('path');
const fs   = require('fs');

const { isServerUp, ensureModel, askStream, generateStream } = require('./lib/ollama.js');
const history = require('./lib/history.js');

/* ---------- config ---------- */
const built = require('./config.json');
const ext   = path.join(process.cwd(), 'config.json');
const cfg   = fs.existsSync(ext) ? JSON.parse(fs.readFileSync(ext, 'utf8')) : built;

/* ---------- parser rules (parser-rules.json) ---------- */
// same as config.json: a file next to the app (cwd) takes priority over the built-in one,
// so the regexes can be changed without rebuilding. A broken external file -> built-in one is used.
function loadParserRules() {
  const extFile = path.join(process.cwd(), 'parser-rules.json');
  if (fs.existsSync(extFile)) {
    try {
      return JSON.parse(fs.readFileSync(extFile, 'utf8').replace(/^\uFEFF/, ''));
    } catch (e) {
      console.error('[parser-rules] external file is invalid, built-in used:', e.message);
    }
  }
  return require('./parser-rules.json');
}
const parserRules = loadParserRules();
require('./renderer/parser.js').configure(parserRules);   // main process uses it to cut thoughts out of the context
ipcMain.handle('cfg:parser', () => parserRules);

ipcMain.handle('cfg:get', () => {
  try {
    return cfg;
  } catch {
    return {};
  }
});

let curProvider = cfg.tts.use || '';
let curVolume   = (cfg.tts[curProvider]?.volume ?? cfg.tts.volume ?? 100);

function broadcast(channel, data){ BrowserWindow.getAllWindows()
  .forEach(w=>w.webContents.send(channel,data)); }

function buildMenu(){
  const haveOA = !!cfg.tts.OpenAI?.token;
  const haveEL = !!cfg.tts.ElevenLabs?.token;

  const template = [{
  label:'View',
  submenu:[
    {role:'reload'},
    {role:'forcereload'},
    {role:'toggledevtools', accelerator:'Ctrl+Shift+I'}  // ← hotkey is back
    ]
  }, {
    label:'TTS',
    submenu:[
      {label:'System (free)', type:'radio', checked:!curProvider,
       click(){curProvider=''; broadcast('tts-provider',curProvider);} },
      {label:'OpenAI', type:'radio', enabled:haveOA,
       checked:curProvider==='OpenAI',
       click(){curProvider='OpenAI'; broadcast('tts-provider',curProvider);} },
      {label:'ElevenLabs', type:'radio', enabled:haveEL,
       checked:curProvider==='ElevenLabs',
       click(){curProvider='ElevenLabs'; broadcast('tts-provider',curProvider);} },
    ]
  },{
    label:'Volume',
    submenu:[...Array(10).keys()].map(i=>{
      const v=(i+1)*10;
      return {label:v+'%', type:'radio', checked:curVolume===v,
        click(){ curVolume=v; broadcast('tts-volume',v);} };
    })
  }];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

app.whenReady().then(buildMenu);

ipcMain.handle('tts-get-settings', ()=>({provider:curProvider, volume:curVolume}));

let tray = null;
let isQuitting = false;

let isGenerating = false;
let isWindowHidden = false;
let blinkTimer = null;
let blinkState = false;
let ttsBlinkTimer = null;
let ttsBlinkState = false;
// Icon paths
const trayIconNormal = path.join(__dirname, 'assets', 'tray.ico');
const trayIconBlink = path.join(__dirname, 'assets', 'tray_blink.ico');
const trayIconPlay   = path.join(__dirname, 'assets', 'tray_play.ico');

let win;
function send(ch, ...a) { win.webContents.send(ch, ...a); }

function createWindow() {
  win = new BrowserWindow({
    width: 600,
    height: 800,
    webPreferences: { preload: path.join(__dirname, 'preload.js') }
  });

  // --- look for index.html where it actually lives ---
  const htmlPath = fs.existsSync(path.join(__dirname, 'index.html'))
        ? path.join(__dirname, 'index.html')
        : path.join(__dirname, 'renderer', 'index.html');  // fallback

  win.loadFile(htmlPath);

  // === Add tray icon ===
  tray = new Tray(trayIconNormal);
  tray.setToolTip('SoulChat');
  const ctx = Menu.buildFromTemplate([
    { label:'Play',  click(){ sendCmd('play');  } },
    { label:'Pause', click(){ sendCmd('pause'); } },
    { label:'Stop',  click(){ sendCmd('stop');  } },
    { type:'separator' },
    { label:'Show',  click(){ win.show(); } },
    { label:'Exit',  click(){ isQuitting=true; app.quit(); } }
  ]);
  tray.setContextMenu(ctx);

  // Hide the window to tray on minimize (or on close — optional)
  win.on('minimize', (event) => {
    event.preventDefault();
    win.hide();
    isWindowHidden = true;
    //console.log('minimize');
  });

  tray.on('click', () => {
    isWindowHidden = false;
    win.show();
  });

  // (optional) hide on close instead of quitting:
  win.on('close', (event) => {
    if (!isQuitting) {
      event.preventDefault();
      win.hide();
      isWindowHidden = true;
    }
    return false;
  });

  win.webContents.on('did-finish-load', () => {
    send('app:config', cfg);
    //console.log('[main] app:config sent after did-finish-load');
  });

  win.on('show', stopTrayBlink);
}

// ─── IPC helpers ───────────────────────────────────────────────────────
function sendCmd(cmd){ BrowserWindow.getAllWindows()
  .forEach(w=>w.webContents.send('tts-command',cmd)); }

ipcMain.on('tts-state', (_, state) => {
  if (!tray) return;

  if (state === 'playing'){
    clearInterval(ttsBlinkTimer);
    ttsBlinkTimer = setInterval(() => {
      ttsBlinkState = !ttsBlinkState;
      tray.setImage(ttsBlinkState ? trayIconPlay : trayIconNormal);
    }, 500);

  } else {                 // paused / stopped
    clearInterval(ttsBlinkTimer);
    ttsBlinkTimer = null;
    tray.setImage(state==='paused' ? trayIconNormal : trayIconNormal);
  }
});

function startTrayBlink() {
  if (blinkTimer) return;
  blinkTimer = setInterval(() => {
    blinkState = !blinkState;
    tray.setImage(blinkState ? trayIconBlink : trayIconNormal);
  }, 600);
}

function stopTrayBlink() {
  if (blinkTimer) clearInterval(blinkTimer);
  blinkTimer = null;
  tray.setImage(trayIconNormal);
}

async function prepare() {
  if (!(await isServerUp())) { send('ollama:offline'); return; }
  const ismodel = await ensureModel(cfg.model);
  if(ismodel) {
    send('model:ready');
    send('chat:history', history.loadDayEntries(cfg));
    //console.log('a');
  } else {
    send('model:wrong');
    //console.log('b');
  }
}

app.whenReady().then(async () => {
  createWindow();
  // send('app:config', cfg);
  // console.log(cfg.chat_font,cfg.input_font);
  await prepare();
});

/* ---------- IPC ---------- */
ipcMain.handle('ollama:check', prepare);

ipcMain.handle('chat:send', async (_e, { text, images, reasoning = 1 }) => {
  const useGen = cfg.generate_with_images && images?.length;
  const mesInclIfImg = cfg.image_include_messages ?? 0;
  const allCtx = history.loadContext(cfg); // message history (capped by history_max_chars)

  // if there is an image and generate is enabled → keep only the last pair
  const ctx = useGen
    ? (() => {
        let last = [];
        if(mesInclIfImg) {
          last = history.loadDayEntries(cfg).slice(((0 - mesInclIfImg))); // if the last pair is needed
        }
        //console.log("mesInclIfImg: ",mesInclIfImg);
        return last.map(e => history.formatEntry(cfg, e)).join('\n');
        // return allCtx;
      })()
    : allCtx;

  // build the user's text
  let msgText = text;
  if (useGen) {
    if (cfg.image_pre_message) {
      msgText = `${cfg.image_pre_message}\n${msgText}`;
    } else {
      msgText = `${msgText}`;
    }
  }
  const prompt = `${cfg.system_prompt}\n\n${ctx}\n\nUser: ${msgText}\nAssistant:`;
  const temp   = cfg.temperature ?? 0.7;

  //console.log("Promt: ",prompt);

  const stream = useGen
      ? generateStream(cfg.model, prompt, temp, images, reasoning)
      : askStream       (cfg.model, prompt, temp, images, reasoning);

  let ans = '';
  isGenerating = true;
  stream.on('token', t => {
    ans += t;
    send('chat:chunk', t);
  });
  stream.once('end', () => {
    isGenerating = false;
    if (isWindowHidden) startTrayBlink();
    else stopTrayBlink();
    history.addEntry(cfg, { user: text, ai: ans });
    send('chat:done');
  });
  stream.on('error', e => send('chat:error', e.toString()));
  return null;
});