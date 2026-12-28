// Small MCP server (stdio): one tool that draws a picture with a running ComfyUI.
const env = process.env;
const CKPT = env.COMFY_CHECKPOINT || 'novaAnimeXL_ilV190.safetensors';
const URLS = env.COMFY_URL ? [env.COMFY_URL] : ['http://127.0.0.1:8188', 'http://127.0.0.1:8000'];
const sleep = ms => new Promise(r => setTimeout(r, ms));

const VRAM = { 'soulchat/vram': true };       // the chat unloads its model before these tools
const ITEMS = what => ({ type: 'array', items: { type: 'object' },
  description: `several ${what} at once (at most 20): a list of objects with the same parameters; common ones may stay outside` });
const TOOL = {
  _meta: VRAM,
  name: 'generate_image',
  description: 'Draw a picture with ComfyUI (default: anime SDXL model). Write the prompt in English as comma separated tags.',
  inputSchema: { type: 'object', properties: {
    items: ITEMS('pictures'),
    prompt: { type: 'string', description: 'what to draw, English tags' },
    negative: { type: 'string', description: 'what to avoid' },
    width: { type: 'integer', description: 'default 1024, at most 2048' },
    height: { type: 'integer', description: 'default 1024' },
    base_size: { type: 'integer', description: 'native size of the model: default 1024, use 640 for SD 1.5 models' },
    checkpoint: { type: 'string', description: 'model file from list_models; leave out for the default' },
    steps: { type: 'integer', description: 'default 28' },
    cfg: { type: 'number', description: 'default 5' },
    format: { type: 'string', enum: ['jpg', 'png', 'webp'], description: 'default jpg; give another only if the user asks' } } }
};
/* ---------- music with YuE2 ---------- */
const AUDIO = env.SOULCHAT_AUDIO || require('path').resolve('chat_history', 'audio');
const AUDIO_TOOL = {
  _meta: VRAM,
  name: 'generate_audio',
  description: 'Make a song or music with ComfyUI (YuE2), or a cover of a reference track. Read the skill comfyui_audio.md first.',
  inputSchema: { type: 'object', properties: {
    items: ITEMS('tracks'),
    style: { type: 'string', description: 'detailed style in English: genre, tempo, instruments, voice, mood' },
    lyrics: { type: 'string', description: 'with [Verse], [Chorus], [Instrumental] sections; only [Instrumental] for music without voice' },
    reference: { type: 'string', description: 'name of an attached or earlier made audio file, for a cover' },
    duration: { type: 'integer', description: 'longest length in seconds, default 120, at most 300' },
    seed: { type: 'integer' },
    mode: { type: 'string', enum: ['full', 'melody'], description: 'full (default) keeps melody and chords; melody keeps only the melody, freer covers' },
    format: { type: 'string', enum: ['mp3', 'flac'], description: 'default mp3' } } }
};

