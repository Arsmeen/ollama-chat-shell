const { app, BrowserWindow, ipcMain, Tray, Menu, shell } = require('electron');
const path = require('path');
const fs   = require('fs');

const { configure: configureOllama, configureRules, getBaseUrl, isServerUp, ensureModel, askStream, generateStream, isLoaded, load, unload, freeFor } = require('./lib/ollama.js');
const history = require('./lib/history.js');

/* ---------- config ---------- */
const built = require('./config.json');
const ext   = path.join(process.cwd(), 'config.json');
const cfg   = fs.existsSync(ext) ? JSON.parse(fs.readFileSync(ext, 'utf8')) : built;
cfg.allowed_file_extensions ??= built.allowed_file_extensions;   // an older external config.json may not have it
const systemPrompt = require('./lib/system-prompt.js');
const theme = require('./lib/theme.js');
const loadPrompt = () => systemPrompt.load(cfg.system_prompt, [process.cwd(), __dirname]);
let prompt0 = loadPrompt();

// state of the View menu, kept between starts
const uiFile = path.join(process.cwd(), 'ui-state.json');
let pinPanel = false;
let blurPictures = false;
try { ({ pinPanel = false, blurPictures = false } = JSON.parse(fs.readFileSync(uiFile, 'utf8'))); } catch {}
const saveUi = () => fs.writeFileSync(uiFile, JSON.stringify({ pinPanel, blurPictures }));
ipcMain.handle('ui:get', () => ({ pinPanel, blurPictures, theme: theme.current() }));
ipcMain.handle('theme:custom', (_e, colors) => { theme.saveCustom(colors); buildMenu(); });
ipcMain.handle('theme:reset', (_e, base) => { theme.reset(base); buildMenu(); return theme.current(); });
process.env.SOULCHAT_IMAGES = path.resolve(cfg.history_dir || './chat_history', 'images');   // for comfy-image.js
// on quit: remove from Docker Desktop's list the folders the chat shared (tools.json: docker_forget_shares)
app.on('will-quit', () => {
  try {
    const conf = JSON.parse(fs.readFileSync('tools.json', 'utf8').replace(/^\uFEFF/, ''));
    if (conf.docker_forget_shares !== true) return;
    require('child_process').spawn(process.execPath, [path.join(__dirname, 'lib', 'tools', 'forget-shares.js')],
      { detached: true, stdio: 'ignore', windowsHide: true, env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' } }).unref();
  } catch (e) { console.warn('[forget-shares]', e.message); }
});
/* ---------- audio files of the chat: chat_history/audio/reference and /output ---------- */
const audioDir = () => path.resolve(cfg.history_dir || './chat_history', 'audio');
process.env.SOULCHAT_AUDIO = audioDir();                          // for comfy-image.js
const audioFile = url => {                                        // chat-audio:<folder>%2F<name>
  const [dir, name] = decodeURIComponent(url.slice('chat-audio:'.length)).split('/');
  if (!['reference', 'output'].includes(dir) || !name) throw new Error('not a chat audio file');
  return path.join(audioDir(), dir, path.basename(name));
};
ipcMain.handle('audio:attach', async (_e, { name, data }) => {
  const clean = path.basename(String(name)).replace(/[^\p{L}\p{N}._-]+/gu, '_')
    .replace(/^[_.]+|_+(?=\.[^.]*$)/g, '') || 'audio';
  const buf = Buffer.from(data, 'base64'), dir = path.join(audioDir(), 'reference');
  fs.mkdirSync(dir, { recursive: true });
  let file = path.join(dir, clean);
  if (fs.existsSync(file) && !fs.readFileSync(file).equals(buf)) file = path.join(dir, `${Date.now()}_${clean}`);
  fs.writeFileSync(file, buf);
  return 'chat-audio:' + encodeURIComponent('reference/' + path.basename(file)).replace(/_/g, '%5F');
});
// attached pictures: see lib/attachments.js
const attachments = require('./lib/attachments.js');
const toBin = file => shell.trashItem(file);
ipcMain.handle('image:attach', (_e, picture) => attachments.store(cfg, picture));
ipcMain.handle('image:release', (_e, name) => attachments.release(cfg, name, toBin));
app.whenReady().then(() => attachments.cleanup(cfg, toBin));
/* ---------- "download" buttons: the folder used last time, pictures and music apart ---------- */
const saveDirsFile = () => path.resolve(cfg.history_dir || './chat_history', 'save-dirs.json');
function saveDirs() {
  try { return JSON.parse(fs.readFileSync(saveDirsFile(), 'utf8')) || {}; } catch { return {}; }
}
// asks where to save; returns the chosen path, or nothing if the dialog was closed
async function askWhereToSave(sender, kind, name) {
  const { dialog } = require('electron');
  let dir = saveDirs()[kind];
  try { if (!fs.statSync(dir).isDirectory()) dir = null; } catch { dir = null; }   // removed, or a drive is gone
  const r = await dialog.showSaveDialog(BrowserWindow.fromWebContents(sender),
    { defaultPath: path.join(dir || app.getPath(kind), name) });
  if (r.canceled || !r.filePath) return null;
  try {
    fs.mkdirSync(path.dirname(saveDirsFile()), { recursive: true });
    fs.writeFileSync(saveDirsFile(), JSON.stringify({ ...saveDirs(), [kind]: path.dirname(r.filePath) }, null, 2));
  } catch (e) { console.warn('[save]', e.message); }     // the file is still saved
  return r.filePath;
}

ipcMain.handle('audio:get', (_e, url) => fs.promises.readFile(audioFile(url)));
ipcMain.handle('audio:save', async (e, url) => {
  const from = audioFile(url);
  const to = await askWhereToSave(e.sender, 'music', path.basename(from));
  if (to) await fs.promises.copyFile(from, to);
});
const browser = require('./lib/tools/browser.js');
app.on('will-quit', () => browser.kill());
ipcMain.on('queue:idle', () => browser.idle());       // no more messages to answer: close the browser
const apps = require('./lib/tools/apps.js');
apps.configure(cfg.apps);                    // programs the model may start and look at
app.whenReady().then(() => apps.autostart());
configureOllama(cfg);   // server address from ollama_host / ollama_port (defaults: 127.0.0.1:11434)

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
configureRules(parserRules);                                  // parser-rules.json -> "stream"
// ComfyUI answers 403 to requests coming from a page, so pictures are loaded here (directly, no proxy)
// pictures of the private mode live next to the chat history
const imagesDir = () => path.resolve(cfg.history_dir || './chat_history', 'images');
const pictureName = url => path.basename(url.startsWith('chat-image:')
  ? decodeURIComponent(url.slice(11)) : new URL(url).searchParams.get('filename') || 'picture.png');
async function getPicture(url) {
  if (url.startsWith('chat-image:')) {
    const name = pictureName(url);
    const ext = /\.(png|jpg|webp)$/i.exec(name)?.[1].toLowerCase();
    if (!ext) throw new Error('not a picture');
    return { type: 'image/' + (ext === 'jpg' ? 'jpeg' : ext), data: await fs.promises.readFile(path.join(imagesDir(), name)) };
  }
  const u = new URL(url);
  if (u.protocol !== 'http:' || !['127.0.0.1', 'localhost'].includes(u.hostname) || u.pathname !== '/view')
    throw new Error('address not allowed');
  const res = await fetch(u, { redirect: 'error', signal: AbortSignal.timeout(20000) });
  const type = res.headers.get('content-type') || '';
  if (!res.ok || !/^image\/(png|jpe?g|webp|gif)/.test(type)) throw new Error('no picture: HTTP ' + res.status);
  return { type, data: Buffer.from(await res.arrayBuffer()) };
}
ipcMain.handle('picture:get', async (_e, url) => {
  const p = await getPicture(url);
  return `data:${p.type};base64,${p.data.toString('base64')}`;
});
ipcMain.handle('picture:save', async (e, url) => {
  const p = await getPicture(url);
  const name = pictureName(url);
  const to = await askWhereToSave(e.sender, 'pictures', name);
  if (to) await fs.promises.writeFile(to, p.data);
});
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

/* ----- menu "Tools": the model's tools, to try them by hand ----- */
let toolNames = [];
async function refreshTools(){
  const tools = require('./lib/tools');
  await tools.ready(true);
  const set = tools.load();
  toolNames = set.list.map(t => t.function.name);
  buildMenu();
  return set;
}
function toolMenu(){
  const open = name => { win.show(); send('ui:tool', name); };
  const item = (name, label = name) => ({ label: label.replace(/&/g, '&&'), click: () => open(name) });
  const servers = {};                                        // MCP tools are "server__tool"
  for (const name of toolNames.filter(n => n.includes('__'))) {
    const [server, ...rest] = name.split('__');
    (servers[server] ??= []).push(item(name, rest.join('__')));
  }
  return [
    { label:'Test tools…', click: () => open('') },
    { type:'separator' },
    ...toolNames.filter(n => !n.includes('__')).map(n => item(n)),
    ...Object.entries(servers).map(([label, submenu]) => ({ label: 'MCP: ' + label, submenu })),
    { type:'separator' },
    { label:'Refresh the list', click: () => refreshTools().then(set => send('chat:notice', set.notice)).catch(e => send('chat:notice', '⚠️ ' + e.message)) }
  ];
}

let testRun = null;                                          // the tool being tried right now
ipcMain.handle('tool:list', async () => (await refreshTools()).list.map(t => t.function));
ipcMain.handle('tool:stop', () => testRun?.abort());
// the same way as for the model: confirmations, folder rules and Cancel work alike
ipcMain.handle('tool:run', async (_e, { name, args }) => {
  if (testRun) return { error: 'A tool is already running.' };
  testRun = new AbortController();
  const { signal } = testRun;
  try {
    const tools = require('./lib/tools');
    await tools.ready();
    const set = tools.load();
    if (!set.list.some(t => t.function.name === name)) return { error: 'This tool is not available now.' };
    if (set.needsVram(name)) {
      if (currentStream) return { error: 'A reply is being written and this tool needs the video memory: try after it.' };
    }
    const images = [], shown = [];
    const result = await set.run(name, args, signal, images, shown, set.needsVram(name) ? freeFor(cfg.model, signal) : null);
    return { result, images, shown };
  } catch (e) { return { error: e.message }; }
  finally { testRun = null; }
});

function buildMenu(){
  const haveOA = !!cfg.tts.OpenAI?.token;
  const haveEL = !!cfg.tts.ElevenLabs?.token;

  const template = [{
  label:'View',
  submenu:[
    {label:'Always show side panel', type:'checkbox', checked:pinPanel,
     click(item){ pinPanel=item.checked; saveUi(); broadcast('ui:pin',pinPanel); }},
    {label:'Ask for confirmations again',
     click(){ require('./lib/tools/confirm.js').reset(); broadcast('chat:notice','Confirmations are on again (unless auto_approve is set in tools.json).'); }},
    {label:'Blur pictures', type:'checkbox', checked:blurPictures, accelerator:'CmdOrCtrl+B',
     click(item){ blurPictures=item.checked; saveUi(); broadcast('ui:blur',blurPictures); }},
    {type:'separator'},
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
      {type:'separator'},
      {label:'Volume', submenu:[...Array(10).keys()].map(i=>{
      const v=(i+1)*10;
      return {label:v+'%', type:'radio', checked:curVolume===v,
        click(){ curVolume=v; broadcast('tts-volume',v);} };
      })}
    ]
  },{
    label:'Find',
    submenu:[{label:'Search in chat', accelerator:'CmdOrCtrl+F', registerAccelerator:false,
      click(){ broadcast('ui:search'); }}]
  },{
    label:'Colors',
    submenu:[
      ...[['light','Current (light)'],['dark','Dark'],['beige','Beige'],['custom','Custom']].map(([id,label])=>({
        label, type:'radio', checked:theme.load().theme===id, enabled:!!theme.load().themes[id],
        click(){ theme.save(id); broadcast('ui:theme',theme.current()); } })),
      {label:'Customize colors…', click(){ theme.startCustom(); buildMenu(); broadcast('ui:editor',theme.current()); }},
      {type:'separator'},
      {label:'Edit colors file', click(){ theme.save(); shell.openPath(theme.file()); }},
      {label:'Apply colors file', click(){ broadcast('ui:theme',theme.current()); buildMenu(); }}
    ]
  }, { label:'Tools', submenu: toolMenu() }];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

app.whenReady().then(buildMenu);

ipcMain.handle('tts-get-settings', ()=>({provider:curProvider, volume:curVolume}));

let tray = null;
let isQuitting = false;

let isGenerating = false;
let isWindowHidden = false;
// Icon paths
const trayIconNormal = path.join(__dirname, 'assets', 'tray.ico');
const trayIconBlink = path.join(__dirname, 'assets', 'tray_blink.ico');
const trayIconPlay   = path.join(__dirname, 'assets', 'tray_play.ico');
const trayIconWrite  = path.join(__dirname, 'assets', 'tray_write.ico');   // pencil: tokens are arriving
const trayIconWait   = path.join(__dirname, 'assets', 'tray_wait.ico');    // three dots: request sent, no tokens yet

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
    browser.idle();                               // a reload drops the queue
    send('app:config', cfg);
    //console.log('[main] app:config sent after did-finish-load');
  });

  win.on('show', () => {                          // the user opened the chat from the tray
    isWindowHidden = false;
    stopTrayBlink();
    setTrayFlag('error', false);
  });
}

