const chat   = document.getElementById('chat');
const bar    = document.getElementById('file-bar');
const input  = document.getElementById('input');
const fileSel= document.getElementById('fileSel');

const sendB  = document.getElementById('send');
const clearB = document.getElementById('clear');
const checkB = document.getElementById('check');
const plusB  = document.getElementById('plus');
const minusB = document.getElementById('minus');
const attachB= document.getElementById('attach');

/* ---------- config ---------- */
let fullCfg   = null;      // the whole config.json
let allTTS    = {};        // reference to fullCfg.tts
let ttsCfg    = null;      // active provider configuration
let curProvider = '';      // '' | 'OpenAI' | 'ElevenLabs'
let curVolume   = 1;       // 0-1 (single source of truth!)
let currentAudio = null;

(async () => {
  const [cfg, menu] = await Promise.all([
    window.appConfig.get(),      // config.json
    window.ttsSettings.get()     // {provider, volume} from the menu
  ]);

  fullCfg = cfg;
  allTTS  = cfg.tts || {};

  /* the menu takes priority over config.tts.use */
  curProvider = menu.provider || (allTTS.use || '');
  curVolume   = (menu.volume !== undefined
                ? menu.volume
                : (allTTS.volume ?? 100)) / 100;

  selectProvider();              // compute ttsCfg
})();

/* reply parsing rules (parser-rules.json) */
const parserRulesReady = window.appConfig.getParserRules()
  .then(r => window.OutputParser.configure(r))
  .catch(e => console.error('[parser-rules] load failed:', e));

let streamDiv=null, files=[];  // files = [{name,data}]
let generating=false;          // a reply is being generated: Send works as Cancel
let running=null;              // the message being answered (to put it back on Cancel)
let codeFiles = []; 
let maxMsgs=0;

let chatInitialized = false;   // the history has been shown (it is shown once per page load)

let ollamaWaitTimer = null;

const TW={base:'https://cdn.jsdelivr.net/gh/jdecked/twemoji@17.0.3/',folder:'assets/svg',ext:'.svg'};

// --- TTS volume and settings ---------
ttsSettings.get().then(({provider,volume})=>{
  curVolume = volume/100;
  curProvider = provider;
  selectProvider();              // function defined below
});

ttsSettings.onVolume(v => {
  curVolume = v / 100;
  if (currentAudio) currentAudio.volume = curVolume;
  console.log('curVolume: ', curVolume);
});
ttsSettings.onProvider(p=>{ curProvider=p; selectProvider(); });

function detectLanguage(name){
  const ext = name.split('.').pop().toLowerCase();
  const map = {
    js:'javascript', jsx:'javascript',
    ts:'typescript', tsx:'typescript',
    py:'python', php:'php', rb:'ruby',
    html:'html', css:'css', scss:'scss',
    json:'json', go:'go', rs:'rust',
    c:'c', h:'c', cpp:'cpp', hpp:'cpp',
    cs:'csharp', java:'java', kt:'kotlin',
    swift:'swift', sh:'bash', bat:'bat',
    csv:'csv'
  };
  return map[ext] ?? 'text';
}

function selectProvider(){
  if (!curProvider){
    ttsCfg = null;                   // system TTS
    return;
  }
  const source = allTTS[curProvider];
  if (!source){          // in case the menu picked it but the config doesn't have it
    ttsCfg = null;
    return;
  }
  ttsCfg = {...source, provider:curProvider};
  // volume may be in a sub-item:
  if (source.volume !== undefined) curVolume = source.volume/100;
}

// --- bookmarks --------------------------------------------------------------
const bookmarks = [];
const navUp   = document.getElementById('navUp');
const navDown = document.getElementById('navDown');
const playback= document.getElementById('playback');
const stopBtn = document.getElementById('stopBtn');

function updateNavState(){
  const y = chat.scrollTop;
  const up   = bookmarks.some(b => b.y <  y-4);
  const down = bookmarks.some(b => b.y >  y+4);
  navUp.disabled   = !up;
  navDown.disabled = !down;
  navUp.classList.toggle('enabled', up);
  navDown.classList.toggle('enabled', down);
}

chat.addEventListener('scroll', updateNavState);

navUp.addEventListener('click', () => {
  const y = chat.scrollTop;
  const target = [...bookmarks].reverse().find(b => b.y < y-4);
  if (target) chat.scrollTo({top: target.y-4, behavior:'smooth'});
});

navDown.addEventListener('click', () => {
  const y = chat.scrollTop;
  const target = bookmarks.find(b => b.y > y+4);
  if (target) chat.scrollTo({top: target.y-4, behavior:'smooth'});
});

// --- playback --------------------------------------------------------
let currentUtter = null;

function currentAssistantElem(){
  const msgs = [...chat.querySelectorAll('.assistant')];
  const mid  = chat.getBoundingClientRect().top + chat.clientHeight/2;
  return msgs.find(m=>{
    const r = m.getBoundingClientRect();
    return r.top<=mid && r.bottom>=mid;
  }) || msgs[msgs.length-1];
}

// drawn icons: emoji such as ⏸ showed up as a broken character
const svgIcon = body => `<svg width="14" height="14" viewBox="0 0 14 14" fill="currentColor" aria-hidden="true">${body}</svg>`;
const ICONS = {
  up:      svgIcon('<path d="M7 3l5 7H2z"/>'),
  down:    svgIcon('<path d="M7 11L2 4h10z"/>'),
  play:    svgIcon('<path d="M3.5 2l8.5 5-8.5 5z"/>'),
  pause:   svgIcon('<path d="M3 2h3v10H3zM8 2h3v10H8z"/>'),
  stop:    svgIcon('<path d="M3 3h8v8H3z"/>'),
  find:    svgIcon('<circle cx="7" cy="7" r="4" fill="none" stroke="currentColor" stroke-width="1.400"/><circle cx="7" cy="7" r="1.500"/><path d="M7 .500v2.500M7 11v2.500M.500 7H3M11 7h2.500" stroke="currentColor" stroke-width="1.400"/>'),
  speaker: svgIcon('<path d="M1 5h3l4-3.5v11L4 9H1z"/><path d="M9.800 4.500a3.500 3.500 0 010 5M11 2.800a6 6 0 010 8.400" fill="none" stroke="currentColor" stroke-width="1.300" stroke-linecap="round"/>'),
  loop:    svgIcon('<path d="M2.500 7V6a2.500 2.500 0 012.500-2.500h6M11.500 7v1A2.500 2.500 0 019 10.500H3M9.500 1.500l2 2-2 2M4.500 8.500l-2 2 2 2" fill="none" stroke="currentColor" stroke-width="1.400" stroke-linecap="round" stroke-linejoin="round"/>')
};
navUp.innerHTML = ICONS.up; navDown.innerHTML = ICONS.down; stopBtn.innerHTML = ICONS.stop; playback.innerHTML = ICONS.speaker;

let ttsState = 'stopped';          // 'playing' | 'paused' | 'stopped'
let ttsJob = 0;                    // changes on stop, so a chunk that arrives late is not played
let lastSource = 'tts';            // what was started last: 'tts' | 'music'

function resetPlaybackBtn(){
  currentAudio = null;
  currentUtter = null;
  playback.innerHTML = ICONS.speaker;
  stopBtn.style.display = 'none';
  notifyTray('stopped');
}

function setPlayBtn(icon, showStop = false){     // 'speaker' | 'play' | 'pause'
  playback.innerHTML = ICONS[icon];
  stopBtn.style.display = showStop ? 'flex' : 'none';
}

function notifyTray(state){   // state of the speech: 'playing' | 'paused' | 'stopped'
  if (ttsState !== 'playing' && state === 'playing') lastSource = 'tts';   // started or continued
  ttsState = state;
  updateMedia();
}

function splitByChunks(txt, size){
  if(!size || txt.length <= size) return [txt];

  const parts = [];
  const punct = /[.!?…]/g;             // end of sentence

  while (txt.length > size){
    let cut = size;

    /* find the nearest punctuation mark starting from position size */
    punct.lastIndex = size;
    const p = punct.exec(txt);
    if (p){
      cut = p.index + 1;               // include the character itself
      /* include the following whitespace, if any */
      while (cut < txt.length && /\s/.test(txt[cut])) cut++;
    } else {
      /* if there is no punctuation → cut at the first space after size */
      const space = txt.indexOf(' ', size);
      cut = space !== -1 ? space + 1 : txt.length;
    }

    parts.push(txt.slice(0, cut).trim());
    txt = txt.slice(cut);
  }

  if (txt.length) parts.push(txt.trim());
  return parts;
}

async function speakOpenAI(text) {
  const parts = splitByChunks(text, ttsCfg.chunk || 0);
  let idx = 0;
  let preload = null; // { url, audio }

  const job = ++ttsJob;
  // Async chunk loading function
  async function fetchChunk(i) {
    if(i >= parts.length) return null;
    const res = await fetch('https://api.openai.com/v1/audio/speech', {
      method:'POST',
      headers:{
        'Content-Type':'application/json',
        'Authorization':`Bearer ${ttsCfg.token}`
      },
      body:JSON.stringify({
        model: ttsCfg.model || 'gpt-4o-mini-tts',
        input: parts[i],
        voice: ttsCfg.voice || 'shimmer',
        format:'wav',
        speed: ttsCfg.speed || 1.0
      })
    });
    const buf = await res.arrayBuffer();
    const blob = new Blob([buf], {type:'audio/wav'});
    const url  = URL.createObjectURL(blob);
    const audio = new Audio(url);
    audio.volume = curVolume;
    return { url, audio };
  }

  // Main loop
  async function playNext() {
    if(job !== ttsJob) return;
    if(idx >= parts.length) { resetPlaybackBtn(); return; }

    // If this is the first chunk — load it
    if(!preload) preload = await fetchChunk(idx);

    if(job !== ttsJob) return;
    notifyTray('playing');
    currentAudio = preload.audio;

    // Start loading the next chunk in advance
    const preloadNextPromise = fetchChunk(idx + 1);

    // Set end handlers
    currentAudio.addEventListener('ended', async () => {
      // Release the blob
      URL.revokeObjectURL(preload.url);

      idx++;
      preload = await preloadNextPromise;
      playNext();
    }, {once:true});
    currentAudio.addEventListener('error', resetPlaybackBtn, {once:true});
    await currentAudio.play();
  }

  playNext();
}