async function audio({ style, lyrics, reference, duration, seed, format, mode }, signal) {
  const fs = require('fs'), path = require('path');
  let base;
  for (const url of URLS) {
    try { if ((await fetch(url + '/system_stats', { signal: AbortSignal.timeout(3000) })).ok) { base = url; break; } } catch {}
  }
  if (!base) throw new Error('ComfyUI is not running at ' + URLS.join(' or '));
  const info = await (await fetch(base + '/object_info/SoulChatSendAudio')).json();
  if (!info.SoulChatSendAudio) throw new Error('the SoulChat audio nodes are missing: copy comfy_nodes/soulchat_audio.py into ComfyUI/custom_nodes and restart ComfyUI');

  const kind = format === 'flac' ? 'flac' : 'mp3';
  const n = (class_type, inputs) => ({ class_type, inputs });
  const rnd = () => Math.floor(Math.random() * 1e14);
  const s = Number.isFinite(Number(seed)) && seed !== undefined ? Number(seed) : rnd();
  const score = mode === 'melody' ? 'melody' : 'full';
  const text = { clip: ['1', 1], style: String(style || ''), lyrics: String(lyrics || (reference ? '' : '[Instrumental]')) };
  const workflow = {
    1: n('CheckpointLoaderSimple', { ckpt_name: env.COMFY_AUDIO_CHECKPOINT || 'yue2_3b_bf16.safetensors' }),
    3: n('YuE2GenerateMusic', { ...text, abc: ['2', 0], seed: s, mode: score,
      max_duration: Math.min(300, Math.max(10, Number(duration) || 120)), temperature: 1, top_p: 0.95, top_k: 100, repetition_penalty: 1.2 }),
    4: n('EmptyYuE2LatentAudio', { seconds: ['3', 1], batch_size: 1 }),
    5: n('KSampler', { model: ['1', 0], positive: ['3', 0], negative: ['3', 0], latent_image: ['4', 0], seed: s,
      steps: 32, cfg: 1, sampler_name: 'dpm_2', scheduler: 'sgm_uniform', denoise: 1 }),
    6: n('VAEDecodeAudio', { samples: ['5', 0], vae: ['1', 2] }),
    7: n('SoulChatSendAudio', { audio: ['6', 0], format: kind })
  };
  if (reference) {                                        // cover: the score comes from the reference track
    const name = path.basename(decodeURIComponent(String(reference).replace(/^chat-audio:/, '')));
    const file = ['reference', 'output'].map(d => path.join(AUDIO, d, name)).find(f => fs.existsSync(f));
    if (!file) throw new Error('no such audio file: ' + name + '. The user has to attach it to a message.');
    workflow[2] = n('SheetSage2AudioToABC', { audio_encoder: ['8', 0], audio: ['9', 0], mode: score });
    workflow[8] = n('AudioEncoderLoader', { audio_encoder_name: env.COMFY_AUDIO_ENCODER || 'sheetsage2_bf16.safetensors' });
    workflow[9] = n('SoulChatLoadAudio', { data: fs.readFileSync(file).toString('base64') });
  } else {
    workflow[2] = n('YuE2GenerateABC', { ...text, seed: s, mode: score, max_abc_tokens: 8192, temperature: 0.7,
      top_p: 0.9, top_k: 30, repetition_penalty: 1.005, penalty_window: 100 });
  }
  const [data] = await runTask(base, workflow, signal, 1750000,
    b => b.readUInt32BE(0) === 7001 ? b.subarray(4) : null);
  const name = `SoulChat_${Date.now()}.${kind}`;
  fs.mkdirSync(path.join(AUDIO, 'output'), { recursive: true });
  fs.writeFileSync(path.join(AUDIO, 'output', name), data);
  return `Track saved: ${path.join(AUDIO, 'output', name)} (seed ${s}) chat-audio:${encodeURIComponent('output/' + name)}`;
}

const LIST = { name: 'list_models', description: 'List the image models (checkpoints) ComfyUI has right now.',
  inputSchema: { type: 'object', properties: {} } };

async function checkpoints(url) {
  const res = await fetch(url + '/object_info/CheckpointLoaderSimple', { signal: AbortSignal.timeout(10000) });
  const list = (await res.json()).CheckpointLoaderSimple.input.required.ckpt_name;
  return Array.isArray(list[0]) ? list[0] : list[1]?.options || [];
}
async function listModels() {
  for (const url of URLS) {
    try { return (await checkpoints(url)).join('\n') || 'no checkpoints'; } catch {}
  }
  throw new Error('ComfyUI is not running at ' + URLS.join(' or '));
}

// looks for a running ComfyUI that really has the model (there may be two of them)
async function findComfy(wanted) {
  const seen = [];
  for (const url of URLS) {
    try {
      const names = await checkpoints(url);
      const short = n => n.split(/[\\/]/).pop().replace(/\.(safetensors|ckpt)$/i, '');     // also in a subfolder
      const name = names.find(n => n === wanted || short(n) === short(wanted));
      if (name) return { base: url, ckpt: name };
      seen.push(`${url} has no ${wanted}; it has: ${names.join(', ') || 'no checkpoints'}`);
    } catch (e) { seen.push(`${url}: ${e.cause?.code || e.message}`); }
  }
  throw new Error('No ComfyUI with the model. ' + seen.join('; '));
}

/* ---------- private mode (default): nothing is left in ComfyUI ----------
 * SaveImageWebsocket sends the picture over the network without writing a file.
 * The picture is kept in the chat's own folder, the task is removed from ComfyUI's history. */
const PRIVATE = env.COMFY_PRIVATE !== '0';
const IMAGES = env.SOULCHAT_IMAGES || require('path').resolve('chat_history', 'images');
const post = (url, body) => fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

// stops our task in ComfyUI, whether it is waiting in the queue or being drawn
async function stopTask(base, id) {
  await post(base + '/queue', { delete: [id] }).catch(() => {});
  await post(base + '/interrupt', { prompt_id: id }).catch(() => {});     // with the id: other tasks go on
}