// ─── IPC helpers ───────────────────────────────────────────────────────
function sendCmd(cmd){ BrowserWindow.getAllWindows()
  .forEach(w=>w.webContents.send('tts-command',cmd)); }

/* ---------- tray icon state ----------
 * One timer, one place that decides which icon is shown. While at least one flag is set
 * the tray icon alternates between the normal icon and the icon of the flag with the
 * highest priority (error > writing > waiting > unread > speaking).
 * The error icon does not blink: it stays until the window is shown again.
 */
const TRAY_BLINK_MS = 600;
const trayFlags = { error: false, waiting: false, writing: false, unread: false, speaking: false };
let trayTimer = null;
let trayPhase = false;     // true = overlay icon is shown, false = normal icon
let trayLastOverlay = null;

function trayOverlayIcon() {
  if (trayFlags.writing)  return trayIconWrite;   // tokens are arriving
  if (trayFlags.waiting)  return trayIconWait;    // request sent, waiting for the first token
  if (trayFlags.unread)   return trayIconBlink;   // new reply while the window is hidden
  if (trayFlags.speaking) return trayIconPlay;    // TTS is playing
  return null;
}

function refreshTray() {
  if (!tray) return;
  if (trayFlags.error) {                          // a request failed while the window was hidden:
    clearInterval(trayTimer);                     // steady red "!" (no blinking) until the window is shown
    trayTimer = null;
    trayPhase = false;
    trayLastOverlay = null;
    tray.setImage(trayIconBlink);
    return;
  }
  const icon = trayOverlayIcon();
  if (!icon) {                                    // nothing to signal
    clearInterval(trayTimer);
    trayTimer = null;
    trayPhase = false;
    trayLastOverlay = null;
    tray.setImage(trayIconNormal);
    return;
  }
  if (icon !== trayLastOverlay) {                 // the state changed: show the new icon right away
    trayLastOverlay = icon;
    trayPhase = true;
  }
  if (!trayTimer) {                               // first flag: show the overlay right away
    trayPhase = true;
    trayTimer = setInterval(() => {
      trayPhase = !trayPhase;
      const ic = trayOverlayIcon();
      if (!ic) return refreshTray();
      tray.setImage(trayPhase ? ic : trayIconNormal);
    }, TRAY_BLINK_MS);
  }
  tray.setImage(trayPhase ? icon : trayIconNormal);
}