async function speakElevenLabs(text){
  const chunkSize = ttsCfg.chunk || 0;
  const parts = splitByChunks(text, chunkSize);
  let idx = 0;
  const job = ++ttsJob;

  async function playNext(){
    if (job !== ttsJob) return;
    if (idx >= parts.length){ resetPlaybackBtn(); return; }

    try{
      const res = await fetch(
        `https://api.elevenlabs.io/v1/text-to-speech/${ttsCfg.voice}`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'xi-api-key':   ttsCfg.token
        },
        body: JSON.stringify({
          text:      parts[idx],
          model_id:  ttsCfg.model || 'eleven_flash_v2_5',
          voice_settings: {stability: 0.4, similarity_boost: 0.7, speed: ttsCfg.speed || 1.0}
        })
      });

      if (!res.ok){                         // ← response check
        throw new Error(`ElevenLabs HTTP ${res.status}`);
      }

      const buf  = await res.arrayBuffer();
      const blob = new Blob([buf], {type:'audio/mpeg'});
      const url  = URL.createObjectURL(blob);
      const au   = new Audio(url);
      au.volume = curVolume;
      if (job !== ttsJob) return;
      currentAudio = au;

      au.addEventListener('ended', () => { idx++; playNext(); }, {once:true});
      au.addEventListener('error',  resetPlaybackBtn,            {once:true});
      await au.play();

    }catch(err){
      console.error('ElevenLabs TTS error:', err);
      resetPlaybackBtn();
    }
  }
  playNext();
}

// --- select elements -------------------------------------------------------
// input - selected above
// const micBtn  = document.getElementById('micBtn');

// --- Speech Recognition ------------------------------------------------------
let recognition      = null;
let recognizing      = false;

if ('SpeechRecognition' in window || 'webkitSpeechRecognition' in window){
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  recognition            = new SR();
  recognition.lang       = 'ru-RU';     // the language can be changed
  recognition.continuous = true;
  recognition.interimResults = true;

  recognition.onresult = e => {
    let chunk = '';
    for (let i = e.resultIndex; i < e.results.length; ++i){
      chunk += e.results[i][0].transcript;
    }
    input.value += (input.value && !input.value.endsWith(' ')?' ':'') + chunk.trim();
  };

  // auto-restart while the button is active
  recognition.onend = () => { if (recognizing) recognition.start(); };
  //
  recognition.onerror  = e => console.error('SR error:', e.error);
  recognition.onstart  = () => console.log('SR started');
  recognition.onspeechend = () => console.log('speech end');
}

// --- control functions ------------------------------------------------------
// function startRec(){
//   if (!recognition) return;
//   recognizing = true;
//   micBtn.classList.add('active');
//   recognition.start();
// }
// function stopRec(){
//   if (!recognition) return;
//   recognizing = false;
//   micBtn.classList.remove('active');
//   recognition.stop();
// }
// micBtn.addEventListener('click', () => recognizing ? stopRec() : startRec());

// --- stop dictation on ANY send --------------------------------------
// const _send = send;              // your existing function
// window.send = function(){
//   if (recognizing) stopRec();
//   return _send.apply(this, arguments);
// };

playback.addEventListener('click', async () => {
  const selected = (window.getSelection()?.toString() || '').trim();

  /* --- external TTS (OpenAI / ElevenLabs) ---------------------------------- */
  if (ttsCfg && (ttsCfg.provider === 'OpenAI' || ttsCfg.provider === 'ElevenLabs')) {
    if (currentAudio) {
      currentAudio.volume = curVolume; 
      if (currentAudio.paused){ await currentAudio.play(); setPlayBtn('pause', true); notifyTray('playing'); }
      else                   { currentAudio.pause();       setPlayBtn('play', true);  notifyTray('paused'); }
      return;
    }
    if (ttsState !== 'stopped') return;          // the first part is still being loaded

    const text = selected || spokenText(currentAssistantElem());
    if(!text) return;

    setPlayBtn('pause', true);
    notifyTray('playing');
    if (ttsCfg.provider === 'OpenAI') speakOpenAI(text);
    else                              speakElevenLabs(text);
    return;
  }

  /* ─── SpeechSynthesis ───────────────────────────────────────────── */
  /* 1. Control already playing audio (pause/resume) */
  if (currentUtter) {
    if (speechSynthesis.paused) {          // ► resume
      speechSynthesis.resume();
      setPlayBtn('pause', true);
      notifyTray('playing');
    } else {                               // ❚❚ pause
      speechSynthesis.pause();
      setPlayBtn('play', true);
      notifyTray('paused');
    }
    return;
  }

  /* 2. Start speaking the selected text if nothing is playing */
  if (selected) {
    const u = new SpeechSynthesisUtterance(selected);
    u.volume = curVolume;
    currentUtter = u;
    setPlayBtn('pause', true);
    notifyTray('playing');
    u.onend = u.onerror = () => { if (currentUtter === u) resetPlaybackBtn(); };
    speechSynthesis.speak(u);
    return;
  }

  /* 3. Start speaking the current reply */
  const msg = currentAssistantElem();
  if (!msg) return;

  const u = new SpeechSynthesisUtterance(spokenText(msg));
  u.volume = curVolume;
  currentUtter = u;
  setPlayBtn('pause', true);
  notifyTray('playing');
  u.onend = u.onerror = () => { if (currentUtter === u) resetPlaybackBtn(); };
  speechSynthesis.speak(u);
});

stopBtn.addEventListener('click', ()=>{
  ttsJob++;
  if(currentAudio) currentAudio.pause();
  speechSynthesis.cancel();
  resetPlaybackBtn();
});

// the text of a reply without the tool frames and players
function spokenText(msg){
  if(!msg) return '';
  msg.classList.add('tts-read');
  const text = msg.innerText;
  msg.classList.remove('tts-read');
  return text;
}

// --- inject a bookmark button into every AI reply --------------------------
function attachBookmark(msgEl){
  const dot = document.createElement('button');
  dot.className = 'bookmark-btn';
  msgEl.style.position='relative';
  msgEl.appendChild(dot);

  // Get the number of characters in the message text
  const charCount = msgEl.textContent ? msgEl.textContent.length : 0;

  if(charCount > 0) {
    // Create an element to show the character count
    const charCountElement = document.createElement('span');
    charCountElement.classList.add('char-count'); // Add a class for styling
    charCountElement.textContent = charCount;

    // Insert the character-count element after bookmark-btn
    msgEl.appendChild(charCountElement);
  }

  dot.addEventListener('click', ()=>{
    const active = dot.classList.toggle('active');
    if(active){
      bookmarks.push({elem:msgEl, y:msgEl.offsetTop});
      bookmarks.sort((a,b)=>a.y-b.y);
    }else{
      const i = bookmarks.findIndex(b=>b.elem===msgEl);
      if(i>-1) bookmarks.splice(i,1);
    }
    updateNavState();
  });
}

// --- twemoji helper ---------------------------------------------------------
function renderEmoji(node){
  if(window.twemoji) twemoji.parse(node,TW);
}

// render the navigation panel right away
renderEmoji(document.getElementById('nav'));
// render the microphone button right away
// setInterval(() => {
//       renderEmoji(document.getElementById('micBtn'));
// }, 1500);
//renderEmoji(document.getElementById('input-bar'));

function hideUserCode(root){
  const mkIcon = f => `<span class="file-icon" title="${f.filename}">📄</span>`;
  let html = root.innerHTML;

  // Find the first ```startcode and the last ```endcode
  const start = html.indexOf('```startcode');
  const end   = html.lastIndexOf('```endcode');

  if (start !== -1 && end !== -1 && end > start) {
    let codeBlock = html.slice(start + 12, end);
    // Keep only the pieces "filename": "..."
    let files = [];
    // Crude parser: finds all filenames in the text, ignoring everything between them
    codeBlock.replace(/"filename"\s*:\s*"([^"]+)"/g, (match, fname) => {
      files.push({filename: fname});
    });

    // Replace only this block with icons (if anything was found)
    if (files.length) {
      html = html.slice(0, start) + files.map(mkIcon).join(' ') + html.slice(end + 11); // 11 = length of '```endcode'
      root.innerHTML = html;
    }
    return;
  }
  // if the block is not found — leave unchanged
}

function decodeHTMLEntities(str){
  const txt = document.createElement('textarea');
  txt.innerHTML = str;
  return txt.value;
}

// Markdown filter. The replacement rules live in parser-rules.json -> "markdown".
function simpleMarkdownToHtml(md) {
  // 1. Save all <main ...>...</main> (code and thought boxes must stay untouched).
  // The placeholder sits on its own line, so line-based rules (^---$, ^# ...) still
  // work for text that directly follows a box.
  const codeBlocks = [];
  md = md.replace(/<main[^>]*>[\s\S]*?<\/main>/gi, function(m) {
    codeBlocks.push(m);
    return `\n\uFFF7main${codeBlocks.length-1}\uFFF8\n`; // Special placeholder
  });

  // 2. Apply markdown rules only to the rest
  md = window.OutputParser.markdown(md);

  // no empty lines between two frames that follow each other
  md = md.replace(/\uFFF8(?:\s|<br>)+(?=\uFFF7)/g, '\uFFF8');

  // 3. Restore <main ...>...</main>
  md = md.replace(/\n?\uFFF7main(\d+)\uFFF8\n?/g, (m, i) => codeBlocks[+i]);

  return md;
}

/* ---------- code frame navigation (▲ ▼ in the frame header) ---------- */
// An arrow that leads nowhere (first frame has no ▲, last frame has no ▼) is hidden.
function updateCodeNav(root){
  const boxes = [...root.querySelectorAll('.code-box:not(.tool-info)')];
  boxes.forEach((b, i) => {
    const up = b.querySelector('.code-nav-btn[data-dir="-1"]');
    const dn = b.querySelector('.code-nav-btn[data-dir="1"]');
    if(up) up.classList.toggle('nav-off', i === 0);
    if(dn) dn.classList.toggle('nav-off', i === boxes.length - 1);
  });
}

// one delegated handler for all messages: scroll to the previous / next frame of the same message
chat.addEventListener('click', e => {
  const btn = e.target.closest('.code-nav-btn');
  if(!btn) return;
  const box   = btn.closest('.code-box');
  const boxes = [...box.closest('.msg').querySelectorAll('.code-box:not(.tool-info)')];
  const target = boxes[boxes.indexOf(box) + Number(btn.dataset.dir)];
  if(!target) return;
  target.scrollIntoView({ behavior: 'smooth', block: 'start' });
  target.classList.remove('nav-flash'); void target.offsetWidth;   // restart the animation
  target.classList.add('nav-flash');
});

