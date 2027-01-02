// Control pictures for ComfyUI, the modes of Krita AI Diffusion: a ControlNet (with its
// preprocessor) or an IP-Adapter is put between the prompt / model and every KSampler.
// Preprocessors: custom nodes "comfyui_controlnet_aux". IP-Adapter: "ComfyUI_IPAdapter_plus".

// ControlNet modes. illu / sdxl = parts of file names (letters and digits only); union = type of a union model
const NET = {
  scribble:  { illu: /noob.*scribble/, union: 'hed/pidi/scribble/ted', sdxl: /xinsirscribble|scribblesdxl|controlnetscribble/ },
  line_art:  { illu: /noob.*lineart/, union: 'canny/lineart/anime_lineart/mlsd', sdxl: /mistoline|xinsirscribble|scribblesdxl/ },
  soft_edge: { illu: /noob.*softedge/, union: 'hed/pidi/scribble/ted', sdxl: /mistoline|xinsirscribble|softedgesdxl/ },
  canny:     { illu: /noob.*canny/, union: 'canny/lineart/anime_lineart/mlsd', sdxl: /xinsircanny|cannysdxl|controlloracanny|saixlcanny|controlnetcanny/ },
  depth:     { illu: /noob.*depth/, union: 'depth', sdxl: /xinsirdepth|depthsdxl|controlloradepth|saixldepth|controlnetdepth/ },
  normal:    { illu: /noob.*normal/, union: 'normal' },
  pose:      { illu: /noob.*openpose/, union: 'openpose', sdxl: /xinsiropenpose|openposesdxl|openposexl|controlnetopenpose/ },
  segment:   { union: 'segment', sdxl: /sdxlsegmentation/ },
  unblur:    { illu: /noob.*tile/, union: 'tile', sdxl: /xinsirtile|tilesdxl|ttplanet/, strength: 0.6 },
  stencil:   { sdxl: /qrcode/, strength: 1 },
  hands:     { illu: /noob.*depth/, union: 'depth', sdxl: /controlloradepth|saixldepth|xinsirdepth|depthsdxl/ }
};
const UNION = /unionsdxl|xinsirunion|controlnetunion/;
const OTHER_BASE = /sd15|sd14|v11[pfe]|v1p|flux|qwen|anima/;        // ControlNets of other model families

// IP-Adapter modes
const ADAPT = {
  reference:   { type: 'linear', strength: 0.7, files: [/noobipa/, /ipadapterplussdxlvith/, /ipadaptersdxlvith/, /ipadaptersdxl/] },
  style:       { type: 'style transfer', strength: 0.8, files: [/noobipa/, /ipadapterplussdxlvith/, /ipadaptersdxlvith/, /ipadaptersdxl/] },
  composition: { type: 'composition', strength: 0.8, files: [/noobipa/, /ipadapterplussdxlvith/, /ipadaptersdxlvith/, /ipadaptersdxl/] },
  face:        { type: 'linear', strength: 0.7, files: [/ipadapterplusfacesdxlvith/] }
};
const VITH = /clipvisionvith|vith14|clipvith|sd15modelsafetensors/;
const BIGG = /bigg|clipvisiong|clipvisionvitg|sdxlmodelsafetensors/;

const MODES = [...Object.keys(ADAPT), ...Object.keys(NET)];
const PREPARED = ['scribble', 'line_art', 'soft_edge', 'canny', 'depth', 'normal', 'pose', 'segment', 'hands'];
const structural = c => !!NET[c?.mode];
const yes = (v, normal) => v === undefined || v === '' ? normal : v === true || v === 'true';
const num = (v, normal, min, max) => v === undefined || v === '' || !Number.isFinite(Number(v)) ? normal : Math.min(max, Math.max(min, Number(v)));