function setTrayFlag(name, value) {
  if (trayFlags[name] === value) return;
  trayFlags[name] = value;
  refreshTray();
}

ipcMain.on('tts-state', (_, state) => setTrayFlag('speaking', state === 'playing'));

function startTrayBlink() { setTrayFlag('unread', true); }
function stopTrayBlink()  { setTrayFlag('unread', false); }

// Checks the server and the model, then tells the window (model:ready + chat:history).
// Called by the window itself (ollama:check): once at startup and then, without overlapping,
// while Ollama is offline. Concurrent calls share one run, so the history is never sent twice.
let preparing = null;
function prepare() {
  if (!preparing) preparing = doPrepare().finally(() => { preparing = null; });
  return preparing;
}

async function doPrepare() {
  // start Ollama ("needed_by": ["ollama"] in config.json), if it is not running
  await apps.ensure('ollama').catch(e => console.warn('[ollama]', e.message));
  if (!(await isServerUp())) { send('ollama:offline', getBaseUrl()); return; }
  let ismodel;
  try {
    ismodel = await ensureModel(cfg.model);
  } catch (e) {                                   // the server went away while we were talking to it
    console.error('[ollama] ensureModel failed:', e.message);
    send('ollama:offline', getBaseUrl());
    return;
  }
  if(ismodel) {
    send('model:ready');
    send('chat:history', history.loadDayEntries(cfg));
    prompt0 = loadPrompt();                       // View -> Reload picks up edited prompt files
    if (prompt0.notice) send('chat:notice', prompt0.notice);
    refreshTools().then(set => send('chat:notice', set.notice));
    //console.log('a');
  } else {
    send('model:wrong');
    //console.log('b');
  }
}

