const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('api', {
  send : data => ipcRenderer.invoke('chat:send', data),
  check:     () => ipcRenderer.invoke('ollama:check'),
  onShutter:   fn => ipcRenderer.on('tool:shutter', () => fn()), // a screenshot was taken while away
  isAway:      () => ipcRenderer.invoke('window:away'),    // hidden, minimized or not in focus
  modelState:  () => ipcRenderer.invoke('model:state'),    // -> { loaded, task }
  modelLoad:   () => ipcRenderer.invoke('model:load'),
  modelUnload: () => ipcRenderer.invoke('model:unload'),
  queueIdle: () => ipcRenderer.send('queue:idle'),      // nothing is being answered or waiting
  cancel:    () => ipcRenderer.invoke('chat:cancel'),    // -> true if a running reply was stopped

  onChunk: fn => ipcRenderer.on('chat:chunk',   (_e,t)=>fn(t)),
  onDone : fn => ipcRenderer.on('chat:done',    (_e, whole, ts)=>fn(whole, ts)),
  replyFiles:    ts => ipcRenderer.invoke('history:files', ts),                  // names of its pictures / tracks
  attachImage:   picture => ipcRenderer.invoke('image:attach', picture),        // -> stored file name
  toolList:      () => ipcRenderer.invoke('tool:list'),                         // the menu "Tools"
  toolRun:       (name, args) => ipcRenderer.invoke('tool:run', { name, args }),
  toolStop:      () => ipcRenderer.invoke('tool:stop'),
  onToolTest:    fn => ipcRenderer.on('ui:tool', (_e, name) => fn(name)),
  removeMessage: (ts, withFiles, keep) => ipcRenderer.invoke('history:remove', { ts, withFiles, keep }),
  releaseImage:  name => ipcRenderer.invoke('image:release', name),              // an attachment was taken back
  onHist : fn => ipcRenderer.on('chat:history', (_e,h)=>fn(h)),
  uiGet  : () => ipcRenderer.invoke('ui:get'),
  onSearch: fn => ipcRenderer.on('ui:search', ()=>fn()),
  onPin   : fn => ipcRenderer.on('ui:pin',    (_e,v)=>fn(v)),
  onTheme : fn => ipcRenderer.on('ui:theme',  (_e,t)=>fn(t)),
  onEditor: fn => ipcRenderer.on('ui:editor', (_e,t)=>fn(t)),
  saveColors: c => ipcRenderer.invoke('theme:custom', c),
  resetColors: base => ipcRenderer.invoke('theme:reset', base),
  onBlur  : fn => ipcRenderer.on('ui:blur', (_e,v)=>fn(v)),
  savePicture: url => ipcRenderer.invoke('picture:save', url),
  getPicture: url => ipcRenderer.invoke('picture:get', url),
  attachAudio: file => ipcRenderer.invoke('audio:attach', file),
  getAudio: url => ipcRenderer.invoke('audio:get', url),
  saveAudio: url => ipcRenderer.invoke('audio:save', url),
  onNotice: fn => ipcRenderer.on('chat:notice',(_e,t)=>fn(t)),
  onCfg  : fn => ipcRenderer.on('app:config',   (_e,c)=>fn(c)),

  onError : fn => ipcRenderer.on('chat:error',   (_e,e)=>fn(e)),
  onOff   : fn => ipcRenderer.on('ollama:offline',(_e,url)=>fn(url)),
  onReady : fn => ipcRenderer.on('model:ready',  ()=>fn()),
  onWrong : fn => ipcRenderer.on('model:wrong',  ()=>fn())
});

contextBridge.exposeInMainWorld('appConfig', {
  get: () => ipcRenderer.invoke('cfg:get'),   // async Promise with the full config
  getParserRules: () => ipcRenderer.invoke('cfg:parser')   // parser-rules.json
});

contextBridge.exposeInMainWorld('ttsSettings',{
  get: ()=> ipcRenderer.invoke('tts-get-settings'),
  onVolume:  cb=> ipcRenderer.on('tts-volume',   (_,v)=>cb(v)),
  onProvider:cb=> ipcRenderer.on('tts-provider', (_,p)=>cb(p))
});

contextBridge.exposeInMainWorld('trayControl',{
  notify: state => ipcRenderer.send('tts-state', state),   // playing|paused|stopped
  onCmd:  cb    => ipcRenderer.on('tts-command', (_,c)=>cb(c))
});