function enhanceCodeBlocks(root){
  // Parsing is done by renderer/parser.js using the rules from parser-rules.json.
  // The input is the same text as before (innerHTML); preprocessing (&lt; -> < etc.)
  // is also described in parser-rules.json -> "preprocess".
  const parts = window.OutputParser.parse(root.innerHTML).map(p => {
    if (p.type === 'text')    return { type: 'html', content: p.text };
    if (p.type === 'thought') return { type: 'thou', text: decodeHTMLEntities(p.text), label: p.label };
    return { type: 'code', lang: p.lang, text: decodeHTMLEntities(p.text) };
  });

  // Processing and assembly
  root.innerHTML = '';
  for(const p of parts){
    if(p.type === 'html'){
      // plain text is passed through as is
      const tmp = document.createElement('div');
      tmp.innerHTML = p.content;
      tmp.childNodes.forEach(n=>root.appendChild(n));
    } else if(p.type === 'code'){
      // wrap code in a frame; "tool-…" = prompts and settings of a tool call
      const wrapper = document.createElement('main');
      const tool = p.lang.startsWith('tool-');
      wrapper.className = 'code-box' + (tool ? ' tool-info' : '');

      const header = document.createElement('div');
      header.className = 'code-header';
      header.innerHTML =
        `<div class="code-left">` +
          `<span class="code-nav">` +
            `<button class="code-nav-btn" data-dir="-1" title="Previous code block">▲</button>` +
            `<button class="code-nav-btn" data-dir="1" title="Next code block">▼</button>` +
          `</span>` +
          `<span>${tool ? p.lang.slice(5) : p.lang}</span>` +
        `</div><button>copy</button>`;

      const pre  = document.createElement('pre');
      const code = document.createElement('code');
      code.className = 'language-' + p.lang;
      code.textContent  = p.text;
      pre.appendChild(code);

      wrapper.append(header, pre);
      root.appendChild(wrapper);
    } else if(p.type === 'thou') {
      // wrap thoughts in their own frame
      const box   = document.createElement('main');
      box.className = 'thought-box collapsed';   // collapsed by default

      const head  = document.createElement('div');
      head.className = 'thought-header';
      head.innerHTML = `<span>${p.label || 'Thoughts'}</span>
                        <button class="toggle-thoughts">▼</button>`;

      const pre   = document.createElement('pre');
      pre.textContent = p.text;  // or decodeHTMLEntities(p.text) if needed

      box.append(head, pre);
      root.appendChild(box);
    }
  }
  root.innerHTML = simpleMarkdownToHtml(root.innerHTML);
  updateCodeNav(root);
  if (!root._copyDelegated) {
    root.addEventListener('click', function(e){
      if(e.target.tagName === 'BUTTON' && e.target.textContent === 'copy'){
        const codeBox = e.target.closest('.code-box');
        const code    = codeBox && codeBox.querySelector('pre code');
        if(code){
          navigator.clipboard.writeText(code.textContent);

          // select the copied text so it is clear what is in the clipboard
          const sel = window.getSelection();
          const range = document.createRange();
          range.selectNodeContents(code);
          sel.removeAllRanges();
          sel.addRange(range);

          // the selection disappears on the next click, so also mark the last copied box
          document.querySelectorAll('.code-box.last-copied')
            .forEach(b => b.classList.remove('last-copied'));
          codeBox.classList.add('last-copied');

          let hint = document.createElement('span');
          hint.textContent  = 'stored to clipboard';
          hint.className = 'copy-hint';
          e.target.parentElement.appendChild(hint);
          setTimeout(()=>hint.remove(), 1300);
        }
      }
    });
    root._copyDelegated = true;
  }
  // delegate expand/collapse for all .toggle-thoughts
  if(!root._thouToggle){
    root.addEventListener('click', e=>{
      const btn = e.target.closest('.toggle-thoughts');
      if(btn){
        btn.closest('.thought-box').classList.toggle('collapsed');
      }
    });
    root._thouToggle = true;
  }
}

/* helpers */
function add(txt='',cls='system'){
  const d=document.createElement('div');
  d.className='msg '+cls;
  if(cls==='assistant') {
    d.textContent=txt;
    if(txt == '') {
      if(!d.classList.contains('typing')) d.classList.add('typing');
    } else {
      // when adding messages from history, non-empty text has to be processed
      enhanceCodeBlocks(d);
      attachBookmark(d); // call attachBookmark
    }
  } else if(cls==='user') {
    const names = [];
    d.textContent=txt.replace(/\n?`📎 chat-attach:([\w.%-]+)`/g, (m, n) => {
      try { names.push(decodeURIComponent(n)); return ''; } catch { return m; }
    }).replace(/^\n+/, '');
    hideUserCode(d);
    if(names.length) d.prepend(attachedIcons(names));              // first, like attached files
  } else {
    d.innerHTML=txt;
  }
  renderEmoji(d);
  chat.appendChild(d);
  chat.scrollTop=chat.scrollHeight;
  trim();
  return d;
}
// attached pictures of a sent message: hover shows the name, a click copies it
function attachedIcons(names){
  const row = document.createElement('div');
  row.className = 'attached';
  for(const name of names){
    const b = pictureButton('attach-icon', name, 'M2.500 3h11v10h-11zM4 11.500l3-3.500 2 2 1.500-1.500 2 3M10.500 5.500v.100', () => {
      navigator.clipboard.writeText(name).then(() => {
        b.title = 'Copied: ' + name;
        b.classList.add('copied');
        setTimeout(() => { b.title = name; b.classList.remove('copied'); }, 1200);
      }).catch(e => console.warn('[copy]', e.message));
    });
    b.dataset.name = name;
    row.appendChild(b);
  }
  return row;
}
function trim(){
  if(maxMsgs<=0)return;
  let pairs=0;
  [...chat.children].forEach(c=>{ if(c.classList.contains('assistant')) pairs++; });
  while(pairs>maxMsgs){
    chat.removeChild(chat.firstChild); chat.removeChild(chat.firstChild); pairs--;
  }
}
function refreshBar(){
  bar.innerHTML='';
  queueMicrotask(paintSend);
  if(!files.length && !codeFiles.length){ bar.style.display='none'; return; }
  bar.style.display='flex';
  files.forEach((f,i)=>{
    const div=document.createElement('div');
    div.className='file-item'; div.textContent=f.name;
    const x=document.createElement('button'); x.textContent='✕';
    x.onclick=()=>{ const [gone] = files.splice(i,1); refreshBar(); releaseFiles([gone]); };
    div.appendChild(x); bar.appendChild(div);
  });
  codeFiles.forEach((f,i)=>{
    const div=document.createElement('div');
    div.className='file-item'; div.textContent=f.filename;
    const x=document.createElement('button'); x.textContent='✕';
    x.onclick=()=>{ codeFiles.splice(i,1); refreshBar(); };
    div.appendChild(x); bar.appendChild(div);
  });
}

/* config */
function applyConfig(c) {
  document.documentElement.style.setProperty('--chat-font', c.chat_font || '0.7rem');
  document.documentElement.style.setProperty('--input-font', c.input_font || '0.7rem');
  maxMsgs = c.history_max_messages || 0;
  renderEmoji(document.getElementById('nav'));
}

window.api.onCfg(applyConfig);                                   // pushed by main on page load
window.appConfig.get().then(applyConfig).catch(e => console.error('[config]', e));   // and pulled, whichever is first
setTimeout(() => renderEmoji(document.getElementById('nav')), 1000);

/* history */
window.api.onHist(async arr => {
  if (chatInitialized) return;  // already shown: a repeated check must not draw the history again
  chatInitialized = true;       // set before the await, so two quick messages cannot both pass
                                // (also when arr.length === 0: no file existed, that's fine)
  await parserRulesReady;       // parser rules must be loaded before the first render
  // remove "Initializing…" if present
  if(chat.firstChild && chat.firstChild.className && chat.firstChild.className.includes('system') && chat.firstChild.textContent.includes('Initializing')) {
    chat.removeChild(chat.firstChild);
  }
  arr.forEach(e=>{ const u = add(e.user,'user'); markPair(u, add(e.ai,'assistant'), e.ts); });
  setTimeout(()=>{
    renderEmoji(chat);
    trim();
    chat.scrollTop = chat.scrollHeight;
  },50);
});

/* send */
/* ---------- Load / Unload the chat model ---------- */
const loadB = document.getElementById('loadModel'), unloadB = document.getElementById('unloadModel');
let model = { loaded: null, task: '' };         // loaded: null = unknown (no server)
function paintModel(){
  loadB.textContent = model.task === 'loading' ? '…' : 'Load';
  unloadB.textContent = model.task === 'unloading' ? '…' : 'Unload';
  const busy = generating || !!model.task;
  loadB.disabled = busy || model.loaded !== false;
  unloadB.disabled = busy || model.loaded !== true;
}
async function askModel(call){
  try { model = await call() || model; }
  catch (e) { console.warn('[model]', e); }
  paintModel();
}
const refreshModel = () => askModel(window.api.modelState);
loadB.onclick = () => { model.task = 'loading'; paintModel(); askModel(window.api.modelLoad); };
unloadB.onclick = () => { model.task = 'unloading'; paintModel(); askModel(window.api.modelUnload); };
// the model can leave memory by itself (keep_alive) or be loaded by a message: keep looking
setInterval(refreshModel, 3000);

/* ---------- message queue ----------
 * What is sent while a reply is being written waits in a queue. Every message has a bubble above
 * the input: the one being answered, the waiting ones and the draft. A click opens it in the input.
 */
const queueBar = document.getElementById('queueBar');
let queue = [];                // waiting: {id, input, files, codeFiles, reasoning}
let view = 'draft';            // what the input shows: 'draft' | 'running' | id of a waiting one
let draft = { input: '', files: [], codeFiles: [] };       // the draft while something else is shown
let paused = false;            // after Cancel or an error nothing is sent by itself
let queueBusy = false;         // messages are being answered; its end is told to the app (browser tools)
let bellDue = false;           // a reply of the running queue used tools
let nextId = 1;