const SCHEMA = { type: 'array', description: 'pictures that steer the result (at most 5)', items: { type: 'object', properties: {
  mode: { type: 'string', enum: MODES, description: 'reference = similar content and look, style = only the style, composition = only the layout, face = this face (give a close-up); ' +
    'pose, depth, normal, segment, canny, line_art, soft_edge, scribble = keep that structure of the picture; hands = shape of the hands; unblur = same picture, sharper; stencil = hidden pattern / QR code' },
  image: { type: 'string', description: 'file name of an attached or earlier made picture' },
  strength: { type: 'number', description: '0-2' }, start: { type: 'number', description: '0-1, part of the steps where it begins' }, end: { type: 'number', description: '0-1' },
  preprocess: { type: 'boolean', description: 'default true; false if the picture already is the pose / depth / line map' },
  invert: { type: 'boolean', description: 'with preprocess false: a drawing with dark lines on white' },
  model: { type: 'string', description: 'ControlNet or IP-Adapter file, only to override the choice' }
}, required: ['mode', 'image'] } };

const plain = name => String(name).toLowerCase().replace(/[^a-z0-9]/g, '');
const base = name => plain(String(name).split(/[\\/]/).pop().replace(/\.(safetensors|pth|bin|ckpt|pt)$/i, ''));
function options(info, type, input) {
  const spec = info[type]?.input?.required?.[input];
  return !spec ? [] : Array.isArray(spec[0]) ? spec[0] : spec[1]?.options || [];
}
const AUX = 'the custom nodes "comfyui_controlnet_aux" (github.com/Fannovel16/comfyui_controlnet_aux)';
const IPA = 'the custom nodes "ComfyUI_IPAdapter_plus" (github.com/cubiq/ComfyUI_IPAdapter_plus)';

// a node with the defaults of this ComfyUI, ours on top
function make(info, type, own, from) {
  if (!info[type]) throw new Error(`ComfyUI has no node ${type}: install ${from || 'it'} and restart ComfyUI`);
  const known = { ...info[type].input?.required, ...info[type].input?.optional }, inputs = {};
  for (const [name, [kind, opt]] of Object.entries(known)) {
    const value = opt?.default ?? (Array.isArray(kind) ? kind[0] : kind === 'COMBO' ? opt?.options?.[0] : undefined);
    if (value !== undefined) inputs[name] = value;
  }
  for (const [name, value] of Object.entries(own)) if (name in known) inputs[name] = value;
  return { class_type: type, inputs };
}

function find(list, wanted, patterns, what) {
  if (wanted) {
    const found = list.find(n => n === wanted) || list.find(n => base(n) === base(wanted));
    if (!found) throw new Error(`no such ${what}: ${wanted}. ComfyUI has: ${list.join(', ') || 'none'}`);
    return found;
  }
  for (const pattern of patterns) {
    const found = list.find(n => pattern.test(plain(n)));
    if (found) return found;
  }
  return null;
}

// which files a mode uses; throws what is missing
function netFile(info, mode, wanted) {
  const net = NET[mode];
  const list = options(info, 'ControlNetLoader', 'control_net_name');
  let file = wanted ? find(list, wanted, [], 'ControlNet') : null;
  if (!file) {
    const fit = list.filter(n => !OTHER_BASE.test(plain(n)));
    file = (net.illu && fit.find(n => net.illu.test(plain(n)))) || (net.union && fit.find(n => UNION.test(plain(n)))) ||
      (net.sdxl && fit.find(n => net.sdxl.test(plain(n))));
  }
  if (!file) throw new Error(`no SDXL ControlNet for "${mode}" in ComfyUI/models/controlnet` +
    (net.union ? ' (one file covers most modes: xinsir controlnet-union-sdxl promax)' : ' (a QR code ControlNet for SDXL)'));
  const union = /union|promax/.test(plain(file));
  if (union && !net.union) throw new Error(`a union ControlNet cannot do "${mode}"`);
  return { file, union };
}