app.whenReady().then(() => {
  createWindow();
  // No prepare() here: the window asks for it when it has loaded (a push from here
  // could arrive before the page is ready and get lost, which is what the old retry timers were for).
});

/* ---------- IPC ---------- */
ipcMain.handle('ollama:check', prepare);
ipcMain.handle('window:away', () => !win.isVisible() || win.isMinimized() || !win.isFocused());

let currentStream = null;          // the reply that is being generated right now

/* ----- the Load / Unload buttons: the chat model in the video memory ----- */
let modelTask = '';                // '' | 'loading' | 'unloading'
const modelState = async () => ({ loaded: await isLoaded(cfg.model), task: modelTask });
async function changeModel(task, run) {
  if (currentStream || modelTask) return modelState();      // never under a reply
  modelTask = task;
  try { await run(); }
  catch (e) { console.warn('[model]', e.message); send('chat:notice', `⚠️ The model was not ${task === 'loading' ? 'loaded' : 'unloaded'}: ${e.message}`); }
  finally { modelTask = ''; }
  return modelState();
}
ipcMain.handle('model:state', modelState);
ipcMain.handle('model:load', () => changeModel('loading', async () => { await apps.ensure('ollama'); await load(cfg.model); }));
ipcMain.handle('model:unload', () => changeModel('unloading', () => unload(cfg.model)));

