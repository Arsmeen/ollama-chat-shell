// Small MCP server (stdio): pictures (draw, edit, upscale, refine) and music with a running ComfyUI.
const env = process.env;
const CKPT = env.COMFY_CHECKPOINT || 'novaAnimeXL_ilV190.safetensors';
const URLS = env.COMFY_URL ? [env.COMFY_URL] : ['http://127.0.0.1:8188', 'http://127.0.0.1:8000'];
const sleep = ms => new Promise(r => setTimeout(r, ms));

// the chat unloads its model before these tools; first it asks for a dry run: every check, no task in ComfyUI
const VRAM = { 'soulchat/vram': true, 'soulchat/dry': true };
const DRY = new Error('dry run');
// what ComfyUI would refuse at once: a missing node or a value that is not in its list
async function check(base, workflow) {
  const info = await (await fetch(base + '/object_info', { signal: AbortSignal.timeout(30000) })).json();
  for (const { class_type, inputs } of Object.values(workflow)) {
    if (!info[class_type]) throw new Error(`ComfyUI has no node ${class_type}`);
    const known = { ...info[class_type].input?.required, ...info[class_type].input?.optional };
    for (const [name, value] of Object.entries(inputs)) {
      const spec = known[name];
      const list = Array.isArray(spec?.[0]) ? spec[0] : spec?.[0] === 'COMBO' ? spec[1]?.options : null;
      if (list && typeof value === 'string' && !list.includes(value))
        throw new Error(`${class_type}: no such ${name} "${value}". There are: ${list.slice(0, 40).join(', ') || 'none'}`);
    }
  }
}
const dryEnd = async (base, workflow) => { await check(base, workflow); throw DRY; };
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
    loras: { type: 'array', items: { type: 'object', properties: { name: { type: 'string', description: 'file from list_models' },
      strength: { type: 'number', description: 'default 1' } }, required: ['name'] }, description: 'LoRA add-ons, at most 5; see the loras skill' },
    seed: { type: 'integer', description: 'leave out for a random one; give it to repeat a picture' },
    filename: { type: 'string', description: 'name of the file without extension; default SoulChat_<time>' },
    format: { type: 'string', enum: ['jpg', 'png', 'webp'], description: 'default jpg; give another only if the user asks' } } }
};
/* ---------- music with YuE2 ---------- */
const EDIT_TOOL = {
  _meta: VRAM,
  name: 'edit_image',
  description: 'Change an existing picture: extend it (outpaint) or redraw rectangles of it (inpaint). The rest of the picture stays as it was.',
  inputSchema: { type: 'object', properties: {
    image: { type: 'string', description: 'file name of an attached ("[image file: name]") or earlier made picture' },
    prompt: { type: 'string', description: 'for extending: the whole picture; for areas: what is to be in the area, plus the style' },
    negative: { type: 'string' },
    left: { type: 'integer', description: 'pixels to add on the left (0-2048)' }, right: { type: 'integer' },
    top: { type: 'integer' }, bottom: { type: 'integer' },
    widen: { type: 'integer', description: 'pixels to add in total to the width, half on each side' },
    areas: { type: 'array', description: 'rectangles to redraw, at most 8; x,y = upper left corner', items: { type: 'object',
      properties: { x: { type: 'number' }, y: { type: 'number' }, width: { type: 'number' }, height: { type: 'number' } }, required: ['x', 'y', 'width', 'height'] } },
    units: { type: 'string', enum: ['px', 'percent'], description: 'of areas, default px' },
    denoise: { type: 'number', description: '0.2-1: how freely it is redrawn; default 0.9 extending, 0.85 areas' },
    feather: { type: 'integer', description: 'soft edge in pixels, default 24' },
    grow: { type: 'integer', description: 'make the areas larger by this many pixels, default 0' },
    context: { type: 'string', enum: ['auto', 'selection', 'entire', 'custom'], description: 'what the model sees: auto = areas with some surroundings (default), selection = only the areas, entire = whole picture (default when extending), custom = context_area' },
    context_area: { type: 'object', description: 'for context custom: {x,y,width,height} in the same units as areas' },
    fill: { type: 'string', enum: ['auto', 'none', 'neutral', 'blur', 'border', 'inpaint'], description: 'what is put into the area before drawing: none = keep it, neutral = grey, blur, border = colours of the surroundings, inpaint = erased by an inpaint model' },
    seamless: { type: 'boolean', description: 'use the Fooocus inpaint model (SDXL only) so the result blends in better' },
    focus: { type: 'boolean', description: 'the prompt describes only the area, not the whole picture' },
    context_prompt: { type: 'string', description: 'with focus: what is around the area' },
    base_size: { type: 'integer', description: 'native size of the model, default 1024; 640 for SD 1.5' },
    sampler: { type: 'string', description: 'default euler_ancestral' }, scheduler: { type: 'string', description: 'default normal' },
    checkpoint: { type: 'string' }, loras: TOOL.inputSchema.properties.loras,
    steps: { type: 'integer' }, cfg: { type: 'number' }, seed: { type: 'integer' }, filename: { type: 'string' },
    format: { type: 'string', enum: ['jpg', 'png'] } }, required: ['image', 'prompt'] }
};
/* ---------- upscale and refine ---------- */
const PICTURE = {
  image: { type: 'string', description: 'file name of an attached (\"[image file: name]\") or earlier made picture' },
  scale: { type: 'number', description: 'how many times larger (0.25-8)' },
  width: { type: 'integer', description: 'target width instead of scale (height follows if not given)' }, height: { type: 'integer' },
  method: { type: 'string', enum: ['lanczos', 'bicubic', 'bilinear', 'area', 'nearest-exact'], description: 'plain resizing, default lanczos' },
  upscale_model: { type: 'string', description: 'AI upscaler file from list_models (e.g. 4x-UltraSharp.pth)' },
  denoise: { type: 'number', description: 'diffusion redraw of details, 0 = off; 0.2-0.4 keeps the picture, above 0.5 changes it' },
  prompt: { type: 'string', description: 'what is on the picture, English tags (used when denoise > 0)' }, negative: { type: 'string' },
  checkpoint: { type: 'string' }, loras: TOOL.inputSchema.properties.loras,
  steps: { type: 'integer' }, cfg: { type: 'number' }, seed: { type: 'integer' },
  sampler: { type: 'string', description: 'default euler_ancestral' }, scheduler: { type: 'string', description: 'default normal' },
  tile_size: { type: 'integer', description: 'large pictures are redrawn in tiles of this size (512-2048, default 1024; 640 for SD 1.5)' },
  overlap: { type: 'integer', description: 'overlap of the tiles, default 128' },
  sharpen: { type: 'number', description: '0-2, default 0' },
  filename: { type: 'string' }, format: { type: 'string', enum: ['jpg', 'png'] }
};
const UPSCALE_TOOL = { _meta: VRAM, name: 'upscale_image',
  description: 'Make a picture larger (default 2x), with an AI upscaler and / or a diffusion redraw of the details (denoise).',
  inputSchema: { type: 'object', properties: PICTURE, required: ['image'] } };