function adapterFiles(info, mode, wanted) {
  if (!info.IPAdapterAdvanced) throw new Error(`"${mode}" needs ${IPA}`);
  const file = find(options(info, 'IPAdapterModelLoader', 'ipadapter_file').filter(n => wanted || !/sd15/.test(plain(n))), wanted, ADAPT[mode].files, 'IP-Adapter');
  if (!file) throw new Error(`no IP-Adapter for "${mode}" in ComfyUI/models/ipadapter (` +
    (mode === 'face' ? 'ip-adapter-plus-face_sdxl_vit-h' : 'NOOB-IPA or ip-adapter-plus_sdxl_vit-h') + ')');
  const vith = /vith/.test(plain(file));
  const clip = find(options(info, 'CLIPVisionLoader', 'clip_name'), null, [vith ? VITH : BIGG], 'CLIP vision');
  if (!clip) throw new Error(`no CLIP vision model ${vith ? 'ViT-H' : 'ViT-bigG'} in ComfyUI/models/clip_vision (needed by ${file})`);
  return { file, clip };
}

// adds the preprocessor of a mode after the picture; returns the link to the map
function prepare(info, add, mode, picture, resolution, netName) {
  const run = (type, own) => add(make(info, type, { resolution, ...own }, AUX));
  const image = picture;
  if (mode === 'pose') return run('DWPreprocessor', { image, detect_hand: 'enable', detect_body: 'enable', detect_face: 'enable',
    bbox_detector: 'yolox_l.onnx', pose_estimator: 'dw-ll_ucoco_384.onnx',
    scale_stick_for_xinsr_cn: netName && !/noob/.test(plain(netName)) && /xinsir|union|promax/.test(plain(netName)) ? 'enable' : 'disable' });
  if (mode === 'scribble') return run('ScribblePreprocessor', { image: run('PiDiNetPreprocessor', { image, safe: 'enable' }) });
  if (mode === 'line_art') return run('LineArtPreprocessor', { image, coarse: 'disable' });
  if (mode === 'soft_edge') return run('AnyLineArtPreprocessor_aux', { image, merge_with_lineart: 'lineart_standard' });
  if (mode === 'canny') return info.CannyEdgePreprocessor ? run('CannyEdgePreprocessor', { image, low_threshold: 80, high_threshold: 200 })
    : add(make(info, 'Canny', { image, low_threshold: 0.3, high_threshold: 0.7 }));
  if (mode === 'depth') return run('DepthAnythingV2Preprocessor', { image, ckpt_name: 'depth_anything_v2_vitb.pth' });
  if (mode === 'normal') return run('BAE-NormalMapPreprocessor', { image });
  if (mode === 'segment') return run(/ade20k/.test(plain(netName || '')) ? 'OneFormer-ADE20K-SemSegPreprocessor' : 'OneFormer-COCO-SemSegPreprocessor', { image });
  if (mode === 'hands') return run('MeshGraphormer-DepthMapPreprocessor', { image, mask_type: 'based_on_depth', rand_seed: 1 });
  return picture;                                           // unblur, stencil: the picture itself
}

// numbers new nodes from "first" up and gives back the link to the first output
function adder(workflow, first) {
  let next = first;
  return node => { workflow[next] = node; return [String(next++), 0]; };
}
const resolutionFor = side => Math.min(2048, Math.max(512, Math.round(side / 64) * 64));