async function drawPrivate(base, workflow, kind, signal) {
  if (typeof WebSocket === 'undefined') throw new Error('private mode needs Node.js 22 or newer (or add "--experimental-websocket" before the script in "args")');
  const info = await (await fetch(base + '/object_info/SaveImageWebsocket')).json();
  if (!info.SaveImageWebsocket) throw new Error('this ComfyUI has no SaveImageWebsocket node; nothing was drawn. COMFY_PRIVATE=0 draws with ordinary files');
  workflow[7] = { class_type: 'SaveImageWebsocket', inputs: { images: ['6', 0] } };
  const pictures = await runTask(base, workflow, signal, 280000, (b, node) => {
    // 4 bytes event, 4 bytes picture format, the PNG
    return node === '7' && b.readUInt32BE(0) === 1 && b.readUInt32BE(4) === 2 ? b.subarray(8) : null;
  });
  return savePictures(pictures, kind);
}

let batching = 0;                       // inside a batch the ComfyUI models stay loaded
const freeComfy = url => post(url + '/free', { unload_models: true, free_memory: true }).catch(() => {});
// many pictures or tracks in one call, without the chat model in between
async function batch(make, input, signal) {
  if (!Array.isArray(input.items) || !input.items.length) return make(input, signal);
  if (input.items.length > 20) throw new Error('at most 20 items in one call');
  const { items, ...common } = input, done = [];
  batching++;
  try {
    for (const [i, item] of items.entries()) {
      if (signal.aborted) break;
      try { done.push(`${i + 1}. ${await make({ ...common, ...item }, signal)}`); }
      catch (e) { done.push(`${i + 1}. FAILED: ${e.message}`); }
    }
  } finally {
    batching--;
    await Promise.all(URLS.map(freeComfy));
  }
  return done.join('\n');
}

// runs a workflow and collects what it sends over the websocket; nothing stays in ComfyUI's history
async function runTask(base, workflow, signal, ms, take) {
  const clientId = require('crypto').randomUUID();
  const ws = new WebSocket(`${base.replace(/^http/, 'ws')}/ws?clientId=${clientId}`);
  ws.binaryType = 'arraybuffer';
  let id, timer, stopped;                              // stopped: ComfyUI has let go of the task
  const released = new Promise(ok => { stopped = ok; });
  const received = [];
  try {
    await new Promise((ok, no) => { ws.onopen = ok; ws.onerror = () => no(new Error('no websocket connection to ComfyUI')); });
    const finished = new Promise((ok, no) => {
      let node = null;
      signal.addEventListener('abort', () => no(new Error('cancelled')));
      timer = setTimeout(() => no(new Error('it took too long and was stopped')), ms);
      ws.onclose = () => no(new Error('ComfyUI closed the connection'));
      ws.onmessage = e => {
        if (typeof e.data !== 'string') {
          const part = take(Buffer.from(e.data), node);
          if (part) received.push(part);
          return;
        }
        const { type, data } = JSON.parse(e.data);
        if (['execution_success', 'execution_error', 'execution_interrupted'].includes(type) || (type === 'executing' && data.node === null)) stopped();
        if (type === 'executing') { node = data.node; if (node === null) ok(); }
        if (type === 'execution_success') ok();
        if (type === 'execution_error') no(new Error('generation failed: ' + data.exception_message));
        if (type === 'execution_interrupted') no(new Error('generation was interrupted'));
      };
    });
    finished.catch(() => {});
    signal.throwIfAborted();
    const res = await post(base + '/prompt', { prompt: workflow, client_id: clientId });
    if (!res.ok) throw new Error('ComfyUI refused the task: ' + (await res.text()).slice(0, 600));
    id = (await res.json()).prompt_id;
    try { signal.throwIfAborted(); await finished; }
    catch (e) {
      await stopTask(base, id);
      await Promise.race([released, sleep(20000)]);        // a step must end before the history entry exists
      await sleep(500);
      throw e;
    }
    if (!received.length) throw new Error('ComfyUI sent no result');
    return received;
  } finally {
    clearTimeout(timer);
    ws.close();
    if (id) await post(base + '/history', { delete: [id] }).catch(() => {});
    if (!batching) await freeComfy(base);
  }
}