// "ring": the bell after this very reply, not only after the whole queue
const ringBox = document.getElementById('ringBox'), ringOne = document.getElementById('ringOne');
ringBox.querySelector('span').innerHTML = svgIcon('<path d="M7 1.500a3.500 3.500 0 00-3.500 3.500v3L2 10.500h10L10.500 8V5A3.500 3.500 0 007 1.500zM5.500 11.500a1.500 1.500 0 003 0z"/>');
ringOne.onchange = () => {
  const box = view === 'running' ? running : queue.find(q => q.id === view);
  if(box) box.ring = ringOne.checked;            // the draft's mark is read with its text
  renderQueue();
};
const snapshot = () => ({ input: input.value, files: [...files], codeFiles: [...codeFiles], ring: ringOne.checked });
const sendable = box => !!(box.input.trim() || box.files.length);
function fill(box){
  input.value = box.input; files = [...box.files]; codeFiles = [...box.codeFiles];
  ringOne.checked = !!box.ring;
  refreshBar();
}
function setView(target, box){
  view = target;
  input.readOnly = target === 'running';
  input.classList.toggle('sent', target === 'running');
  document.body.classList.toggle('viewing-sent', target === 'running');
  fill(box);
}
// edits of the shown message are kept when another one is opened
function keep(){
  if(view === 'draft') draft = snapshot();
  else if(view !== 'running') Object.assign(queue.find(q => q.id === view) || {}, snapshot());
}
function openBubble(target){
  if(target === view) return;
  const box = target === 'running' ? running : target === 'draft' ? null : queue.find(q => q.id === target);
  if(target !== 'draft' && !box) return;
  keep();
  setView(target, target === 'draft' ? draft : box);
  input.focus();
  paintSend();
  dispatch();                    // leaving a waiting message may let the queue go on
}
// files are added to the draft, not to a message that is already being answered
const leaveSent = () => { if(view === 'running') openBubble('draft'); };

function paintSend(){
  if(queueBusy && !generating && !queue.length){ queueBusy = false; window.api.queueIdle(); }
  const cancel = view === 'running' || (view === 'draft' && generating && !sendable(snapshot()));
  sendB.textContent = cancel ? 'Cancel' : 'Send';
  sendB.classList.toggle('cancel', cancel);
  // not offered for the last one: the end of the queue rings anyway
  const at = queue.findIndex(q => q.id === view);
  ringBox.hidden = !(view === 'draft' ? generating && sendable(snapshot())
    : view === 'running' ? queue.length > 0 : at >= 0 && at < queue.length - 1);
  renderQueue();
}
function setSendButton(){
  paintModel();
  if(!generating) setTimeout(refreshModel, 0);
  paintSend();
}

const BUBBLE = '<svg width="18" height="16" viewBox="0 0 18 16" fill="currentColor" aria-hidden="true"><path d="M2 1h14a1 1 0 011 1v9a1 1 0 01-1 1H8l-5 3.5V12H2a1 1 0 01-1-1V2a1 1 0 011-1z"/></svg>';
const brief = box => {
  const text = box.input.trim().replace(/\s+/g, ' ');
  const more = box.files.length + box.codeFiles.length;
  return (text.length > 80 ? text.slice(0, 80) + '…' : text || '(empty)') + (more ? ` [files: ${more}]` : '');
};
function renderQueue(){
  const shown = queue.length > 0 || view !== 'draft' || (generating && sendable(snapshot()));
  queueBar.hidden = !shown;
  queueBar.replaceChildren();
  if(!shown) return;
  const bubble = (kind, id, label, box) => {
    const b = document.createElement('button');
    const ring = view === id ? ringOne.checked : box.ring;
    b.className = 'bubble ' + kind + (view === id ? ' open' : '') + (ring ? ' ring' : '');
    b.innerHTML = BUBBLE;
    b.title = `${label}${ring ? ', with a bell' : ''}: ${brief(view === id ? snapshot() : box)}`;
    b.onclick = () => openBubble(id);
    queueBar.appendChild(b);
  };
  if(generating && running) bubble('running', 'running', 'Being answered', running);
  for(const q of queue){
    bubble('queued', q.id, paused ? 'Waiting (paused)' : 'Waiting', q);
    const x = document.createElement('button');
    x.className = 'bubble-x'; x.textContent = '✕'; x.title = 'Remove from the queue';
    x.onclick = () => drop(q.id);
    queueBar.appendChild(x);
  }
  bubble('draft', 'draft', 'Typing now', view === 'draft' ? snapshot() : draft);
  if(paused && queue.length){
    const go = document.createElement('button');
    go.className = 'bubble-go'; go.innerHTML = ICONS.play; go.title = 'Continue the queue';
    go.onclick = () => { keep(); paused = false; setView('draft', draft); paintSend(); dispatch(); };
    queueBar.appendChild(go);
  }
}
function drop(id){
  if(view === id){ keep(); setView('draft', draft); }
  const gone = queue.find(q => q.id === id)?.files || [];
  queue = queue.filter(q => q.id !== id);
  releaseFiles(gone);
  if(!queue.length) paused = false;
  paintSend();
  dispatch();
}

// sends the next waiting message, unless it is open for editing
function dispatch(){
  if(generating || paused || !queue.length || queue[0].id === view) return;
  start(queue.shift());
}

function send(){
  if(view === 'running') return;
  const box = { ...snapshot(), reasoning: +document.getElementById('reasonSel').value };
  if(view === 'draft'){
    if(!sendable(box)) return;           // Enter on an empty field must not cancel a reply
    queue.push({ ...box, id: nextId++ });
    setView('draft', { input: '', files: [], codeFiles: [] });
  } else {                               // a waiting message was edited: back to its place
    if(sendable(box)) Object.assign(queue.find(q => q.id === view), box);
    else {                                                 // emptied = removed
      const gone = queue.find(q => q.id === view).files;
      queue = queue.filter(q => q.id !== view);
      setView('draft', draft);
      releaseFiles(gone);
    }
    if(view !== 'draft') setView('draft', draft);
  }
  input.scrollTop = 0; input.setSelectionRange(0, 0);
  paused = false;
  dispatch();
  paintSend();
}

function start(item){
  let text = item.input.trim();
  const pictures = item.files.filter(f => !f.audio), tracks = item.files.filter(f => f.audio);
  // one mark per picture: shown as an icon with its name, read by the model as "[image file: name]"
  const mark = f => '`📎 chat-attach:' + encodeURIComponent(f.name).replace(/[_!~*'()]/g, c => '%' + c.charCodeAt(0).toString(16).toUpperCase()) + '`';
  if (pictures.length) text = [text, ...pictures.map(mark)].filter(Boolean).join('\n');
  if (tracks.length) text = [text, ...tracks.map(f => `\`🎵 ${f.audio}\``)].filter(Boolean).join('\n');

  if(item.codeFiles.length) {
    text = '```startcode\n' + JSON.stringify(item.codeFiles, null, 2) + '\n```endcode\n\n' + text;
  }

  const userDiv = add(text||'<img>','user'); // the text is added to the chat feed here
  running = { ...item, userDiv };

  if(!document.body.classList.contains('pinned')) setNavOpen(false);
  stick = true;
  streamDiv=add('','assistant');
  generating=true; queueBusy=true; setSendButton();
  window.api.send({ text, images: pictures.map(f=>f.data), reasoning: item.reasoning });
}

// Takes the message being answered (and the partial reply) out of the chat. Its text and
// attachments return to the input; if something else is there or waiting, they go to the front
// of the queue, which then pauses. Used after Cancel and after a failed request.
function rollbackLastSend(){
  const sent = running;
  bellDue = false;
  if(streamDiv) streamDiv.remove();
  if(sent && sent.userDiv) sent.userDiv.remove();
  streamDiv=null; generating=false; running=null;
  if(view === 'running') setView('draft', draft);

  if(sent){
    const { userDiv, ...item } = sent;
    if(!queue.length && view === 'draft' && !sendable(snapshot())){
      setView('draft', item);
    } else {
      queue.unshift(item);
      paused = true;
      openBubble(item.id);
    }
  }
  setSendButton();
  input.focus();
  input.setSelectionRange(input.value.length, input.value.length);
  updateNavState();
}

// Cancel: stop the model, then roll the message back
async function cancelSend(){
  if(!generating) return;
  const stopped = await window.api.cancel();
  if(!stopped) return;                   // the reply has just finished, onDone takes care of it
  rollbackLastSend();
}

sendB.onclick = () => sendB.classList.contains('cancel') ? cancelSend() : send();
input.addEventListener('input', paintSend);
/* ----- send on Enter ----- */
input.addEventListener('keydown', e => {
  if (e.key === 'Enter' && !e.shiftKey) {
    e.preventDefault();
    send();
  }
  // If Shift+Enter — default behavior: new line
});

/* ---------- deleting a message together with its reply ---------- */
function markPair(userDiv, reply, ts){
  if(!ts || !userDiv) return;
  userDiv.dataset.ts = reply.dataset.ts = ts;
  const b = pictureButton('msg-del', 'Delete this message and its reply',
    'M3 4.500h10M6.500 4.500V3h3v1.500M4.500 4.500l.700 8.500h5.600l.700-8.500', () => askDelete(Number(ts)));
  userDiv.appendChild(b);
}

async function askDelete(ts){
  if(document.getElementById('ask')) return;
  const names = await window.api.replyFiles(ts);
  const shade = document.createElement('div'), box = document.createElement('div'), text = document.createElement('p');
  shade.id = 'ask'; box.className = 'ask-box';
  const attached = !!chat.querySelector(`.msg.user[data-ts="${ts}"] .attach-icon`);
  text.textContent = 'Do you really want to delete this message and the reply to it?' +
    (attached ? '\n\nCopies of pictures attached to it go to the recycle bin, unless used elsewhere.' : '') +
    (names.length ? `\n\nFiles made by the reply (they would go to the recycle bin):\n${names.slice(0, 10).join('\n')}` +
      (names.length > 10 ? `\n… and ${names.length - 10} more` : '') : '');
  box.appendChild(text);
  const button = (label, cls, action) => {
    const b = document.createElement('button');
    b.textContent = label; b.className = cls;
    b.onclick = () => { shade.remove(); action?.(); };
    box.appendChild(b);
    return b;
  };
  const no = button('Cancel', '', null);
  button(names.length ? 'Delete messages only' : 'Delete', 'danger', () => removeMessage(ts, false));
  if(names.length) button('Delete messages and files', 'danger', () => removeMessage(ts, true));
  shade.onclick = e => { if(e.target === shade) shade.remove(); };
  shade.onkeydown = e => { if(e.key === 'Escape') shade.remove(); };
  shade.appendChild(box);
  document.body.appendChild(shade);
  no.focus();
}