const REFINE_TOOL = { _meta: VRAM, name: 'refine_image',
  description: 'Redraw an existing picture as a whole (img2img): add detail or change the style, keeping the composition. Same size unless scale is given.',
  inputSchema: { type: 'object', properties: PICTURE, required: ['image', 'prompt'] } };

/* ---------- control pictures (comfy-control.js) ---------- */
const control = require('./comfy-control.js');
TOOL.inputSchema.properties.controls = control.SCHEMA;
EDIT_TOOL.inputSchema.properties.controls = { ...control.SCHEMA, description: control.SCHEMA.description + '; in edit_image a map is fitted to the part being drawn' };
const MAP_TOOL = { _meta: VRAM, name: 'control_map',
  description: 'Make and show the pose / depth / line / ... map of a picture (the controls of generate_image do this by themselves).',
  inputSchema: { type: 'object', properties: { mode: { type: 'string', enum: control.PREPARED }, image: { type: 'string' },
    filename: { type: 'string' } }, required: ['mode', 'image'] } };
const objectInfo = async base => (await fetch(base + '/object_info', { signal: AbortSignal.timeout(30000) })).json();
const pictureData = name => {
  const source = findPicture(name);
  return { name: source.name, data: require('fs').readFileSync(source.file).toString('base64') };
};
async function addControls(base, workflow, controls, side) {
  return controls?.length ? control.apply(await objectInfo(base), workflow, controls, pictureData, side) : [];
}
// with a control picture that fixes the layout and no size asked for: its proportions, about one megapixel
function sizeFrom(controls, width, height) {
  let list = controls;
  if (typeof list === 'string') try { list = JSON.parse(list); } catch { return [width, height]; }
  const first = [].concat(list || []).find(control.structural);
  if (width || height || !first) return [width, height];
  const [w, h] = imageSize(require('fs').readFileSync(findPicture(first.image).file));
  return [Math.sqrt(w / h), Math.sqrt(h / w)].map(k => Math.round(1024 * k / 64) * 64);
}
async function controlMap({ mode, image, filename }, signal, show) {
  const { base } = await findComfy(CKPT);
  const source = findPicture(image), data = require('fs').readFileSync(source.file);
  const workflow = control.mapWorkflow(await objectInfo(base), String(mode), data.toString('base64'), Math.min(...imageSize(data)));
  workflow[7] = { class_type: 'SaveImage', inputs: { images: ['6', 0], filename_prefix: baseName(filename) } };
  const [result] = await render(base, workflow, 'png', signal, filename);
  show('settings', settings({ type: 'control map', mode, source: source.name }));
  return result;
}

const AUDIO = env.SOULCHAT_AUDIO || require('path').resolve('chat_history', 'audio');
const AUDIO_TOOL = {
  _meta: VRAM,
  name: 'generate_audio',
  description: 'Make a song or music with ComfyUI (YuE2), or a cover of a reference track. Read the skill comfyui_audio.md first.',
  inputSchema: { type: 'object', properties: {
    items: ITEMS('tracks'),
    style: { type: 'string', description: 'detailed style: genre, tempo, instruments, voice, language of the singing, mood' },
    lyrics: { type: 'string', description: 'with [Verse], [Chorus], [Instrumental] sections; only [Instrumental] for music without voice' },
    reference: { type: 'string', description: 'file name of an attached or earlier made audio, for a cover' },
    filename: { type: 'string', description: 'name of the file without extension, e.g. "Author-SongName"' },
    max_duration: { type: 'integer', description: 'longest length in seconds, 10 to 900, default 120' },
    seed: { type: 'integer' },
    steps: { type: 'integer', description: 'audio sampler steps, default 32' },
    cfg: { type: 'number', description: 'audio sampler cfg, default 1' },
    temperature: { type: 'number', description: 'default 1' },
    top_p: { type: 'number', description: 'default 0.95' },
    top_k: { type: 'integer', description: 'default 100' },
    repetition_penalty: { type: 'number', description: 'default 1.2' },
    cfg_scale: { type: 'number', description: 'guidance on style and lyrics, default 1 (off); newer ComfyUI only' },
    score_max_tokens: { type: 'integer', description: 'limit of the written score (not for covers), default 8192' },
    mode: { type: 'string', enum: ['full', 'melody'], description: 'full (default) keeps melody and chords; melody keeps only the melody, freer covers' },
    format: { type: 'string', enum: ['mp3', 'flac'], description: 'default mp3' } } }
};