function savePictures(pictures, kind) {
  const fs = require('fs'), path = require('path');
  fs.mkdirSync(IMAGES, { recursive: true });
  return pictures.map((png, i) => {
    let data = png;
    if (kind === 'jpg') {
      const { PNG } = lib('pngjs'), jpeg = lib('jpeg-js');
      const img = PNG.sync.read(png);
      data = jpeg.encode({ data: img.data, width: img.width, height: img.height }, Number(env.COMFY_JPG_QUALITY) || 92).data;
    }
    const name = `SoulChat_${Date.now()}_${i + 1}.${kind}`;
    fs.writeFileSync(path.join(IMAGES, name), data);
    return `Picture saved: ${path.join(IMAGES, name)} chat-image:${name}`;
  }).join('\n');
}

// SaveImage of ComfyUI writes only PNG: convert here and put the JPG into its output folder
async function toJpg(base, file) {
  const { PNG } = lib('pngjs'), jpeg = lib('jpeg-js');
  const png = PNG.sync.read(Buffer.from(await (await fetch(`${base}/view?${new URLSearchParams(file)}`)).arrayBuffer()));
  const jpg = jpeg.encode({ data: png.data, width: png.width, height: png.height }, Number(env.COMFY_JPG_QUALITY) || 92).data;
  const form = new FormData();
  form.append('type', 'output');
  form.append('image', new Blob([jpg], { type: 'image/jpeg' }), `SoulChat_${Date.now()}.jpg`);
  const res = await fetch(base + '/upload/image', { method: 'POST', body: form });
  if (!res.ok) throw new Error('ComfyUI did not take the JPG: HTTP ' + res.status);
  const saved = await res.json();
  return { filename: saved.name, subfolder: saved.subfolder || '', type: saved.type || 'output' };
}
// a package next to the script, or else the one inside the app
function lib(name) {
  try { return require(name); }
  catch (e) {
    if (!env.SOULCHAT_MODULES) throw e;
    return require(require('path').join(env.SOULCHAT_MODULES, name));
  }
}
const canJpg = () => { try { lib('pngjs'); lib('jpeg-js'); return true; } catch { return false; } };

// Models draw sanely only near the size they were trained on. Larger pictures are made in two
// passes (hires fix): compose at the native size, then enlarge and redraw the details.
function addSecondPass(workflow, width, height, baseSize) {
  const native = Math.min(1536, Math.max(512, Number(baseSize) || 1024));
  const ratio = native / Math.sqrt(width * height);
  if (ratio > 0.87) return;                               // close enough for one pass
  const side = v => Math.round(v * ratio / 64) * 64;
  workflow[4].inputs.width = side(width);
  workflow[4].inputs.height = side(height);
  workflow[8] = { class_type: 'VAEDecode', inputs: { samples: ['5', 0], vae: ['1', 2] } };
  workflow[9] = { class_type: 'ImageScale', inputs: { image: ['8', 0], upscale_method: 'lanczos', width, height, crop: 'disabled' } };
  workflow[10] = { class_type: 'VAEEncode', inputs: { pixels: ['9', 0], vae: ['1', 2] } };
  workflow[11] = { class_type: 'KSampler', inputs: { ...workflow[5].inputs, latent_image: ['10', 0],
    denoise: Number(env.COMFY_HIRES_DENOISE) || 0.4 } };
  workflow[6].inputs.samples = ['11', 0];
}