// puts the controls into the workflow; picture(name) -> { name, data (base64) }. Returns lines for the report
function apply(info, workflow, controls, picture, side) {
  let list = controls;
  if (typeof list === 'string') list = list.trim() ? JSON.parse(list) : [];
  if (list && !Array.isArray(list)) list = [list];
  if (!list?.length) return [];
  if (list.length > 5) throw new Error('at most 5 control pictures');
  if (!info.SoulChatLoadImage) throw new Error('copy comfy_nodes/soulchat_image.py of the chat into ComfyUI/custom_nodes and restart ComfyUI');
  const add = adder(workflow, 200), nets = [], adapters = [], report = [];
  const loaded = new Map();                                  // one loader per file
  const load = (type, input, file) => {
    if (!loaded.has(type + file)) loaded.set(type + file, add({ class_type: type, inputs: { [input]: file } }));
    return loaded.get(type + file);
  };
  for (const c of list) {
    const mode = String(c?.mode || '').toLowerCase().replace(/[ -]+/g, '_').replace('canny_edge', 'canny').replace('segmentation', 'segment');
    if (!MODES.includes(mode)) throw new Error(`unknown control mode "${c?.mode}". There are: ${MODES.join(', ')}`);
    const source = picture(c.image);
    let image = add({ class_type: 'SoulChatLoadImage', inputs: { data: source.data } });
    const kind = NET[mode] || ADAPT[mode];
    const strength = num(c.strength, kind.strength ?? 0.8, 0, 2), start = num(c.start, 0, 0, 1), end = num(c.end, 1, 0, 1);
    let used;
    if (NET[mode]) {
      const { file, union } = netFile(info, mode, c.model);
      used = file;
      if (PREPARED.includes(mode) && yes(c.preprocess, true)) image = prepare(info, add, mode, image, resolutionFor(side), file);
      else if (yes(c.invert, false)) image = add(make(info, 'ImageInvert', { image }));
      let net = load('ControlNetLoader', 'control_net_name', file);
      if (union) net = add(make(info, 'SetUnionControlNetType', { control_net: net, type: NET[mode].union }));
      nets.push({ net, image, strength, start, end });
    } else {
      const { file, clip } = adapterFiles(info, mode, c.model);
      used = file;
      adapters.push({ ipadapter: load('IPAdapterModelLoader', 'ipadapter_file', file), clip_vision: load('CLIPVisionLoader', 'clip_name', clip),
        image, weight: strength, weight_type: ADAPT[mode].type, start_at: start, end_at: end });
    }
    report.push(`${mode}: ${source.name}, strength ${strength}, ${start}-${end}${NET[mode] && PREPARED.includes(mode) && !yes(c.preprocess, true) ? ', ready map' : ''} (${used})`);
  }

  // every KSampler gets the same chain; equal inputs share it
  const done = new Map();
  const once = (key, build) => { if (!done.has(key)) done.set(key, build()); return done.get(key); };
  for (const { inputs } of Object.values(workflow).filter(n => n.class_type === 'KSampler')) {
    if (adapters.length) inputs.model = once('m' + inputs.model, () => adapters.reduce((model, a) =>
      add(make(info, 'IPAdapterAdvanced', { model, ...a, combine_embeds: 'concat', embeds_scaling: 'V only' })), inputs.model));
    if (nets.length) [inputs.positive, inputs.negative] = once(`c${inputs.positive}|${inputs.negative}`, () =>
      nets.reduce(([positive, negative], n) => {
        const [id] = add(make(info, 'ControlNetApplyAdvanced', { positive, negative, control_net: n.net, image: n.image,
          strength: n.strength, start_percent: n.start, end_percent: n.end, vae: ['1', 2] }));
        return [[id, 0], [id, 1]];
      }, [inputs.positive, inputs.negative]));
  }
  return report;
}

// a workflow that only makes the map of a mode (node 6 = the map)
function mapWorkflow(info, mode, data, side) {
  if (!PREPARED.includes(mode)) throw new Error('a map can be made for: ' + PREPARED.join(', '));
  if (!info.SoulChatLoadImage) throw new Error('copy comfy_nodes/soulchat_image.py of the chat into ComfyUI/custom_nodes and restart ComfyUI');
  const workflow = {}, add = adder(workflow, 200);
  const map = prepare(info, add, mode, add({ class_type: 'SoulChatLoadImage', inputs: { data } }), resolutionFor(side), '');
  workflow[6] = { class_type: 'ImageScaleBy', inputs: { image: map, upscale_method: 'nearest-exact', scale_by: 1 } };
  return workflow;
}

// for list_models: what is ready and what is missing
function status(info) {
  return MODES.map(mode => {
    try {
      const file = NET[mode] ? netFile(info, mode).file : adapterFiles(info, mode).file;
      if (PREPARED.includes(mode)) prepare(info, adder({}, 0), mode, ['0', 0], 512, file);
      return `${mode}: ready (${file})`;
    } catch (e) { return `${mode}: ${e.message}`; }
  }).join('\n');
}

module.exports = { SCHEMA, MODES, PREPARED, structural, apply, mapWorkflow, status };