/* ---------- file names and what the person sees about a run ---------- */
// a number given by the model, kept inside sane limits; anything else = the default
function num(v, def, min, max) {
  const n = v === undefined || v === null || v === '' ? NaN : Number(v);
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : def;
}
// a name that Windows accepts and that cannot leave the folder
function baseName(wanted) {
  let s = String(wanted || '').replace(/\.(mp3|flac|wav|ogg|m4a|opus|png|jpe?g|webp)$/i, '')
    .replace(/[<>:"/\\|?*`\u0000-\u001f]/g, '_').replace(/\s+/g, ' ').slice(0, 100).replace(/^[. ]+|[. ]+$/g, '');
  if (/^(con|prn|aux|nul|com\d|lpt\d)(\..*)?$/i.test(s)) s = '_' + s;
  return s || `SoulChat_${Date.now()}`;
}
// never overwrites: "name.mp3", "name (2).mp3", ...
function saveNew(dir, wanted, kind, data) {
  const fs = require('fs'), path = require('path'), base = baseName(wanted);
  fs.mkdirSync(dir, { recursive: true });
  for (let n = 1; ; n++) {
    const name = `${base}${n > 1 ? ` (${n})` : ''}.${kind}`;
    try { fs.writeFileSync(path.join(dir, name), data, { flag: 'wx' }); return name; }
    catch (e) { if (e.code !== 'EEXIST' || n > 999) throw e; }
  }
}
// an address part without characters that markdown would change
const encodeName = s => encodeURIComponent(s).replace(/[!'()*~_]/g, c => '%' + c.charCodeAt(0).toString(16).toUpperCase());
const settings = values => Object.entries(values).filter(([, v]) => v !== undefined && v !== '')
  .map(([k, v]) => `${k}: ${v}`).join('\n');

// the reference as the model names it: an address, the file name, or the name the file had before attaching
function findAudio(reference) {
  const fs = require('fs'), path = require('path');
  let text = String(reference).trim().replace(/^\[audio file:\s*|\]$/g, '').replace(/^`?(🎵 )?(chat-audio:)?|`$/g, '');
  try { text = decodeURIComponent(text); } catch {}
  const wanted = path.basename(text);
  const files = ['reference', 'output'].flatMap(d => {
    try { return fs.readdirSync(path.join(AUDIO, d)).map(name => ({ name, file: path.join(AUDIO, d, name) })); }
    catch { return []; }
  });
  const plain = s => s.toLowerCase().normalize('NFC').replace(/\.(mp3|flac|wav|ogg|m4a|opus)$/, '').replace(/[^\p{L}\p{N}]+/gu, '');
  const same = plain(wanted);
  const found = files.find(f => f.name === wanted) ||
    (same && files.filter(f => plain(f.name) === same).sort((a, b) => fs.statSync(b.file).mtimeMs - fs.statSync(a.file).mtimeMs)[0]);
  if (found) return found;
  throw new Error(`no such audio file: ${wanted}. ` + (files.length
    ? 'There are: ' + files.slice(-20).map(f => f.name).join(', ') : 'The user has to attach it to a message.'));
}

async function audio(input, signal, show) {
  const { style, lyrics, reference, seed, format, mode, filename } = input;
  const fs = require('fs'), path = require('path');
  let base;
  for (const url of URLS) {
    try { if ((await fetch(url + '/system_stats', { signal: AbortSignal.timeout(3000) })).ok) { base = url; break; } } catch {}
  }
  if (!base) throw new Error('ComfyUI is not running at ' + URLS.join(' or '));
  const info = await (await fetch(base + '/object_info/SoulChatSendAudio')).json();
  if (!info.SoulChatSendAudio) throw new Error('the SoulChat audio nodes are missing: copy comfy_nodes/soulchat_audio.py into ComfyUI/custom_nodes and restart ComfyUI');

  const source = reference ? findAudio(reference) : null;
  // what this ComfyUI allows: older versions stop at 360 seconds, newer ones have cfg_scale
  let node = {};
  try {
    const i = (await (await fetch(base + '/object_info/YuE2GenerateMusic')).json()).YuE2GenerateMusic.input;
    node = { ...i.required, ...i.optional };
  } catch {}
  const duration = Math.round(num(input.max_duration ?? input.duration, 120, 10, Math.min(900, Number(node.max_duration?.[1]?.max) || 900)));
  const sampling = { temperature: num(input.temperature, 1, 0.1, 2), top_p: num(input.top_p, 0.95, 0.05, 1),
    top_k: Math.round(num(input.top_k, 100, 0, 500)), repetition_penalty: num(input.repetition_penalty, 1.2, 1, 2) };
  const steps = Math.round(num(input.steps, 32, 1, 200)), cfg = num(input.cfg, 1, 0, 20);
  const scale = node.cfg_scale ? { cfg_scale: num(input.cfg_scale, 1, 0, 100) } : {};
  const scoreTokens = Math.round(num(input.score_max_tokens, 8192, 256, 32768));
  const checkpoint = env.COMFY_AUDIO_CHECKPOINT || 'yue2_3b_bf16.safetensors';
  const kind = format === 'flac' ? 'flac' : 'mp3';
  const n = (class_type, inputs) => ({ class_type, inputs });
  const rnd = () => Math.floor(Math.random() * 1e14);
  const s = num(seed, rnd(), 0, Number.MAX_SAFE_INTEGER);
  const score = mode === 'melody' ? 'melody' : 'full';
  const text = { clip: ['1', 1], style: String(style || ''), lyrics: String(lyrics || (reference ? '' : '[Instrumental]')) };
  const workflow = {
    1: n('CheckpointLoaderSimple', { ckpt_name: checkpoint }),
    3: n('YuE2GenerateMusic', { ...text, abc: ['2', 0], seed: s, mode: score,
      max_duration: duration, ...sampling, ...scale }),
    4: n('EmptyYuE2LatentAudio', { seconds: ['3', 1], batch_size: 1 }),
    5: n('KSampler', { model: ['1', 0], positive: ['3', 0], negative: ['3', 0], latent_image: ['4', 0], seed: s,
      steps, cfg, sampler_name: 'dpm_2', scheduler: 'sgm_uniform', denoise: 1 }),
    6: n('VAEDecodeAudio', { samples: ['5', 0], vae: ['1', 2] }),
    7: n('SoulChatSendAudio', { audio: ['6', 0], format: kind })
  };
  if (source) {                                           // cover: the score comes from the reference track
    workflow[2] = n('SheetSage2AudioToABC', { audio_encoder: ['8', 0], audio: ['9', 0], mode: score });
    workflow[8] = n('AudioEncoderLoader', { audio_encoder_name: env.COMFY_AUDIO_ENCODER || 'sheetsage2_bf16.safetensors' });
    workflow[9] = n('SoulChatLoadAudio', { data: fs.readFileSync(source.file).toString('base64') });
  } else {
    workflow[2] = n('YuE2GenerateABC', { ...text, seed: s, mode: score, max_abc_tokens: scoreTokens, temperature: 0.7,
      top_p: 0.9, top_k: 30, repetition_penalty: 1.005, penalty_window: 100 });
  }
  // long tracks take longer: about half an hour at least, 90 minutes for 900 seconds
  const [data] = await runTask(base, workflow, signal, Math.max(1750000, duration * 6000),
    b => b.readUInt32BE(0) === 7001 ? b.subarray(4) : null);
  const name = saveNew(path.join(AUDIO, 'output'), filename, kind, data);
  show('settings', settings({ type: source ? 'ref2audio (cover)' : 'text2audio', file: name, reference: source?.name,
    mode: score, max_duration: duration, seed: s, steps, cfg, sampler: 'dpm_2 / sgm_uniform', ...sampling, ...scale,
    score_max_tokens: source ? undefined : scoreTokens, checkpoint,
    audio_encoder: source ? workflow[8].inputs.audio_encoder_name : undefined }));
  show('style', text.style);
  if (text.lyrics) show('lyrics', text.lyrics);
  return `Track saved: ${path.join(AUDIO, 'output', name)} (file name: ${name}, seed ${s}) chat-audio:${encodeName('output/' + name)}`;
}

const LIST = { name: 'list_models', description: 'List the image models (checkpoints), LoRAs and upscalers ComfyUI has right now.',
  inputSchema: { type: 'object', properties: {} } };

async function checkpoints(url) {
  const res = await fetch(url + '/object_info/CheckpointLoaderSimple', { signal: AbortSignal.timeout(10000) });
  const list = (await res.json()).CheckpointLoaderSimple.input.required.ckpt_name;
  return Array.isArray(list[0]) ? list[0] : list[1]?.options || [];
}
async function loraNames(url) {
  const res = await fetch(url + '/object_info/LoraLoader', { signal: AbortSignal.timeout(10000) });
  const list = (await res.json()).LoraLoader.input.required.lora_name;
  return Array.isArray(list[0]) ? list[0] : list[1]?.options || [];
}

// each LoRA is a node between the checkpoint and everything that uses its model and text encoder
async function addLoras(base, workflow, loras) {
  const wanted = [].concat(loras || []).map(l => typeof l === 'string' ? { name: l } : l).filter(l => l?.name);
  if (!wanted.length) return [];
  if (wanted.length > 5) throw new Error('at most 5 LoRAs');
  const names = await loraNames(base);
  const short = n => String(n).split(/[\\/]/).pop().replace(/\.(safetensors|ckpt|pt)$/i, '').toLowerCase();
  const chain = wanted.map(l => {
    const name = names.find(n => n === l.name) || names.find(n => short(n) === short(l.name));
    if (!name) throw new Error(`no such LoRA: ${l.name}. ComfyUI has: ${names.join(', ') || 'none'}`);
    return { name, strength: num(l.strength, 1, -2, 2) };
  });
  const users = Object.values(workflow).flatMap(node => Object.values(node.inputs)
    .filter(v => Array.isArray(v) && v[0] === '1' && v[1] < 2).map(v => v));      // model = output 0, clip = output 1
  let last = '1';
  chain.forEach((l, i) => {
    const id = String(20 + i);
    workflow[id] = { class_type: 'LoraLoader', inputs: { model: [last, 0], clip: [last, 1], lora_name: l.name,
      strength_model: l.strength, strength_clip: l.strength } };
    last = id;
  });
  // the second pass shares the arrays' values, so they are changed in place
  for (const link of users) link[0] = last;
  return chain;
}

async function listModels() {
  for (const url of URLS) {
    try {
      const models = (await checkpoints(url)).join('\n') || 'no checkpoints';
      const loras = await loraNames(url).catch(() => []);
      const upscalers = await options(url, 'UpscaleModelLoader', 'model_name').catch(() => []);
      return `Checkpoints:\n${models}\n\nLoRAs:\n${loras.join('\n') || 'none'}\n\nUpscalers:\n${upscalers.join('\n') || 'none'}\n\nControl modes:\n${control.status(await objectInfo(url))}`;
    } catch {}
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

async function drawPrivate(base, workflow, kind, signal, filename, seconds) {
  if (typeof WebSocket === 'undefined') throw new Error('private mode needs Node.js 22 or newer (or add "--experimental-websocket" before the script in "args")');
  const info = await (await fetch(base + '/object_info/SaveImageWebsocket')).json();
  if (!info.SaveImageWebsocket) throw new Error('this ComfyUI has no SaveImageWebsocket node; nothing was drawn. COMFY_PRIVATE=0 draws with ordinary files');
  workflow[7] = { class_type: 'SaveImageWebsocket', inputs: { images: ['6', 0] } };
  const pictures = await runTask(base, workflow, signal, seconds * 1000, (b, node) => {
    // 4 bytes event, 4 bytes picture format, the PNG
    return node === '7' && b.readUInt32BE(0) === 1 && b.readUInt32BE(4) === 2 ? b.subarray(8) : null;
  });
  return savePictures(pictures, kind, filename);
}

let batching = 0;                       // inside a batch the ComfyUI models stay loaded
const freeComfy = url => post(url + '/free', { unload_models: true, free_memory: true }).catch(() => {});
// many pictures or tracks in one call, without the chat model in between
async function batch(make, input, signal, show) {
  if (signal.dry) {                                     // worth unloading if at least one item can run
    const { items, ...common } = input;
    const errors = [];
    for (const item of Array.isArray(items) && items.length ? items.slice(0, 20) : [{}]) {
      try { await make({ ...common, ...item }, signal, show); return 'ok'; }
      catch (e) { if (e === DRY) return 'ok'; errors.push(e.message); }
    }
    throw new Error(errors.join('\n'));
  }
  if (!Array.isArray(input.items) || !input.items.length) return make(input, signal, show);
  if (input.items.length > 20) throw new Error('at most 20 items in one call');
  const { items, ...common } = input, done = [];
  batching++;
  try {
    for (const [i, item] of items.entries()) {
      if (signal.aborted) break;
      try {
        done.push(`${i + 1}. ${await make({ ...common, ...item }, signal, show)}`);
        signal.progress?.(i + 1, items.length, done.at(-1));     // the chat shows the file at once
      }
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
  if (signal.dry) await dryEnd(base, workflow);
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

function savePictures(pictures, kind, filename) {
  const path = require('path');
  return pictures.map(png => {
    let data = png;
    if (kind === 'jpg') {
      const { PNG } = lib('pngjs'), jpeg = lib('jpeg-js');
      const img = PNG.sync.read(png);
      data = jpeg.encode({ data: img.data, width: img.width, height: img.height }, Number(env.COMFY_JPG_QUALITY) || 92).data;
    }
    const name = saveNew(IMAGES, filename, kind, data);
    return `Picture saved: ${path.join(IMAGES, name)} (file name: ${name}) chat-image:${encodeName(name)}`;
  }).join('\n');
}

// SaveImage of ComfyUI writes only PNG: convert here and put the JPG into its output folder
async function toJpg(base, file, filename) {
  const { PNG } = lib('pngjs'), jpeg = lib('jpeg-js');
  const png = PNG.sync.read(Buffer.from(await (await fetch(`${base}/view?${new URLSearchParams(file)}`)).arrayBuffer()));
  const jpg = jpeg.encode({ data: png.data, width: png.width, height: png.height }, Number(env.COMFY_JPG_QUALITY) || 92).data;
  const form = new FormData();
  form.append('type', 'output');
  form.append('image', new Blob([jpg], { type: 'image/jpeg' }), `${baseName(filename)}.jpg`);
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

async function draw({ prompt, negative, width, height, checkpoint, steps, cfg, format, base_size, seed, filename, loras, controls }, signal, show) {
  [width, height] = sizeFrom(controls, width, height);
  let kind = String(format || env.COMFY_FORMAT || 'jpg').toLowerCase().replace('jpeg', 'jpg');
  if (!['jpg', 'png', 'webp'].includes(kind)) kind = 'jpg';
  let note = '';
  if (kind === 'jpg' && !canJpg()) { kind = 'png'; note = ' Saved as PNG: run "npm install" to get JPG.'; }
  const { base, ckpt } = await findComfy(String(checkpoint || CKPT));
  const size = v => Math.min(2048, Math.max(512, Math.round((Number(v) || 1024) / 8) * 8));
  const text = t => ({ class_type: 'CLIPTextEncode', inputs: { text: t, clip: ['1', 1] } });
  const used = { negative: String(negative || 'worst quality, low quality, bad anatomy, watermark, text'),
    seed: num(seed, Math.floor(Math.random() * 1e15), 0, Number.MAX_SAFE_INTEGER),
    steps: Math.round(num(steps, Number(env.COMFY_STEPS) || 28, 1, 80)), cfg: num(cfg, Number(env.COMFY_CFG) || 5, 0, 30) };
  const workflow = {
    1: { class_type: 'CheckpointLoaderSimple', inputs: { ckpt_name: ckpt } },
    2: text('masterpiece, best quality, ' + String(prompt || '')),
    3: text(used.negative),
    4: { class_type: 'EmptyLatentImage', inputs: { width: size(width), height: size(height), batch_size: 1 } },
    5: { class_type: 'KSampler', inputs: { model: ['1', 0], positive: ['2', 0], negative: ['3', 0], latent_image: ['4', 0],
      seed: used.seed, steps: used.steps, cfg: used.cfg,
      sampler_name: 'euler_ancestral', scheduler: 'normal', denoise: 1 } },
    6: { class_type: 'VAEDecode', inputs: { samples: ['5', 0], vae: ['1', 2] } },
    7: kind === 'webp'
      ? { class_type: 'SaveAnimatedWEBP', inputs: { images: ['6', 0], filename_prefix: baseName(filename), fps: 1, lossless: false, quality: 92, method: 'default' } }
      // for JPG the PNG is only temporary
      : { class_type: kind === 'png' ? 'SaveImage' : 'PreviewImage', inputs: { images: ['6', 0], ...(kind === 'png' && { filename_prefix: baseName(filename) }) } }
  };
  addSecondPass(workflow, size(width), size(height), base_size);
  const usedLoras = await addLoras(base, workflow, loras);
  const usedControls = await addControls(base, workflow, controls, Math.min(size(width), size(height)));
  const report = (result, saved = /\(file name: ([^\n]*)\) chat-image:/.exec(result)?.[1]) => {
    show('settings', settings({ type: 'text2image', file: saved,
      size: `${size(width)}x${size(height)}`,
      second_pass: workflow[11] ? `composed at ${workflow[4].inputs.width}x${workflow[4].inputs.height}, denoise ${workflow[11].inputs.denoise}` : undefined,
      seed: used.seed, steps: used.steps, cfg: used.cfg, sampler: 'euler_ancestral / normal', checkpoint: ckpt,
      loras: usedLoras.map(l => `${l.name} (${l.strength})`).join(', '),
      controls: usedControls.join('; '),
      added_to_prompt: 'masterpiece, best quality' }));
    show('prompt', String(prompt || ''));
    show('negative', used.negative);
    return result;
  };
  return report(...await render(base, workflow, kind, signal, filename, note));
}

// runs a picture workflow (node 6 = the finished picture, node 7 = saving) and keeps the result
async function render(base, workflow, kind, signal, filename, note = '', seconds = 280) {
  if (signal.dry) await dryEnd(base, workflow);
  if (PRIVATE) {
    if (kind === 'webp') { kind = 'jpg'; note = ' WEBP is not possible without files in ComfyUI, made a JPG.'; }
    if (kind === 'jpg' && !canJpg()) { kind = 'png'; note = ' Saved as PNG: run "npm install" to get JPG.'; }
    return [await drawPrivate(base, workflow, kind, signal, filename, seconds) + note];
  }
  const res = await fetch(base + '/prompt', { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ prompt: workflow }) });
  if (!res.ok) throw new Error('ComfyUI refused the task: ' + (await res.text()).slice(0, 600));
  const { prompt_id } = await res.json();

  for (let i = 0; i < seconds; i++) {
    await sleep(1000);
    if (signal.aborted) { await stopTask(base, prompt_id); throw new Error('cancelled'); }
    const job = (await (await fetch(`${base}/history/${prompt_id}`)).json())[prompt_id];
    if (!job) continue;
    let files = Object.values(job.outputs || {}).flatMap(o => o.images || []);
    if (!files.length) throw new Error('generation failed: ' + JSON.stringify(job.status?.messages?.at(-1)).slice(0, 600));
    if (kind === 'jpg') files = await Promise.all(files.map(f => toJpg(base, f, filename)));
    // give the video memory back to the chat model
    await fetch(base + '/free', { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ unload_models: true, free_memory: true }) }).catch(() => {});
    return ['Picture saved in the ComfyUI output folder: ' +
      files.map(f => `${f.filename} (${base}/view?${new URLSearchParams(f)})`).join(', ') + note, files[0].filename];
  }
  await stopTask(base, prompt_id);
  return ['Stopped: it took too long. Nothing to show.  The picture will appear in the ComfyUI output folder.'];
}

// a picture of the chat by the name the model knows it under
function findPicture(image) {
  const fs = require('fs'), path = require('path');
  let text = String(image || '').trim().replace(/^\[image file:\s*|\]$/g, '').replace(/^`?(🖼 )?(chat-image:)?|`$/g, '');
  try { text = decodeURIComponent(text); } catch {}
  const wanted = path.basename(text);
  // pictures of the chat and, next to them, the ones the user attached
  const found = [IMAGES, path.join(path.dirname(IMAGES), 'imagesattached')].flatMap(dir => {
    try { return fs.readdirSync(dir).filter(n => /\.(png|jpe?g|webp|bmp|gif)$/i.test(n)).map(n => ({ name: n, file: path.join(dir, n) })); }
    catch { return []; }
  });
  const names = found.map(f => f.name);
  const plain = s => s.toLowerCase().normalize('NFC').replace(/\.\w+$/, '').replace(/[^\p{L}\p{N}]+/gu, '');
  const name = names.find(n => n === wanted) || names.find(n => plain(wanted) && plain(n) === plain(wanted));
  if (!name) throw new Error(`no such picture: ${wanted}. The user has to attach it to a message. ` +
    (names.length ? 'There are: ' + names.slice(-15).join(', ') : ''));
  return found.find(f => f.name === name);
}

const NODES = 'copy the new comfy_nodes/soulchat_image.py of the chat into ComfyUI/custom_nodes and restart ComfyUI';
const yes = v => v === true || v === 'true';
// options of a node of this ComfyUI, [] if there is no such node
async function options(base, type, input) {
  const list = (await (await fetch(`${base}/object_info/${type}`)).json())[type]?.input.required[input];
  return !list ? [] : Array.isArray(list[0]) ? list[0] : list[1]?.options || [];
}
// Fooocus inpaint and the inpaint (erase) models come from the custom nodes "comfyui-inpaint-nodes"
async function inpaintFiles(base, type, input, pattern) {
  const found = (await options(base, type, input)).find(n => pattern.test(n));
  if (!found) throw new Error('this needs the custom nodes "comfyui-inpaint-nodes" (github.com/Acly/comfyui-inpaint-nodes) and ' +
    `their model files in ComfyUI/models/inpaint (not found: ${pattern.source})`);
  return found;
}

async function edit(input, signal, show) {
  const fs = require('fs');
  const { image, prompt, negative, checkpoint, steps, cfg, seed, filename, loras, format } = input;
  const source = findPicture(image);
  const px = v => Math.round(num(v, 0, 0, 2048));
  const half = px(input.widen) / 2;
  const sides = { left: px(input.left) + Math.floor(half), right: px(input.right) + Math.ceil(half), top: px(input.top), bottom: px(input.bottom) };
  const extending = Object.values(sides).some(v => v > 0);
  const areas = [].concat(input.areas || []).map(a => ({ x: Number(a?.x), y: Number(a?.y), width: Number(a?.width), height: Number(a?.height) }));
  if (areas.length > 8 || areas.some(a => !Object.values(a).every(Number.isFinite) || a.width <= 0 || a.height <= 0)) throw new Error('"areas": at most 8 rectangles with x, y, width, height');
  if (!extending && !areas.length) throw new Error('give left / right / top / bottom / widen to extend, or "areas" to redraw');
  const percent = input.units === 'percent';

  let kind = String(format || env.COMFY_FORMAT || 'jpg').toLowerCase().replace('jpeg', 'jpg');
  if (kind !== 'png') kind = canJpg() ? 'jpg' : 'png';
  const { base, ckpt } = await findComfy(String(checkpoint || CKPT));
  const info = await (await fetch(base + '/object_info/SoulChatPrepareEdit')).json();
  if (!info.SoulChatPrepareEdit?.input.required.context) throw new Error(NODES);

  const used = { negative: String(negative || 'worst quality, low quality, bad anatomy, watermark, text'),
    seed: num(seed, Math.floor(Math.random() * 1e15), 0, Number.MAX_SAFE_INTEGER),
    steps: Math.round(num(steps, Number(env.COMFY_STEPS) || 28, 1, 80)), cfg: num(cfg, Number(env.COMFY_CFG) || 5, 0, 30),
    denoise: num(input.denoise, input.fill === 'neutral' || input.fill === 'inpaint' ? 1 : extending ? 0.9 : 0.85, 0.2, 1),
    feather: Math.round(num(input.feather, 24, 0, 256)), grow: Math.round(num(input.grow, 0, 0, 256)),
    sampler: String(input.sampler || 'euler_ancestral'), scheduler: String(input.scheduler || 'normal') };
  const context = ['auto', 'selection', 'entire', 'custom'].includes(input.context) ? input.context : extending ? 'entire' : 'auto';
  let around = input.context_area;
  if (typeof around === 'string') try { around = JSON.parse(around); } catch {}
  if (context === 'custom' && !['x', 'y', 'width', 'height'].every(k => Number.isFinite(Number(around?.[k]))))
    throw new Error('context "custom" needs context_area with x, y, width, height');
  const fill = ['none', 'neutral', 'blur', 'border', 'inpaint'].includes(input.fill) ? input.fill : extending ? 'stretch' : 'none';
  const seamless = yes(input.seamless), focus = yes(input.focus);
  const node = (class_type, inputs) => ({ class_type, inputs });
  const text = t => node('CLIPTextEncode', { text: t, clip: ['1', 1] });
  const workflow = {
    1: node('CheckpointLoaderSimple', { ckpt_name: ckpt }),
    2: text('masterpiece, best quality, ' + String(prompt || '')),
    3: text(used.negative),
    8: node('SoulChatPrepareEdit', { data: fs.readFileSync(source.file).toString('base64'), ...sides,
      areas: JSON.stringify(areas), percent, feather: used.feather, fill: fill === 'inpaint' ? 'none' : fill, grow: used.grow, context,
      context_area: JSON.stringify(context === 'custom' ? Object.fromEntries(['x', 'y', 'width', 'height'].map(k => [k, Number(around[k])])) : {}),
      size: Math.round(num(input.base_size, 1024, 512, 1536)) }),
    10: node('DifferentialDiffusion', { model: ['1', 0] }),
    5: node('KSampler', { model: ['10', 0], positive: ['9', 0], negative: ['9', 1], latent_image: ['9', 2], seed: used.seed,
      steps: used.steps, cfg: used.cfg, sampler_name: used.sampler, scheduler: used.scheduler, denoise: used.denoise }),
    14: node('VAEDecode', { samples: ['5', 0], vae: ['1', 2] }),
    6: node('SoulChatFinishEdit', { generated: ['14', 0], crop: ['8', 2] }),
    7: node(kind === 'png' ? 'SaveImage' : 'PreviewImage', { images: ['6', 0], ...(kind === 'png' && { filename_prefix: baseName(filename) }) })
  };
  let pixels = ['8', 0], positive = ['2', 0];
  if (fill === 'inpaint') {                                 // erase the area with LaMa / MAT first
    workflow[15] = node('INPAINT_LoadInpaintModel', { model_name: await inpaintFiles(base, 'INPAINT_LoadInpaintModel', 'model_name', /lama|mat/i) });
    workflow[16] = node('INPAINT_InpaintWithModel', { inpaint_model: ['15', 0], image: ['8', 0], mask: ['8', 1], seed: used.seed % 4294967296 });
    pixels = ['16', 0];
  }
  if (focus) {                                              // the prompt for the area, another one for the rest
    workflow[17] = node('ConditioningSetMask', { conditioning: ['2', 0], mask: ['8', 1], strength: 1, set_cond_area: 'default' });
    workflow[18] = text('masterpiece, best quality, ' + String(input.context_prompt || ''));
    workflow[19] = node('InvertMask', { mask: ['8', 1] });
    workflow[30] = node('ConditioningSetMask', { conditioning: ['18', 0], mask: ['19', 0], strength: 1, set_cond_area: 'default' });
    workflow[31] = node('ConditioningCombine', { conditioning_1: ['17', 0], conditioning_2: ['30', 0] });
    positive = ['31', 0];
  }
  const conditioning = { positive, negative: ['3', 0], vae: ['1', 2], pixels, mask: ['8', 1] };
  if (seamless) {
    workflow[32] = node('INPAINT_LoadFooocusInpaint', {
      head: await inpaintFiles(base, 'INPAINT_LoadFooocusInpaint', 'head', /fooocus_inpaint_head/i),
      patch: await inpaintFiles(base, 'INPAINT_LoadFooocusInpaint', 'patch', /inpaint.*\.patch$/i) });
    workflow[9] = node('INPAINT_VAEEncodeInpaintConditioning', conditioning);
    workflow[33] = node('INPAINT_ApplyFooocusInpaint', { model: ['10', 0], patch: ['32', 0], latent: ['9', 2] });
    Object.assign(workflow[5].inputs, { model: ['33', 0], latent_image: ['9', 3] });
  } else workflow[9] = node('InpaintModelConditioning', { ...conditioning, noise_mask: true });
  const usedLoras = await addLoras(base, workflow, loras);
  const usedControls = await addControls(base, workflow, input.controls, Math.round(num(input.base_size, 1024, 512, 1536)));
  const [result, saved = /\(file name: ([^\n]*)\) chat-image:/.exec(result)?.[1]] = await render(base, workflow, kind, signal, filename);
  show('settings', settings({ type: [extending && 'outpaint', areas.length && 'inpaint'].filter(Boolean).join(' + '), file: saved, source: source.name,
    ...(extending && sides), areas: areas.length ? JSON.stringify(areas) + (percent ? ' (percent)' : ' (px)') : undefined,
    controls: usedControls.join('; '),
    context, context_area: context === 'custom' ? JSON.stringify(around) : undefined, fill, seamless, focus,
    context_prompt: focus ? input.context_prompt : undefined,
    denoise: used.denoise, feather: used.feather, grow: used.grow, seed: used.seed, steps: used.steps, cfg: used.cfg,
    sampler: `${used.sampler} / ${used.scheduler}`, checkpoint: ckpt,
    loras: usedLoras.map(l => `${l.name} (${l.strength})`).join(', ') }));
  show('prompt', String(prompt || ''));
  show('negative', used.negative);
  return result;
}

// width and height as ComfyUI will see the picture (JPEG rotation of cameras included)
function imageSize(b) {
  if (b.toString('latin1', 1, 4) === 'PNG') return [b.readUInt32BE(16), b.readUInt32BE(20)];
  if (b.toString('latin1', 0, 3) === 'GIF') return [b.readUInt16LE(6), b.readUInt16LE(8)];
  if (b.toString('latin1', 0, 2) === 'BM') return [b.readInt32LE(18), Math.abs(b.readInt32LE(22))];
  if (b.toString('latin1', 8, 12) === 'WEBP') {
    const kind = b.toString('latin1', 12, 16);
    if (kind === 'VP8X') return [1 + b.readUIntLE(24, 3), 1 + b.readUIntLE(27, 3)];
    if (kind === 'VP8 ') return [b.readUInt16LE(26) & 0x3fff, b.readUInt16LE(28) & 0x3fff];
    const v = b.readUInt32LE(21);
    return [(v & 0x3fff) + 1, ((v >>> 14) & 0x3fff) + 1];
  }
  let turned = false;
  for (let i = 2; i + 9 < b.length && b[i] === 0xff;) {
    const mark = b[i + 1], len = b.readUInt16BE(i + 2);
    if (mark === 0xe1 && b.toString('latin1', i + 4, i + 8) === 'Exif') {
      const t = i + 10, le = b[t] === 0x49;
      const u16 = o => le ? b.readUInt16LE(o) : b.readUInt16BE(o), u32 = o => le ? b.readUInt32LE(o) : b.readUInt32BE(o);
      try {
        const dir = t + u32(t + 4);
        for (let n = 0; n < u16(dir); n++) if (u16(dir + 2 + n * 12) === 0x112) turned = u16(dir + 10 + n * 12) > 4;
      } catch {}
    }
    if (mark >= 0xc0 && mark <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(mark)) {
      const h = b.readUInt16BE(i + 5), w = b.readUInt16BE(i + 7);
      return turned ? [h, w] : [w, h];
    }
    i += 2 + len;
  }
  throw new Error('the size of this picture cannot be read');
}
// left (or upper) edges of the tiles along one side
function starts(total, tile, overlap) {
  if (total <= tile) return [0];
  const n = Math.ceil((total - overlap) / (tile - overlap));
  return Array.from({ length: n }, (_, i) => Math.round(i * (total - tile) / (n - 1) / 8) * 8);
}

async function enlarge(tool, input, signal, show) {
  const fs = require('fs');
  const { prompt, negative, checkpoint, filename, loras, upscale_model } = input;
  const source = findPicture(input.image), data = fs.readFileSync(source.file);
  const [w, h] = imageSize(data);
  const want = v => Number(v) > 0 ? Number(v) : 0;
  let width = want(input.width), height = want(input.height);
  const scale = num(input.scale, tool === 'upscale_image' && !width && !height ? 2 : 1, 0.25, 8);
  if (width || height) [width, height] = [width || height * w / h, height || width * h / w];
  else [width, height] = [w * scale, h * scale];
  [width, height] = [width, height].map(v => Math.max(64, Math.round(v / 8) * 8));
  if (Math.max(width, height) > 8192) throw new Error(`the result would be ${width}x${height}, at most 8192 pixels a side`);
  const denoise = num(input.denoise, tool === 'refine_image' ? 0.35 : 0, 0, 1);
  const method = ['lanczos', 'bicubic', 'bilinear', 'area', 'nearest-exact'].includes(input.method) ? input.method : 'lanczos';
  const sharpen = num(input.sharpen, 0, 0, 2);
  let kind = String(input.format || env.COMFY_FORMAT || 'jpg').toLowerCase().replace('jpeg', 'jpg');
  if (kind !== 'png') kind = canJpg() ? 'jpg' : 'png';

  let base, ckpt;
  if (denoise > 0) ({ base, ckpt } = await findComfy(String(checkpoint || CKPT)));
  else {
    for (const url of URLS) {
      try { if ((await fetch(url + '/system_stats', { signal: AbortSignal.timeout(3000) })).ok) { base = url; break; } } catch {}
    }
    if (!base) throw new Error('ComfyUI is not running at ' + URLS.join(' or '));
  }
  if (!(await (await fetch(base + '/object_info/SoulChatLoadImage')).json()).SoulChatLoadImage) throw new Error(NODES);

  const node = (class_type, inputs) => ({ class_type, inputs });
  const workflow = { 40: node('SoulChatLoadImage', { data: data.toString('base64') }) };
  let last = ['40', 0], next = 100;
  const add = (class_type, inputs) => { workflow[next] = node(class_type, inputs); return [String(next++), 0]; };
  let model;
  if (upscale_model) {
    const names = await options(base, 'UpscaleModelLoader', 'model_name');
    const short = n => String(n).split(/[\\/]/).pop().replace(/\.(pth|pt|safetensors)$/i, '').toLowerCase();
    model = names.find(n => n === upscale_model) || names.find(n => short(n) === short(upscale_model));
    if (!model) throw new Error(`no such upscaler: ${upscale_model}. ComfyUI has: ${names.join(', ') || 'none (put them into models/upscale_models)'}`);
    last = add('ImageUpscaleWithModel', { upscale_model: add('UpscaleModelLoader', { model_name: model }), image: last });
  }
  last = add('ImageScale', { image: last, upscale_method: method, width, height, crop: 'disabled' });

  const used = { negative: String(negative || 'worst quality, low quality, bad anatomy, watermark, text'),
    seed: num(input.seed, Math.floor(Math.random() * 1e15), 0, Number.MAX_SAFE_INTEGER),
    steps: Math.round(num(input.steps, Number(env.COMFY_STEPS) || 28, 1, 80)), cfg: num(input.cfg, Number(env.COMFY_CFG) || 5, 0, 30),
    sampler: String(input.sampler || 'euler_ancestral'), scheduler: String(input.scheduler || 'normal') };
  const tile = Math.round(num(input.tile_size, 1024, 512, 2048) / 8) * 8;
  const overlap = Math.round(num(input.overlap, 128, 16, tile / 2) / 8) * 8;
  let tiles = 0, usedLoras = [];
  if (denoise > 0) {
    workflow[1] = node('CheckpointLoaderSimple', { ckpt_name: ckpt });
    workflow[2] = node('CLIPTextEncode', { text: 'masterpiece, best quality, ' + String(prompt || ''), clip: ['1', 1] });
    workflow[3] = node('CLIPTextEncode', { text: used.negative, clip: ['1', 1] });
    // a picture not much larger than the model's size is redrawn in one piece
    const whole = width * height <= tile * tile * 1.6 && Math.max(width, height) <= 2048;
    const xs = whole ? [0] : starts(width, tile, overlap), ys = whole ? [0] : starts(height, tile, overlap);
    const tw = whole ? width : Math.min(tile, width), th = whole ? height : Math.min(tile, height);
    tiles = xs.length * ys.length;
    if (tiles > 80) throw new Error(`${tiles} tiles are too many: take a smaller scale or a larger tile_size`);
    for (const y of ys) for (const x of xs) {
      const part = whole ? last : add('ImageCrop', { image: last, width: tw, height: th, x, y });
      const latent = add('VAEEncode', { pixels: part, vae: ['1', 2] });
      const sampled = add('KSampler', { model: ['1', 0], positive: ['2', 0], negative: ['3', 0], latent_image: latent,
        seed: used.seed, steps: used.steps, cfg: used.cfg, sampler_name: used.sampler, scheduler: used.scheduler, denoise });
      const drawn = add('VAEDecode', { samples: sampled, vae: ['1', 2] });
      if (whole) { last = drawn; continue; }
      // blended over the tiles drawn before, soft on the sides that touch them
      const mask = add('FeatherMask', { mask: add('SolidMask', { value: 1, width: tw, height: th }),
        left: x ? overlap : 0, top: y ? overlap : 0, right: 0, bottom: 0 });
      last = add('ImageCompositeMasked', { destination: last, source: drawn, x, y, resize_source: false, mask });
    }
    usedLoras = await addLoras(base, workflow, loras);
  }
  if (sharpen) last = add('ImageSharpen', { image: last, sharpen_radius: 1, sigma: 0.6, alpha: sharpen });
  workflow[6] = node('ImageCrop', { image: last, width, height, x: 0, y: 0 });
  workflow[7] = node(kind === 'png' ? 'SaveImage' : 'PreviewImage', { images: ['6', 0], ...(kind === 'png' && { filename_prefix: baseName(filename) }) });

  const [result, saved = /\(file name: ([^\n]*)\) chat-image:/.exec(result)?.[1]] =
    await render(base, workflow, kind, signal, filename, '', 3600);
  show('settings', settings({ type: tool === 'refine_image' ? 'refine' : 'upscale', file: saved, source: source.name,
    size: `${w}x${h} -> ${width}x${height}`, method, upscale_model: model, sharpen: sharpen || undefined, denoise,
    ...(denoise > 0 && { tiles: tiles > 1 ? `${tiles} of ${tile}, overlap ${overlap}` : 'one piece', seed: used.seed, steps: used.steps,
      cfg: used.cfg, sampler: `${used.sampler} / ${used.scheduler}`, checkpoint: ckpt,
      loras: usedLoras.map(l => `${l.name} (${l.strength})`).join(', ') }) }));
  if (denoise > 0) { show('prompt', String(prompt || '')); show('negative', used.negative); }
  return result;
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
  if (m.method === 'tools/list') return reply(m.id, { result: { tools: [TOOL, LIST, AUDIO_TOOL, EDIT_TOOL, UPSCALE_TOOL, REFINE_TOOL, MAP_TOOL] } });
  if (m.method !== 'tools/call') return reply(m.id, { error: { code: -32601, message: 'not supported' } });
  const control = new AbortController();
  control.signal.dry = m.params._meta?.['soulchat/dry'] === true;
  const progressToken = m.params._meta?.progressToken;
  if (progressToken !== undefined) control.signal.progress = (progress, total, message) => process.stdout.write(
    JSON.stringify({ jsonrpc: '2.0', method: 'notifications/progress', params: { progressToken, progress, total, message } }) + '\n');
  running.set(m.id, control);
  try {
    const input = m.params.arguments || {};
    // for the person only (not for the model): prompts and settings, shown as frames with "copy"
    const seen = [];
    const show = (label, text) => seen.push({ type: 'text', text, annotations: { audience: ['user'] }, _meta: { 'soulchat/label': label } });
    const text = m.params.name === 'list_models' ? await listModels()
      : await batch({ generate_audio: audio, edit_image: edit, upscale_image: (...a) => enlarge('upscale_image', ...a), control_map: controlMap,
        refine_image: (...a) => enlarge('refine_image', ...a) }[m.params.name] || draw, input, control.signal, show);
    if (!control.signal.aborted) reply(m.id, { result: { content: [{ type: 'text', text }, ...seen] } });
  } catch (e) {
    if (!control.signal.aborted) reply(m.id, { result: { isError: true, content: [{ type: 'text', text: e.message }] } });
  }
  running.delete(m.id);
  if (closing && !running.size) process.exit();
});