async function draw({ prompt, negative, width, height, checkpoint, steps, cfg, format, base_size }, signal) {
  let kind = String(format || env.COMFY_FORMAT || 'jpg').toLowerCase().replace('jpeg', 'jpg');
  if (!['jpg', 'png', 'webp'].includes(kind)) kind = 'jpg';
  let note = '';
  if (kind === 'jpg' && !canJpg()) { kind = 'png'; note = ' Saved as PNG: run "npm install" to get JPG.'; }
  const { base, ckpt } = await findComfy(String(checkpoint || CKPT));
  const size = v => Math.min(2048, Math.max(512, Math.round((Number(v) || 1024) / 8) * 8));
  const text = t => ({ class_type: 'CLIPTextEncode', inputs: { text: t, clip: ['1', 1] } });
  const workflow = {
    1: { class_type: 'CheckpointLoaderSimple', inputs: { ckpt_name: ckpt } },
    2: text('masterpiece, best quality, ' + String(prompt || '')),
    3: text(String(negative || 'worst quality, low quality, bad anatomy, watermark, text')),
    4: { class_type: 'EmptyLatentImage', inputs: { width: size(width), height: size(height), batch_size: 1 } },
    5: { class_type: 'KSampler', inputs: { model: ['1', 0], positive: ['2', 0], negative: ['3', 0], latent_image: ['4', 0],
      seed: Math.floor(Math.random() * 1e15), steps: Math.min(80, Number(steps) || Number(env.COMFY_STEPS) || 28), cfg: Number(cfg) || Number(env.COMFY_CFG) || 5,
      sampler_name: 'euler_ancestral', scheduler: 'normal', denoise: 1 } },
    6: { class_type: 'VAEDecode', inputs: { samples: ['5', 0], vae: ['1', 2] } },
    7: kind === 'webp'
      ? { class_type: 'SaveAnimatedWEBP', inputs: { images: ['6', 0], filename_prefix: 'SoulChat', fps: 1, lossless: false, quality: 92, method: 'default' } }
      // for JPG the PNG is only temporary
      : { class_type: kind === 'png' ? 'SaveImage' : 'PreviewImage', inputs: { images: ['6', 0], ...(kind === 'png' && { filename_prefix: 'SoulChat' }) } }
  };
  addSecondPass(workflow, size(width), size(height), base_size);
  if (PRIVATE) {
    if (kind === 'webp') { kind = 'jpg'; note = ' WEBP is not possible without files in ComfyUI, made a JPG.'; }
    if (kind === 'jpg' && !canJpg()) { kind = 'png'; note = ' Saved as PNG: run "npm install" to get JPG.'; }
    return await drawPrivate(base, workflow, kind, signal) + note;
  }
  const res = await fetch(base + '/prompt', { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ prompt: workflow }) });
  if (!res.ok) throw new Error('ComfyUI refused the task: ' + (await res.text()).slice(0, 600));
  const { prompt_id } = await res.json();

  for (let i = 0; i < 280; i++) {                        // the chat waits 300 s for a tool
    await sleep(1000);
    if (signal.aborted) { await stopTask(base, prompt_id); throw new Error('cancelled'); }
    const job = (await (await fetch(`${base}/history/${prompt_id}`)).json())[prompt_id];
    if (!job) continue;
    let files = Object.values(job.outputs || {}).flatMap(o => o.images || []);
    if (!files.length) throw new Error('generation failed: ' + JSON.stringify(job.status?.messages?.at(-1)).slice(0, 600));
    if (kind === 'jpg') files = await Promise.all(files.map(f => toJpg(base, f)));
    // give the video memory back to the chat model
    await fetch(base + '/free', { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ unload_models: true, free_memory: true }) }).catch(() => {});
    return 'Picture saved in the ComfyUI output folder: ' +
      files.map(f => `${f.filename} (${base}/view?${new URLSearchParams(f)})`).join(', ') + note;
  }
  await stopTask(base, prompt_id);
  return 'Stopped: it took too long. Nothing to show.  The picture will appear in the ComfyUI output folder.';
}

const reply = (id, body) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, ...body }) + '\n');
const running = new Map();                  // request id -> AbortController
let closing = false;
const input = require('readline').createInterface({ input: process.stdin });
// the chat was closed or restarts the server: stop the drawing before leaving
input.on('close', () => {
  closing = true;
  running.forEach(c => c.abort());
  if (!running.size) process.exit();
});
process.stdout.on('error', () => {});
input.on('line', async line => {
  let m; try { m = JSON.parse(line); } catch { return; }
  if (m.method === 'notifications/cancelled') return running.get(m.params?.requestId)?.abort();
  if (m.id === undefined) return;
  if (m.method === 'initialize') return reply(m.id, { result: { protocolVersion: m.params.protocolVersion,
    capabilities: { tools: {} }, serverInfo: { name: 'comfy-image', version: '1.0' } } });
  if (m.method === 'ping') return reply(m.id, { result: {} });
  if (m.method === 'tools/list') return reply(m.id, { result: { tools: [TOOL, LIST, AUDIO_TOOL] } });
  if (m.method !== 'tools/call') return reply(m.id, { error: { code: -32601, message: 'not supported' } });
  const control = new AbortController();
  running.set(m.id, control);
  try {
    const input = m.params.arguments || {};
    const text = m.params.name === 'list_models' ? await listModels()
      : await batch(m.params.name === 'generate_audio' ? audio : draw, input, control.signal);
    if (!control.signal.aborted) reply(m.id, { result: { content: [{ type: 'text', text }] } });
  } catch (e) {
    if (!control.signal.aborted) reply(m.id, { result: { isError: true, content: [{ type: 'text', text: e.message }] } });
  }
  running.delete(m.id);
  if (closing && !running.size) process.exit();
});