async function removeMessage(ts, withFiles){
  try {
    const { removed, failed } = await window.api.removeMessage(ts, withFiles, [...pendingPictures()]);
    if(removed) chat.querySelectorAll(`.msg[data-ts="${ts}"]`).forEach(m => m.remove());
    else add('⚠️ This message is no longer in the current history.');
    if(failed.length) add('⚠️ Not moved to the recycle bin: ' + failed.join(', '));
    updateMedia();
    updateNavState();
  } catch(e) { add('⚠️ Not deleted: ' + e.message); }
}

/* ---------- keeping the end of the chat in view ---------- */
let stick = true;                  // false after the user scrolls up, true again at the bottom
let lastTop = 0, followUntil = Date.now() + 4000;      // the first seconds: the history is being drawn
chat.addEventListener('scroll', () => {
  if(chat.scrollHeight - chat.scrollTop - chat.clientHeight < 40) stick = true;
  else if(chat.scrollTop < lastTop) stick = false;
  lastTop = chat.scrollTop;
});
function follow(){ if(stick) chat.scrollTop = chat.scrollHeight; }
function followFor(ms){
  followUntil = Math.max(followUntil, Date.now() + ms);
  requestAnimationFrame(follow);
  setTimeout(follow, 150);
  setTimeout(follow, 500);
}
const late = () => { if(generating || Date.now() < followUntil) requestAnimationFrame(follow); };
new MutationObserver(late).observe(chat, { childList:true, subtree:true, characterData:true });
chat.addEventListener('load', late, true);             // pictures and emoji images

/* streaming */
window.api.onChunk(t => {
  if (streamDiv && generating){
    streamDiv.rawText = (streamDiv.rawText || '') + t;   // players and pictures replace text on screen
    streamDiv.textContent = streamDiv.rawText.replace(/^(~{4,})tool-[\w-]+\n[\s\S]*?\n\1[ \t]*(?:\n|$)/gm, '');
    follow();                               // only if the user has not scrolled up
  }
});
// a short bell, made here so that no sound file is needed
let bellContext = null;
function ding(){
  bellContext ??= new AudioContext();
  bellContext.resume();
  const t = bellContext.currentTime;
  for(const [freq, level] of [[1568, 0.25], [4186, 0.08]]){
    const osc = bellContext.createOscillator(), gain = bellContext.createGain();
    osc.frequency.value = freq;
    gain.gain.setValueAtTime(0.0001, t);
    gain.gain.exponentialRampToValueAtTime(Math.max(0.0002, level * curVolume), t + 0.01);
    gain.gain.exponentialRampToValueAtTime(0.0001, t + 1.4);
    osc.connect(gain).connect(bellContext.destination);
    osc.start(t); osc.stop(t + 1.5);
  }
}

// a camera shutter: two short bursts of noise, the second one a little duller
function shutter(){
  bellContext ??= new AudioContext();
  bellContext.resume();
  const t = bellContext.currentTime, rate = bellContext.sampleRate;
  for(const [delay, seconds, freq, level] of [[0, 0.035, 3500, 0.9], [0.11, 0.06, 1800, 0.7]]){
    const buffer = bellContext.createBuffer(1, Math.ceil(rate * seconds), rate), data = buffer.getChannelData(0);
    for(let i = 0; i < data.length; i++) data[i] = (Math.random() * 2 - 1) * (1 - i / data.length) ** 3;
    const noise = bellContext.createBufferSource(), filter = bellContext.createBiquadFilter(), gain = bellContext.createGain();
    noise.buffer = buffer;
    filter.type = 'bandpass'; filter.frequency.value = freq; filter.Q.value = 0.8;
    gain.gain.value = level * curVolume;
    noise.connect(filter).connect(gain).connect(bellContext.destination);
    noise.start(t + delay);
  }
}
window.api.onShutter(shutter);