// Cancel: closes the connection to Ollama (generation stops) and drops the reply:
// nothing is written to the history. false = nothing to cancel (the reply has just finished).
ipcMain.handle('chat:cancel', () => {
  if (!currentStream) return false;
  const s = currentStream;
  currentStream = null;
  s.abort();
  browser.close().catch(e => console.warn('[browser]', e.message));
  isGenerating = false;
  setTrayFlag('writing', false);
  setTrayFlag('waiting', false);
  return true;
});

/* ----- deleting one message with its reply ----- */
// the files of a reply that are inside the chat's own folders and really exist
function filesOfReply(entry) {
  return history.replyFiles(entry).flatMap(url => {
    try {
      let file;
      if (url.startsWith('chat-image:')) file = path.join(imagesDir(), pictureName(url));
      else if (decodeURIComponent(url.slice('chat-audio:'.length)).startsWith('output/')) file = audioFile(url);
      return file && fs.statSync(file).isFile() ? [file] : [];
    } catch { return []; }
  });
}
ipcMain.handle('history:files', (_e, ts) => filesOfReply(history.findEntry(cfg, ts)).map(f => path.basename(f)));
ipcMain.handle('history:remove', async (_e, { ts, withFiles, keep = [] }) => {
  const entry = history.findEntry(cfg, ts);
  if (!entry) return { removed: false, failed: [] };
  const failed = [];
  for (const file of withFiles ? filesOfReply(entry) : [])
    await shell.trashItem(file).catch(() => failed.push(path.basename(file)));       // to the recycle bin only
  const removed = history.removeEntry(cfg, ts);
  // copies of pictures attached to it, unless another message or a waiting one has them
  if (removed) for (const name of attachments.namesIn(entry.user)) if (!keep.includes(name)) await attachments.release(cfg, name, toBin, ts);
  return { removed, failed };
});

ipcMain.handle('chat:send', async (_e, { text, images, reasoning = 1 }) => {
  if (currentStream) return 'busy';   // one reply at a time (the UI blocks Send while generating)
  browser.busy();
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
  let msgText = history.forModel(text);
  if (useGen) {
    if (cfg.image_pre_message) {
      msgText = `${cfg.image_pre_message}\n${msgText}`;
    } else {
      msgText = `${msgText}`;
    }
  }
  const recent = require('./lib/fit-history.js').fit(ctx, prompt0.text + msgText, cfg);   // leave room for the reply
  const prompt = `${prompt0.text}\n\n${recent}\n\nUser: ${msgText}\nAssistant:`;
  const temp   = cfg.temperature ?? 0.7;

  //console.log("Promt: ",prompt);

  const stream = useGen
      ? generateStream(cfg.model, prompt, temp, images, reasoning)
      : askStream       (cfg.model, prompt, temp, images, reasoning);

  currentStream = stream;
  let ans = '';
  isGenerating = true;
  setTrayFlag('waiting', true);
  let gotToken = false;
  stream.on('token', t => {
    if (!gotToken) {                         // first token (thoughts included): waiting -> writing
      gotToken = true;
      setTrayFlag('writing', true);          // set first, so there is no gap without an icon
      setTrayFlag('waiting', false);
    }
    ans += t;
    send('chat:chunk', t);
  });
  stream.once('end', () => {
    if (currentStream === stream) currentStream = null;
    isGenerating = false;
    setTrayFlag('writing', false);
    setTrayFlag('waiting', false);
    if (isWindowHidden) startTrayBlink();
    else stopTrayBlink();
    const marks = parserRules?.stream || {};
    const whole = require('./lib/merge-thoughts.js').merge(ans, marks.thoughtOpen, marks.thoughtClose);
    const ts = history.addEntry(cfg, { user: text, ai: whole });
    send('chat:done', whole !== ans ? whole : null, ts);
  });
  stream.on('error', e => {
    if (currentStream === stream) currentStream = null;
    apps.ensure('ollama').catch(err => console.warn('[ollama]', err.message));   // it may have crashed
    isGenerating = false;
    setTrayFlag('writing', false);
    setTrayFlag('waiting', false);
    if (isWindowHidden) setTrayFlag('error', true);   // nobody is looking at the chat: show it in the tray
    const info = `${e.message} [prompt: ${prompt.length.toLocaleString('en')} chars]`;
    console.error('[chat] request failed:', info, e.stack || '');
    send('chat:error', info);
  });
  return null;
});