window.api.onDone((whole, ts) => {
  if(running && streamDiv) markPair(running.userDiv, streamDiv, ts);
  // the bell waits until the queue has nothing more to send, unless this message was marked
  const marked = !!running?.ring;
  bellDue ||= /^`🔧 /m.test(streamDiv?.rawText || '');
  const more = queue.length > 0 && !paused && queue[0].id !== view;
  generating=false; running=null;
  if(view === 'running') setView('draft', draft);
  setSendButton();
  setTimeout(dispatch, 0);                       // the next waiting message, after this one is drawn
  if(!streamDiv) return;
  if(fullCfg?.tool_done_sound !== false && (marked || (!more && bellDue)))
    window.api.isAway().then(away => { if(away) ding(); });       // in the tray or not in focus
  if(!more) bellDue = false;
  // drawn again from the raw text; "whole" = the reply with its thoughts joined into one block
  if(whole || streamDiv.rawText) streamDiv.textContent = whole || streamDiv.rawText;
  enhanceCodeBlocks(streamDiv);
  attachBookmark(streamDiv);
  renderEmoji(streamDiv);
  if(streamDiv.classList.contains('typing')) streamDiv.classList.remove('typing');
  updateNavState();
  followFor(1500);                          // formatting, emoji and pictures still change the height
});

/* attach */
attachB.onclick=()=>fileSel.click();

// Allowed file types: images + the extensions from config.json -> allowed_file_extensions.
// The same list is used for the file dialog and for drag & drop.
let allowedExt = new Set();
window.appConfig.get().then(c => {
  const list = (c.allowed_file_extensions || [])
    .map(x => String(x).trim().toLowerCase())
    .filter(Boolean)
    .map(x => x.startsWith('.') ? x : '.' + x);
  allowedExt = new Set(list);
  fileSel.accept = ['image/*', ...list].join(',');
}).catch(e => console.error('[config] allowed_file_extensions:', e));

const isAudio = f => f.type.startsWith('audio/') || /\.(mp3|wav|flac|ogg|m4a|opus)$/i.test(f.name);
const isAllowedFile = f => f.type.startsWith('image/') || isAudio(f) || !allowedExt.size ||   // no list -> no restriction
  allowedExt.has((/\.[^.]+$/.exec(f.name) || [''])[0].toLowerCase());

// names of attached pictures that messages not yet in the history still need
function pendingPictures(){
  const lists = [files, view !== 'draft' ? draft.files : [], running ? running.files : [],
    ...queue.filter(q => q.id !== view).map(q => q.files)];
  return new Set(lists.flat().filter(f => !f.audio).map(f => f.name));
}
// attachments that were taken back: the app removes its copy if nothing else uses it
function releaseFiles(gone){
  const needed = pendingPictures();
  for(const f of gone)
    if(!f.audio && !f.keep && !needed.has(f.name)) window.api.releaseImage(f.name).catch(e => console.warn('[picture]', e.message));
}

// the name under which the chat keeps an attached picture
async function storedName(name, data){
  try { return await window.api.attachImage({ name, data }) || name; }
  catch (e) { console.warn('[picture]', e.message); return name; }
}

async function addFiles(list){
  leaveSent();
  const rejected=[];
  for(const f of list){
    if(!isAllowedFile(f)){ rejected.push(f.name); continue; }
    if(isAudio(f)){
      if(f.size > 50e6){ add('⚠️ Audio file is larger than 50 MB: '+f.name); continue; }
      const data = await new Promise(r => { const fr = new FileReader(); fr.onload = () => r(fr.result.split(',')[1]); fr.readAsDataURL(f); });
      files.push({ name: f.name, audio: await window.api.attachAudio({ name: f.name, data }) });
    }else if(f.type.startsWith('image/')){
      const data=await new Promise(r=>{
        const fr=new FileReader();
        fr.onload=()=>r(fr.result.split(',')[1]); fr.readAsDataURL(f);
      });
      files.push({name: await storedName(f.name, data), data});
    }else{
      await addCodeFile(f);     // new
    }
  }
  refreshBar();
  if(rejected.length) add('⚠️ Unsupported file type: '+rejected.join(', '));
}

fileSel.onchange=async e=>{
  await addFiles([...e.target.files]);
  fileSel.value='';
};

/* ----- drag & drop files onto the input bar (the Files button lights up) ----- */
const dropZone = document.getElementById('input-bar');
const dragHasFiles = e => !!e.dataTransfer && [...e.dataTransfer.types].includes('Files');
const dragOff = () => attachB.classList.remove('drag-over');

// a file dropped anywhere else must not make the window navigate to that file
window.addEventListener('dragover', e => { if(dragHasFiles(e)) e.preventDefault(); });
window.addEventListener('drop',     e => { if(dragHasFiles(e)) e.preventDefault(); dragOff(); });
window.addEventListener('dragend',  dragOff);

dropZone.addEventListener('dragenter', e => {
  if(!dragHasFiles(e)) return;
  e.preventDefault(); attachB.classList.add('drag-over');
});
dropZone.addEventListener('dragover', e => {
  if(!dragHasFiles(e)) return;
  e.preventDefault(); e.dataTransfer.dropEffect='copy'; attachB.classList.add('drag-over');
});
dropZone.addEventListener('dragleave', e => {
  if(!e.relatedTarget || !dropZone.contains(e.relatedTarget)) dragOff();
});
dropZone.addEventListener('drop', e => {
  if(!dragHasFiles(e)) return;
  e.preventDefault(); dragOff();
  addFiles([...e.dataTransfer.files]);
});

async function addCodeFile(file){
  const text = await file.text();
  codeFiles.push({
    language : detectLanguage(file.name),
    filename : file.name,
    code     : text.replace(/"/g,'\\"')   // escape
  });
  refreshBar();
}

/* clear */
// Clear only hides: the messages are set aside (a reply being written goes on there) until Unclear
const unclearB = document.getElementById('unclear'), cleared = document.createElement('div');
clearB.onclick=()=>{
  cleared.append(...chat.childNodes);
  unclearB.hidden = !cleared.childNodes.length;
  updateMedia();
};
unclearB.onclick=()=>{
  chat.prepend(...cleared.childNodes);           // back in front of what came after Clear
  unclearB.hidden = true;
  stick = true;
  chat.scrollTop = chat.scrollHeight;
  updateNavState();
};

/* ---------- height of the input area: drag its top edge ---------- */
const inputBar = document.getElementById('input-bar'), resizer = document.getElementById('inputResize');
const USUAL = 81;                              // the height of index.html
let wantedHeight = USUAL;
try { wantedHeight = Number(localStorage.getItem('inputHeight')) || USUAL; } catch {}
function setInputHeight(h){
  const value = Math.round(Math.max(USUAL, Math.min(h, window.innerHeight * 0.6)));
  inputBar.style.height = value + 'px';
  if(stick) chat.scrollTop = chat.scrollHeight;
  return value;
}
const storeHeight = () => { try { localStorage.setItem('inputHeight', String(wantedHeight)); } catch {} };
setInputHeight(wantedHeight);
window.addEventListener('resize', () => setInputHeight(wantedHeight));       // a small window limits it for a while
resizer.addEventListener('pointerdown', e => {
  e.preventDefault();
  const startY = e.clientY, startHeight = parseFloat(inputBar.style.height) || USUAL;
  resizer.setPointerCapture(e.pointerId);
  resizer.classList.add('drag');
  const move = ev => { wantedHeight = setInputHeight(startHeight + startY - ev.clientY); };
  const end = () => {
    resizer.classList.remove('drag');
    resizer.removeEventListener('pointermove', move);
    storeHeight();
  };
  resizer.addEventListener('pointermove', move);
  resizer.addEventListener('lostpointercapture', end, { once: true });
});
resizer.addEventListener('dblclick', () => { wantedHeight = setInputHeight(USUAL); storeHeight(); });

/* font +/- */
function adj(d){ const s=parseFloat(getComputedStyle(chat).fontSize);
  const n=Math.max(10,s+d); chat.style.fontSize=n+'px'; input.style.fontSize=n+'px'; }
plusB.onclick =()=>adj( 2); minusB.onclick=()=>adj(-2);

function stopOWTimer() {
  if (ollamaWaitTimer) {
    clearInterval(ollamaWaitTimer);
    ollamaWaitTimer = null;
  }
}

/* misc UI */
/* ----- connection to Ollama -----
 * The window asks main for the state (ollama:check) once at startup. Checks never overlap,
 * and only while Ollama is offline they are repeated every 5 s; the repeat stops by itself
 * as soon as it is ready or the model is wrong.
 */
let checking = false, ollamaReady = false, offlineShown = false, manualCheck = false;

async function runCheck(){
  if(checking) return;          // the previous check is still running
  checking = true;
  try { await window.api.check(); }
  catch(e){ console.error('[check]', e); }
  finally { checking = false; }
}

checkB.onclick=()=>{ manualCheck = true; add('⏳ Checking Ollama…'); runCheck(); };
// A failed request: the message goes back to the input (as after Cancel),
// the error text stays in the chat. It is not saved to the history.
window.api.onError(e=>{
  if(generating) rollbackLastSend();
  else { generating=false; running=null; setSendButton(); }
  add('⚠️ '+e);
});

// Offline: say so once (not every 5 s) and keep trying
window.api.onOff((url) => {
  ollamaReady = false;
  if (!offlineShown || manualCheck) {
    add('⚠️ Ollama not running' + (url ? ' at ' + url : '') + ', waiting...');
    offlineShown = true;
  }
  manualCheck = false;
  if (!ollamaWaitTimer) ollamaWaitTimer = setInterval(runCheck, 5000);
});

// Ready: stop the repeats
window.api.onReady(() => {
  stopOWTimer();
  if (!ollamaReady || manualCheck) add('✅ Ollama ready!');
  ollamaReady = true; offlineShown = false; manualCheck = false;
  input.focus();
});

window.api.onWrong(() => {
  stopOWTimer();
  manualCheck = false;
  add('⚠️ Ollama model wrong! Exit, change and start once more...');
});

// tray menu: the speech or the music, whichever was started last; music if nothing is being read
window.trayControl?.onCmd(cmd => {
  const track = musicTrack();
  if (track && (ttsState === 'stopped' || lastSource === 'music')) {
    if (cmd === 'play')  track.play().catch(e => console.warn('[audio]', e.message));
    if (cmd === 'pause') track.pause();
    if (cmd === 'stop')  { track.pause(); track.currentTime = 0; updateMedia(); }
    return;
  }
  if (cmd === 'play'  && ttsState !== 'playing') playback.click();
  if (cmd === 'pause' && ttsState === 'playing') playback.click();
  if (cmd === 'stop') stopBtn.click();
});

add('⏳ Initializing…');
runCheck();                // the one startup check

/* ---------- search in the chat (Ctrl+F) ----------
 * Matches are found in the text of the messages (also across inline formatting such as
 * **bold**) and marked with the CSS Custom Highlight API, so the DOM is not touched.
 * Enter / Shift+Enter or the arrows jump to the next / previous match, Esc closes.
 */
const searchBar   = document.getElementById('searchbar');
const searchInput = document.getElementById('searchInput');
const searchCount = document.getElementById('searchCount');
let sMatches = [], sIndex = -1;

const hasHighlights = typeof CSS !== 'undefined' && CSS.highlights && typeof Highlight !== 'undefined';

function foldCase(str){            // toLowerCase that never changes the length of the text
  let out = '';
  for(const ch of str){ const l = ch.toLowerCase(); out += l.length === ch.length ? l : ch; }
  return out;
}

function findMatches(query){
  const result = [];
  const q = foldCase(query);
  if(!q) return result;

  for(const msg of chat.querySelectorAll('.msg')){
    const nodes = [];                       // text nodes of the message and where they start
    let full = '';
    const walker = document.createTreeWalker(msg, NodeFilter.SHOW_TEXT, {
      acceptNode: n => n.parentElement && !n.parentElement.closest('button, .char-count, .copy-hint')
        ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_REJECT
    });
    for(let n; (n = walker.nextNode());){ nodes.push({ node: n, start: full.length }); full += n.nodeValue; }
    const byName = [...msg.querySelectorAll('.attach-icon')].filter(b => foldCase(b.dataset.name).includes(q)).map(b => {
      const r = document.createRange();
      r.selectNode(b);
      return r;
    });
    if(!full){ result.push(...byName); continue; }

    const hay = foldCase(full);
    let k = 0, from = 0;
    for(let i; (i = hay.indexOf(q, from)) !== -1; from = i + q.length){
      const end = i + q.length;
      while(k < nodes.length - 1 && nodes[k + 1].start <= i) k++;        // node that holds the start
      let e = k;
      while(e < nodes.length - 1 && nodes[e + 1].start < end) e++;       // node that holds the end
      const r = document.createRange();
      r.setStart(nodes[k].node, i - nodes[k].start);
      r.setEnd(nodes[e].node, end - nodes[e].start);
      result.push(r);
    }
    result.push(...byName);
  }
  return result;
}

function paintHighlights(){
  if(!hasHighlights) return;
  CSS.highlights.delete('search-all');
  CSS.highlights.delete('search-current');
  if(!sMatches.length) return;
  CSS.highlights.set('search-all', new Highlight(...sMatches));
  if(sIndex >= 0) CSS.highlights.set('search-current', new Highlight(sMatches[sIndex]));
}

function updateSearchCount(){
  const has = searchInput.value !== '';
  searchCount.textContent = !has ? '' : sMatches.length ? `${sIndex + 1}/${sMatches.length}` : '0/0';
  searchInput.classList.toggle('no-match', has && !sMatches.length);
}

function showMatch(i){
  if(!sMatches.length) return;
  sIndex = (i + sMatches.length) % sMatches.length;
  const r = sMatches[sIndex];
  const el = r.startContainer.parentElement;

  const hidden = el.closest('.thought-box.collapsed');   // the match is inside collapsed thoughts: open them
  if(hidden) hidden.classList.remove('collapsed');
  const info = el.closest('.tool-group');
  if(info) showInfo(info, true);

  el.scrollIntoView({ block: 'nearest', inline: 'nearest' });   // nested scrollers (wide code, tables)
  const rect = r.getBoundingClientRect(), box = chat.getBoundingClientRect();
  chat.scrollTop += rect.top - box.top - (chat.clientHeight - rect.height) / 2;   // put it in the middle

  paintHighlights();
  chat.querySelectorAll('.attach-icon.found').forEach(b => b.classList.remove('found'));
  const icon = r.startContainer.childNodes[r.startOffset];
  if(icon?.classList?.contains('attach-icon')) icon.classList.add('found');
  updateSearchCount();
}

// first match that is on screen or below it (the last one if there is none)
function firstMatchFromView(){
  const top = chat.getBoundingClientRect().top;
  const i = sMatches.findIndex(r => { const b = r.getBoundingClientRect(); return b.height && b.bottom > top; });
  return i === -1 ? sMatches.length - 1 : i;
}

function runSearch(){
  sMatches = findMatches(searchInput.value);
  sIndex = -1;
  if(sMatches.length) showMatch(firstMatchFromView());
  else { paintHighlights(); updateSearchCount(); }
}

function stepSearch(dir){
  if(!searchInput.value) return;
  // the chat has changed since the last search (new reply, messages removed): search again
  if(sMatches.some(r => !r.startContainer.isConnected)){
    const was = sIndex;
    sMatches = findMatches(searchInput.value);
    sIndex = Math.min(was, sMatches.length - 1);
  }
  if(!sMatches.length){ updateSearchCount(); return; }
  showMatch(sIndex + dir);
}

function openSearch(){
  const sel = String(window.getSelection()).trim();
  if(sel && !sel.includes('\n')) searchInput.value = sel;
  searchBar.hidden = false;
  searchInput.focus();
  searchInput.select();
  if(searchInput.value) runSearch();
}

function closeSearch(){
  searchBar.hidden = true;
  sMatches = []; sIndex = -1;
  paintHighlights();
  input.focus();
}

searchInput.addEventListener('input', runSearch);
searchInput.addEventListener('keydown', e => {
  if(e.key === 'Enter'){ e.preventDefault(); stepSearch(e.shiftKey ? -1 : 1); }
});
document.getElementById('searchNext').onclick  = () => stepSearch(1);
document.getElementById('searchPrev').onclick  = () => stepSearch(-1);
document.getElementById('searchClose').onclick = closeSearch;

document.addEventListener('keydown', e => {
  if((e.ctrlKey || e.metaKey) && !e.altKey && e.key.toLowerCase() === 'f'){ e.preventDefault(); openSearch(); }
  else if(e.key === 'F3' && !searchBar.hidden){ e.preventDefault(); stepSearch(e.shiftKey ? -1 : 1); }
  else if(e.key === 'Escape' && !searchBar.hidden){ e.preventDefault(); closeSearch(); }
});

/* ---------- button: to the start of the message that is on screen ---------- */
// The message that takes most of the view is meant. If its start is already at the top
// of the view, the button goes to the start of the previous message.
document.getElementById('msgStart').addEventListener('click', () => {
  const msgs = [...chat.querySelectorAll('.msg')];
  if(!msgs.length) return;
  const box = chat.getBoundingClientRect();

  let best = -1, bestVisible = -1;
  msgs.forEach((m, i) => {
    const r = m.getBoundingClientRect();
    const visible = Math.min(r.bottom, box.bottom) - Math.max(r.top, box.top);
    if(visible > bestVisible){ bestVisible = visible; best = i; }
  });

  const atStart = Math.abs(msgs[best].getBoundingClientRect().top - box.top) <= 6;
  const target = (atStart && best > 0) ? msgs[best - 1] : msgs[best];
  target.scrollIntoView({ behavior: 'smooth', block: 'start' });
});

/* ---------- side panel: hidden behind the edge, pinned from the View menu ---------- */
const navPanel = document.getElementById('nav'), navToggle = document.getElementById('navToggle');
function setNavOpen(open){
  navPanel.classList.toggle('open', open);
  navToggle.classList.toggle('open', open);
  navToggle.title = open ? 'Hide panel' : 'Click: start of message. Hold: open panel';
}
function setPinned(v){ document.body.classList.toggle('pinned', v); setNavOpen(v); }

let holdTimer = null;      // runs while a press may still turn out to be a short click
navToggle.addEventListener('pointerdown', e => {
  if(e.button !== 0) return;
  if(navPanel.classList.contains('open')) return setNavOpen(false);
  holdTimer = setTimeout(() => { holdTimer = null; setNavOpen(true); }, 350);
});
navToggle.addEventListener('pointerup', () => {
  if(!holdTimer) return;
  clearTimeout(holdTimer); holdTimer = null;
  document.getElementById('msgStart').click();
});
navToggle.addEventListener('pointerleave', () => { clearTimeout(holdTimer); holdTimer = null; });
navToggle.addEventListener('click', e => { if(e.detail === 0) setNavOpen(!navPanel.classList.contains('open')); });  // keyboard

/* ---------- menu commands, colors, notices ---------- */
function applyTheme(t){
  for(const [k,v] of Object.entries(t.colors)) document.documentElement.style.setProperty('--'+k, v);
  document.documentElement.style.colorScheme = t.dark ? 'dark' : 'light';
}
window.api.uiGet().then(u => { applyTheme(u.theme); setPinned(u.pinPanel); setBlur(u.blurPictures); });
window.api.onTheme(t => {
  flushColors();
  applyTheme(t);
  if(t.theme !== 'custom') colorEditor.hidden = true;     // a preset was chosen in the menu
  else if(!colorEditor.hidden) fillEditor(t);
});

/* ---------- color editor: live preview, saved to theme.json automatically ---------- */
const COLOR_NAMES = {
  bg:'Background', text:'Text', 'user-bg':'My message', 'user-text':'My text', 'user-border':'My border',
  'ai-bg':'Reply', 'ai-text':'Reply text', 'ai-border':'Reply border',
  'thought-bg':'Thoughts', 'thought-head':'Thoughts header',
  'code-bg':'Code', 'code-head':'Code header', 'code-text':'Code text',
  'sys-bg':'Notice', 'sys-text':'Notice text',
  panel:'Buttons', border:'Lines', input:'Input field', accent:'Send button'
};
const colorEditor = document.getElementById('colorEditor');
const colorBase = document.getElementById('colorBase');
let pendingColors = {}, saveTimer = null;

function flushColors(){
  clearTimeout(saveTimer);
  if(Object.keys(pendingColors).length) window.api.saveColors(pendingColors);
  pendingColors = {};
}
// <input type="color"> accepts only #rrggbb; theme.json may contain #fff or "white"
function toHex(value){
  const ctx = document.createElement('canvas').getContext('2d');
  ctx.fillStyle = value;
  return ctx.fillStyle;
}
function fillEditor(t){
  colorBase.value = t.base;
  const list = document.getElementById('colorList');
  list.textContent = t.broken ? 'theme.json has an error: changes will not be saved. ' : '';
  for(const [key, name] of Object.entries(COLOR_NAMES)){
    const label = document.createElement('label');
    const box = document.createElement('input');
    box.type = 'color'; box.value = toHex(t.colors[key]);
    box.oninput = () => {
      document.documentElement.style.setProperty('--'+key, box.value);
      pendingColors[key] = box.value;
      clearTimeout(saveTimer);
      saveTimer = setTimeout(flushColors, 300);
    };
    label.append(name, box);
    list.appendChild(label);
  }
}
window.api.onEditor(t => { applyTheme(t); fillEditor(t); colorEditor.hidden = false; });
document.getElementById('colorClose').onclick = () => { flushColors(); colorEditor.hidden = true; };
document.getElementById('colorReset').onclick = async () => {
  if(!confirm('Replace your custom colors with the selected theme?')) return;
  clearTimeout(saveTimer); pendingColors = {};
  const t = await window.api.resetColors(colorBase.value);
  applyTheme(t); fillEditor(t);
};
window.addEventListener('beforeunload', flushColors);
window.api.onPin(setPinned);
window.api.onSearch(openSearch);

/* ---------- generated pictures: "🖼 address" lines become thumbnails ---------- */
const shownPictures = new Set(), bigPictures = new Set();     // survive the redraws of a streamed reply
function setBlur(on){
  shownPictures.clear();
  chat.querySelectorAll('.gen-img').forEach(i => i.classList.remove('shown'));
  document.body.classList.toggle('blur', !!on);
}
window.api.onBlur(setBlur);

const pictureData = new Map();             // address -> promise of a data: URL
function loadPicture(url){
  if(!pictureData.has(url)){
    const p = window.api.getPicture(url);
    p.catch(() => pictureData.delete(url));  // try again on the next redraw
    pictureData.set(url, p);
  }
  return pictureData.get(url);
}
const pictureName = url => url.startsWith('chat-image:')
  ? decodeURIComponent(url.slice(11)) : new URL(url).searchParams.get('filename') || 'picture.png';
async function attachPicture(url){
  try {
    const data = (await loadPicture(url)).split(',')[1];
    const name = await storedName(pictureName(url), data);
    leaveSent();
    if(!files.some(f => f.data === data)) files.push({ name, data, keep: true });
    refreshBar();
    input.focus();
  } catch(e) { console.warn('[picture]', e.message); }
}

// drawn icons, not emoji: they look the same however and whenever the message is redrawn
const ICON_CLIP = 'M11 4.5 6 9.5a1.5 1.5 0 0 0 2.1 2.1l5.4-5.4a3 3 0 0 0-4.2-4.2L3.7 7.600a4.500 4.500 0 0 0 6.400 6.400L14.500 9.600';
const ICON_SAVE = 'M8 2v8M4.5 7 8 10.5 11.5 7M3 13.500h10';
function pictureButton(cls, title, icon, action){
  const b = document.createElement('button');
  b.className = cls;
  b.title = title;
  b.innerHTML = `<svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" aria-hidden="true"><path d="${icon}"/></svg>`;
  b.onclick = e => { e.stopPropagation(); action(); };
  return b;
}

// a click anywhere else makes pictures small again (and blurred, if blur is on)
document.addEventListener('click', e => {
  const own = e.target.closest?.('.gen-box');
  chat.querySelectorAll('.gen-box').forEach(box => {
    const img = box.querySelector('.gen-img');
    if(box === own || !img) return;
    img.classList.remove('big', 'shown');
    bigPictures.delete(img.dataset.url);
    shownPictures.delete(img.dataset.url);
  });
}, true);

const pictures = new Map();                // address -> element, reused so that a redraw keeps it
function picture(url){
  const old = pictures.get(url);             // a reply being written is redrawn with every chunk
  if(old && !old.isConnected && !cleared.contains(old)) return old;
  const box = document.createElement('span'), img = document.createElement('img');
  pictures.set(url, box);
  box.className = 'gen-box';
  img.className = 'gen-img' + (shownPictures.has(url) ? ' shown' : '') + (bigPictures.has(url) ? ' big' : '');
  loadPicture(url).then(d => { img.src = d; }, () => img.onerror());
  img.alt = 'generated picture';
  img.dataset.url = url;
  img.onclick = () => {
    if(document.body.classList.contains('blur') && !img.classList.contains('shown')){
      img.classList.add('shown'); shownPictures.add(url); return;       // first click only reveals
    }
    if(img.classList.toggle('big')) bigPictures.add(url);
    else { bigPictures.delete(url); img.classList.remove('shown'); shownPictures.delete(url); }
  };
  img.onload = () => { if(generating) follow(); };   // the height changes while a reply is written
  img.onerror = () => {
    pictures.delete(url);                    // try again on the next redraw
    box.replaceChildren('🖼 picture is not available (is ComfyUI running?)', ...box.querySelectorAll('.gen-info'));
  };
  box.append(img,
    pictureButton('gen-btn gen-save', 'Save picture as…', ICON_SAVE,
      () => window.api.savePicture(url).catch(e => console.warn('[picture]', e.message))),
    pictureButton('gen-btn gen-attach', 'Attach to the next message', ICON_CLIP, () => attachPicture(url)));
  return box;
}
/* ---------- audio players ---------- */
const players = new Map();                 // address -> element, reused so that a redraw keeps it
function player(url){
  const old = players.get(url);
  if(old && !old.isConnected && !cleared.contains(old)) return old;
  const box = document.createElement('span'), title = document.createElement('span'), audio = document.createElement('audio');
  box.className = 'gen-audio';
  const name = decodeURIComponent(url.slice('chat-audio:'.length)).split('/').pop();
  title.textContent = name;
  audio.controls = true;
  audio.setAttribute('controlslist', 'nodownload');
  audio.dataset.url = url;
  audio.volume = musicVolume;
  audio.muted = musicMuted;
  window.api.getAudio(url).then(data => {
    const type = { mp3:'audio/mpeg', m4a:'audio/mp4', opus:'audio/ogg' }[name.split('.').pop().toLowerCase()] || 'audio/' + name.split('.').pop().toLowerCase();
    audio.src = URL.createObjectURL(new Blob([data], { type }));
  }).catch(() => {
    title.textContent = name + ' (file not found)';
    box.querySelectorAll('audio, button:not(.gen-info)').forEach(x => x.remove());
  });
  const attach = () => { leaveSent(); if(!files.some(f => f.audio === url)) files.push({ name, audio: url }); refreshBar(); input.focus(); };
  box.append(title, audio,
    pictureButton('gen-btn', 'Save as…', ICON_SAVE, () => window.api.saveAudio(url).catch(e => console.warn('[audio]', e.message))),
    pictureButton('gen-btn', 'Attach to the next message', ICON_CLIP, attach));
  players.set(url, box);
  return box;
}
// starting one player stops all others
document.addEventListener('play', e => {
  document.querySelectorAll('audio').forEach(a => { if(a !== e.target) a.pause(); });
  lastAudio = e.target;
  lastSource = 'music';
  updateMedia();
}, true);
document.addEventListener('pause', () => updateMedia(), true);
// the end of a track: with "loop" on, the next one of the chat starts, after the last the first
document.addEventListener('ended', e => {
  if (loopAll.checked && e.target.closest?.('.gen-audio')) {
    const list = [...new Map([...chat.querySelectorAll('.gen-audio audio')].filter(a => a.src)
      .map(a => [a.dataset.url, a])).values()];
    const next = list[(list.findIndex(a => a.dataset.url === e.target.dataset.url) + 1) % list.length];
    if (next) { next.currentTime = 0; next.play().catch(err => console.warn('[audio]', err.message)); }
  }
  updateMedia();
}, true);
// one volume for all players
document.addEventListener('volumechange', e => {
  if (!e.target.closest?.('.gen-audio')) return;
  musicVolume = e.target.volume;
  musicMuted = e.target.muted;
  for (const box of players.values()) {
    const a = box.querySelector('audio');
    if (a) { a.volume = musicVolume; a.muted = musicMuted; }
  }
  chat.querySelectorAll('.gen-audio audio').forEach(a => { a.volume = musicVolume; a.muted = musicMuted; });
  try { localStorage.setItem('musicVolume', String(musicVolume)); } catch {}
}, true);
function showAudio(){
  const walker = document.createTreeWalker(chat, NodeFilter.SHOW_TEXT), found = [];
  while(walker.nextNode()){
    const node = walker.currentNode;
    // not in thoughts: an address the model only mentions there is not a track
    if(/chat-audio:/.test(node.nodeValue) && !node.parentElement.closest('.gen-audio, .code-box, .thought-box')) found.push(node);
  }
  // only the app's own "🎵 address" marks, and only complete ones (not half a streamed name)
  const file = 'chat-audio:(?:reference|output)%2F[\\w.%\\-\\p{L}]+?\\.(?:mp3|flac|wav|ogg|m4a|opus)';
  const marked = new RegExp('`🎵 (' + file + ')`', 'u'), alone = new RegExp('^\\s*🎵 ?(' + file + ')`?(?![\\w%])', 'u');
  for(const node of found){
    // twemoji may have turned the note sign into a picture in front of the text
    const sign = node.previousSibling?.alt === '🎵' ? node.previousSibling : null;
    const text = (sign ? '🎵' : '') + node.nodeValue;
    const m = marked.exec(text) || alone.exec(text);
    if(!m) continue;
    let rest = node;
    if(sign){
      const before = sign.previousSibling;
      if(before?.nodeType === Node.TEXT_NODE && before.nodeValue.endsWith('`')) before.nodeValue = before.nodeValue.slice(0, -1);
      sign.remove();
      node.nodeValue = node.nodeValue.slice(m.index + m[0].length - 2);        // 2 = length of the sign
    } else {
      rest = node.splitText(m.index);
      rest.nodeValue = rest.nodeValue.slice(m[0].length);
    }
    rest.before(player(m[1]));
  }
}

/* ---------- pause and loop buttons next to the panel arrow ---------- */
const mediaBar = document.getElementById('mediaBar'), mediaToggle = document.getElementById('mediaToggle');
const loopBox = document.getElementById('loopBox'), loopAll = document.getElementById('loopAll');
document.getElementById('loopIcon').innerHTML = ICONS.loop;
const mediaFind = document.getElementById('mediaFind');
mediaFind.innerHTML = ICONS.find;
mediaFind.addEventListener('click', () => {
  const box = lastAudio?.isConnected && lastAudio.closest('.gen-audio');
  if (!box) return;
  stick = false;                               // a reply being written must not pull the view back down
  followUntil = 0;
  box.scrollIntoView({ behavior: 'smooth', block: 'center' });
  box.classList.remove('nav-flash'); void box.offsetWidth;
  box.classList.add('nav-flash');
});
let lastAudio = null, musicVolume = 1, musicMuted = false, traySent = 'stopped';
try { const v = parseFloat(localStorage.getItem('musicVolume')); if (v >= 0 && v <= 1) musicVolume = v; } catch {}

// the track the tray works with: the one played last, else the newest of the chat
const musicTrack = () => lastAudio?.isConnected ? lastAudio
  : [...chat.querySelectorAll('.gen-audio audio')].filter(a => a.src).pop();

function updateMedia(){
  const a = lastAudio;
  const music = !!a && a.isConnected && !a.ended && (!a.paused || a.currentTime > 0);
  const speech = ttsState !== 'stopped';
  mediaBar.hidden = !music && !speech;
  loopBox.hidden = mediaFind.hidden = !music;
  const useSpeech = speech && (!music || lastSource === 'tts');
  const playing = useSpeech ? ttsState === 'playing' : music && !a.paused;
  mediaToggle.innerHTML = playing ? ICONS.pause : ICONS.play;
  mediaToggle.title = (playing ? 'Pause ' : 'Continue ') + (useSpeech ? 'reading aloud' : 'music');
  mediaToggle.dataset.target = useSpeech ? 'speech' : 'music';
  const state = ttsState === 'playing' || (a?.isConnected && !a.paused) ? 'playing' : 'stopped';
  if (state !== traySent) { traySent = state; window.trayControl?.notify(state); }    // tray icon
}
mediaToggle.addEventListener('click', () => {
  if (mediaToggle.dataset.target === 'speech') return playback.click();
  if (lastAudio.paused) lastAudio.play().catch(e => console.warn('[audio]', e.message));
  else lastAudio.pause();
});
new MutationObserver(() => { if (lastAudio) updateMedia(); }).observe(chat, { childList:true, subtree:true });
function showPictures(){
  showAudio();
  const walker = document.createTreeWalker(chat, NodeFilter.SHOW_TEXT);
  const found = [];
  while(walker.nextNode()){
    const node = walker.currentNode;
    if(node.nodeValue.includes('🖼 ') && !node.parentElement.closest('.user, .code-box, .thought-box, .gen-box')) found.push(node);
  }
  // the app's own "🖼 address" lines: a node of their own in a finished message, a line of the raw
  // text while the reply is written. Only pictures of a ComfyUI on this computer: any other
  // address could leak data
  const mark = /(^|\n)[ \t]*`?🖼 (http:\/\/(?:127\.0\.0\.1|localhost):\d+\/view\?[^\s`]+|chat-image:[\w.%-]+)`?[ \t]*(?=\n|$)/;
  for(let node of found){
    for(let m; (m = mark.exec(node.nodeValue));){
      const line = node.splitText(m.index + m[1].length);
      node = line.splitText(m[0].length - m[1].length);     // what follows the line
      line.replaceWith(picture(m[2]));
    }
  }
  linkToolInfo();
}

/* ---------- prompts and settings: hidden under their picture or track, opened by its ⓘ button ---------- */
// The frames of one result start with "settings", which names the file ("file: …").
const ICON_INFO = 'M8 2a6 6 0 1 0 0 12A6 6 0 1 0 8 2M8 7.500V11M8 5v.100';
const openInfo = new Set();                 // addresses whose frames are open, kept through redraws

function showInfo(group, on){
  group.hidden = !on;
  if(on) openInfo.add(group.dataset.url); else openInfo.delete(group.dataset.url);
}
function linkToolInfo(){
  for(const msg of chat.querySelectorAll('.msg.assistant')){
    const frames = [...msg.querySelectorAll(':scope > .tool-info')];
    if(!frames.length) continue;
    const media = [...msg.querySelectorAll('.gen-img, .gen-audio audio')];
    let group = null, calls = [];             // "🔧 …__generate_…" lines waiting for their result
    for(const frame of [...msg.children]){
      if(!frame.classList.contains('tool-info')){
        const line = frame.matches('span.inline-code') ? frame.textContent : '';
        if(/^\s*(?:🔧)?\s*[\w-]+__(?:generate_(?:image|audio)|edit_image)\b/.test(line)) calls.push(frame);
        if(line.includes('⚠️') || frame.querySelector?.('img.emoji[alt="⚠️"]')) calls = [];       // that call failed
        continue;
      }
      if(frame.querySelector('code').classList.contains('language-tool-settings')){
        group = null;
        const file = /^file: (.+)$/m.exec(frame.querySelector('code').textContent)?.[1].trim();
        const item = file && media.find(m => mediaName(m.dataset.url) === file);
        if(item){
          const box = item.closest('.gen-box, .gen-audio');
          let holder = box;
          while(holder.parentElement !== msg) holder = holder.parentElement;
          group = document.createElement('div');
          group.className = 'tool-group';
          group.dataset.url = item.dataset.url;
          group.hidden = !openInfo.has(item.dataset.url);
          holder.after(group);
          group.append(...calls);
          calls = [];
          addInfoButton(box, group);
        }
      }
      if(group) group.appendChild(frame);       // a frame without its file stays in sight
    }
  }
}
const mediaName = url => url.startsWith('chat-audio:')
  ? decodeURIComponent(url.slice(11)).split('/').pop() : pictureName(url);

function addInfoButton(box, group){
  box.querySelector('.gen-info')?.remove();
  box.appendChild(pictureButton('gen-btn gen-info', 'Show or hide prompts and settings', ICON_INFO,
    () => showInfo(group, group.hidden)));
}
new MutationObserver(showPictures).observe(chat, { childList:true, subtree:true, characterData:true });
window.api.onNotice(async text => {
  await parserRulesReady;                 // the history is drawn first
  const d = add('', 'system');
  d.textContent = text;
  chat.scrollTop = chat.scrollHeight;
});
