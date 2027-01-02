/* eslint-disable node/no-unsupported-features/node-builtins */
const fetch = global.fetch;                 // ← built-in fetch, no node-fetch
const { EventEmitter } = require('events');
const packetLog = require('./packetlog.js');
const tools = require('./tools');

/* ---------- long requests without the 5 minute limit ----------
 * Node's built-in fetch gives up when the first byte of the answer does not arrive within
 * 300 s (headersTimeout). A huge prompt can take longer than that to process, and then the
 * request fails with "UND_ERR_HEADERS_TIMEOUT" although Ollama is still working.
 * The "undici" package lets us set the limit: config.json -> ollama_timeout_sec
 * (0 = no limit, the Cancel button stops a request anyway).
 */
let undici = null;
try { undici = require('undici'); }
catch { console.warn('[ollama] package "undici" is not installed (run npm install): the built-in fetch with its 5 minute limit is used'); }

let agent = null;
function makeAgent(sec) {
  const ms = Number.isFinite(sec) && sec > 0 ? sec * 1000 : 0;
  return undici ? new undici.Agent({ headersTimeout: ms, bodyTimeout: ms, connectTimeout: 30000 }) : null;
}
function longFetch(url, opts) {
  if (!undici) return fetch(url, opts);
  agent ??= makeAgent(0);
  return undici.fetch(url, { ...opts, dispatcher: agent });
}

/* ---------- server address ---------- */
const DEFAULT_HOST = '127.0.0.1';
const DEFAULT_PORT = 11434;
let baseUrl = `http://${DEFAULT_HOST}:${DEFAULT_PORT}`;     // no trailing slash

/*
 * Builds the server URL from config.json:
 *   "ollama_host": "192.168.1.50"                   (+ optional "ollama_port": 11434)
 *   "ollama_host": "192.168.1.50:11434"
 *   "ollama_host": "https://ollama.example.com"      (scheme given -> port only if ollama_port is set)
 *   "ollama_host": "http://host:8080/ollama"         (a path prefix behind a reverse proxy works too)
 * Missing or invalid values fall back to 127.0.0.1:11434.
 */
function resolveBaseUrl(cfg = {}) {
  const hostRaw = String(cfg.ollama_host ?? '').trim();
  const portRaw = cfg.ollama_port;
  const hasPort = portRaw !== undefined && portRaw !== null && String(portRaw).trim() !== '';
  try {
    const hasScheme = /^https?:\/\//i.test(hostRaw);
    const u = new URL(hasScheme ? hostRaw : 'http://' + (hostRaw || DEFAULT_HOST));
    if (hasPort) {
      const p = Number(portRaw);
      if (!Number.isInteger(p) || p < 1 || p > 65535) throw new Error('invalid ollama_port: ' + portRaw);
      u.port = String(p);
    } else if (!hasScheme && !u.port) {
      u.port = String(DEFAULT_PORT);
    }
    return (u.origin + u.pathname).replace(/\/+$/, '');
  } catch (e) {
    console.warn('[ollama] bad ollama_host/ollama_port in config.json (' + e.message + '), using ' +
                 DEFAULT_HOST + ':' + DEFAULT_PORT);
    return `http://${DEFAULT_HOST}:${DEFAULT_PORT}`;
  }
}

let pingSec = 10, pingFails = 3;

function configure(cfg = {}) {
  baseUrl = resolveBaseUrl(cfg);
  pingSec   = Number(cfg.ollama_ping_sec ?? 10);
  pingFails = Math.max(1, Math.floor(Number(cfg.ollama_ping_fails ?? 3)) || 3);
  agent = makeAgent(Number(cfg.ollama_timeout_sec ?? 0));
  if (Array.isArray(cfg.thought_levels)) thoughtLevels = cfg.thought_levels;
  keepAlive = parseKeepAlive(cfg.keep_alive);
  numCtx = Number(cfg.num_ctx) || 0;
  freeVram = cfg.free_vram_for_tools !== false;
  vramDelay = Math.max(0, Number(cfg.vram_delay_ms ?? 1000) || 0);
  vramProbe = cfg.vram_probe !== false;
  modelOptions = cfg.model_options || {};
  packetLog.configure(cfg);
  return baseUrl;
}
function getBaseUrl()   { return baseUrl; }

/* ---------- stream packets -> text ----------
 * Which packet fields are thoughts and which are the answer, and what is put around the
 * thoughts, is set in parser-rules.json -> "stream". The values below are used when that
 * section (or a part of it) is missing, e.g. in an older external parser-rules.json.
 */
const STREAM_DEFAULTS = {
  thoughtPaths: ['choices.0.delta.reasoning', 'choices.0.delta.reasoning_content', 'message.thinking', 'thinking'],
  textPaths:    ['choices.0.delta.content', 'message.content', 'response'],
  thoughtFlags: [],
  thoughtOpen:  '```thoughts\n',
  thoughtClose: '\nendthouts```\n'
};
let rules = STREAM_DEFAULTS;
function configureRules(parserRules) { rules = { ...STREAM_DEFAULTS, ...(parserRules?.stream || {}) }; }

const getPath = (obj, path) => String(path).split('.').reduce((o, k) => o?.[k], obj);
function firstString(obj, paths) {
  for (const p of paths) {
    const v = getPath(obj, p);
    if (typeof v === 'string' && v) return v;
  }
  return '';
}

// One per request: remembers whether a thoughts block is open.
function makeEmitter(ev) {
  let open = false, finished = false;
  let turn = { content: '', thinking: '', tool_calls: [] };   // one reply, needed to answer tool calls
  const close = () => { if (open) { open = false; ev.emit('token', rules.thoughtClose); } };
  return {
    takeTurn() { const t = turn; turn = { content: '', thinking: '', tool_calls: [] }; return t; },
    note(line) { close(); ev.emit('token', line); },
    packet(j) {
      turn.content  += j.message?.content || '';
      turn.thinking += j.message?.thinking || '';
      turn.tool_calls.push(...(j.message?.tool_calls || []));
      if (j.done) turn.stats = `${j.done_reason || '?'}, prompt ${j.prompt_eval_count ?? '?'} + reply ${j.eval_count ?? '?'} tokens`;
      let thought = firstString(j, rules.thoughtPaths);
      let text    = firstString(j, rules.textPaths);
      // a server that marks thoughts with a flag and sends them in the ordinary text field
      if (text && rules.thoughtFlags.some(f => getPath(j, f.path) === f.equals)) { thought += text; text = ''; }
      if (thought) {
        if (!open) { open = true; ev.emit('token', rules.thoughtOpen); }
        ev.emit('token', thought);
      }
      if (text) { close(); ev.emit('token', text); }   // one packet may carry both
    },
    finish() {
      if (finished) return;
      finished = true;
      close();                                         // the stream may be cut inside the thoughts
      ev.emit('end');
    }
  };
}

// /api/... sends plain JSON lines; SSE lines ("data: {...}") of /v1/... are accepted too
function parseChunk(buf, ev, out, log) {
  const lines = buf.split('\n');
  const rest = lines.pop();
  for (let ln of lines) {
    if (ev.aborted) break;
    ln = ln.trim();
    if (!ln) continue;
    if (ln.startsWith('data:')) ln = ln.slice(5).trim();
    if (ln === '[DONE]') { log.packet(ln); continue; }
    let j;
    try { j = JSON.parse(ln); } catch { log.packet(ln); continue; }
    log.packet(j);
    if (j.error) { ev.fail(new Error('Ollama: ' + (j.error.message || j.error))); break; }
    out.packet(j);
  }
  return rest;
}

/* ---------- server / model (plain HTTP API, works for a local and a remote server) ---------- */
async function isServerUp() {
  try {
    const res = await fetch(baseUrl + '/api/tags', { signal: AbortSignal.timeout(3000) });
    return res.ok;
  } catch {
    return false;
  }
}

async function hasModel(model) {
  const res = await fetch(baseUrl + '/api/tags', { signal: AbortSignal.timeout(10000) });
  if (!res.ok) throw new Error('HTTP ' + res.status + ' from ' + baseUrl + '/api/tags');
  const j = await res.json();
  return (j.models || []).some(m => String(m.name || m.model || '').includes(model));
}

// Downloads a model through /api/pull (progress is streamed as NDJSON). true = success.
async function pullModel(model) {
  const res = await longFetch(baseUrl + '/api/pull', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ model, stream: true })
  });
  if (!res.ok || !res.body) return false;

  const reader = res.body.getReader();
  const dec = new TextDecoder();
  let buf = '', ok = false;
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    const lines = buf.split('\n');
    buf = lines.pop();
    for (const ln of lines) {
      if (!ln.trim()) continue;
      let j; try { j = JSON.parse(ln); } catch { continue; }
      if (j.error) return false;                       // e.g. "pull model manifest: file does not exist"
      if (j.status === 'success') ok = true;
    }
  }
  return ok;
}

let pulling = null;                                    // one download at a time, repeated checks wait for it
async function ensureModel(model) {
  if (await hasModel(model)) return true;
  if (!pulling) pulling = pullModel(model).finally(() => { pulling = null; });
  if (!(await pulling)) return false;
  return hasModel(model);
}

// "TypeError: fetch failed" is only a wrapper: the real reason is in error.cause
// (ECONNREFUSED, UND_ERR_SOCKET "other side closed", UND_ERR_HEADERS_TIMEOUT, ...).
// Together with the time we waited it tells what happened: an instant failure = Ollama is down
// or crashed, ~60 s = a proxy gave up, ~300 s = the built-in 5 minute timeout for the first byte.
function explainError(e, startedAt) {
  const c = e && e.cause;
  const code = (c && c.code) || '';
  let msg = (e && e.message) ? e.message : String(e);
  if (c) msg += ' — ' + [c.code, c.name !== 'Error' ? c.name : '', c.message].filter(Boolean).join(': ');
  const sec = Math.round((Date.now() - startedAt) / 1000);

  // what it most likely means, in plain words
  let what = '';
  if (code === 'ECONNREFUSED')                                     what = 'Ollama is not running';
  else if (['UND_ERR_SOCKET', 'ECONNRESET', 'EPIPE'].includes(code)) what = 'Ollama process halted or closed the connection';
  else if (/TIMEOUT/.test(code))                                   what = 'Ollama did not answer in time';
  return new Error((what ? what + ' (' : '') + `${msg}, after ${sec} s` + (what ? ')' : ''));
}

// A non-2xx answer (wrong model name, proxy error, ...) must not end up as an empty reply
async function checkOk(res) {
  if (res.ok) return res;
  let body = '';
  try { body = (await res.text()).slice(0, 300); } catch {}
  throw new Error('HTTP ' + res.status + ' ' + res.statusText + (body ? ': ' + body : ''));
}

// Makes ev.abort() available: closes the HTTP connection (Ollama then stops generating)
// and silences everything the stream would still emit.
function makeAbortable(ev) {
  const ac = new AbortController();
  ev.aborted = false;
  ev.startedAt = Date.now();               // for explainError()
  ev.abort = () => { if (!ev.aborted) { ev.aborted = true; ac.abort(); } };
  // stops the request and reports an error that we have found ourselves (the stream itself is silent then)
  ev.fail  = err => { if (!ev.aborted) { ev.aborted = true; ac.abort(); ev.emit('error', err); } };
  return ac.signal;
}

/*
 * While a request is waiting for the answer, Ollama is pinged (GET /api/version) every
 * ollama_ping_sec seconds. If ollama_ping_fails pings in a row get no answer, the server
 * is frozen or unreachable (a killed process would have closed the connection by itself,
 * but a frozen process or a dropped network connection does not), and the request is stopped
 * instead of waiting forever. A server that is just busy with a long prompt still answers
 * pings, so slow replies are not affected. ollama_ping_sec = 0 switches the ping off.
 */
function watchServer(ev) {
  if (!(pingSec > 0)) return;
  let fails = 0, busy = false;
  const timeout = Math.max(200, Math.min(5000, pingSec * 500));

  const timer = setInterval(async () => {
    if (busy || ev.aborted) return;
    busy = true;
    try {
      const res = await fetch(baseUrl + '/api/version', { signal: AbortSignal.timeout(timeout) });
      if (res.status >= 500) throw new Error('HTTP ' + res.status);   // e.g. a proxy without a server behind it
      fails = 0;
    } catch {
      fails++;
      if (fails >= pingFails && !ev.aborted) {
        const s = Math.round(fails * pingSec);
        ev.fail(new Error(`Ollama process halted or closed: no answer to ${fails} pings in a row (about ${s} s)`));
      }
    } finally { busy = false; }
  }, pingSec * 1000);
  timer.unref?.();

  const stop = () => clearInterval(timer);       // the request is over, whatever the reason
  ev.once('end', stop);
  ev.once('error', stop);
  const abort = ev.abort;
  ev.abort = () => { stop(); abort(); };
}

/* ---------- thought level ---------- */
// index = value of the "ThoughtLv" list; null = send nothing, the model decides itself
let thoughtLevels = ['none', null, 'high'];

/* ---------- how long the model stays in memory after a request ---------- */
// "30m", "2h", a number of seconds, -1 = forever, 0 = unload at once; null = server's own setting
let keepAlive = null;
let numCtx = 0;                 // context size in tokens, 0 = Ollama's own setting
let freeVram = true;            // unload the chat model while a tool needs the video memory
let vramDelay = 1000;           // ms: a tool that fails sooner does not cost an unload
let vramProbe = true;           // first a trial run, the model is unloaded only if it does not fail
// for toolset.run(); null = the model is never unloaded
const freeFor = (model, signal) => freeVram ? { unload: () => unload(model, signal), delay: vramDelay, probe: vramProbe } : null;

// /api/ps names a model without a tag as "name:latest"
const fullName = n => /:[^/]*$/.test(String(n)) ? String(n) : n + ':latest';
// true / false = the model is in memory or not, null = the server does not answer
async function isLoaded(model) {
  try {
    const res = await fetch(baseUrl + '/api/ps', { signal: AbortSignal.timeout(3000) });
    if (!res.ok) return null;
    return ((await res.json()).models || []).some(m => [m.name, m.model].some(n => n && fullName(n) === fullName(model)));
  } catch { return null; }
}
// Loads the model without asking anything. The options must be those of the chat requests,
// otherwise Ollama would load it once more for the first message (e.g. another num_ctx).
async function load(model) {
  const body = { model, stream: false, options: { ...modelOptions, ...(numCtx && { num_ctx: numCtx }) } };
  if (keepAlive !== null) body.keep_alive = keepAlive || '5m';
  const res = await checkOk(await longFetch(baseUrl + '/api/generate',
    { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }));
  await res.text();
}

// Ollama unloads a model on an empty request with keep_alive 0; the next chat request loads it again
async function unload(model, signal) {
  const post = { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ model, keep_alive: 0 }), signal };
  try {
    await (await longFetch(baseUrl + '/api/generate', post)).text();
    for (let i = 0; i < 20; i++) {                              // unloading takes a moment
      const ps = await (await longFetch(baseUrl + '/api/ps', { signal })).json();
      if (!ps.models?.some(m => [m.name, m.model].some(n => n && fullName(n) === fullName(model)))) return;
      await new Promise(r => setTimeout(r, 500));
    }
  } catch (e) { console.warn('[ollama] unload:', e.message); }
}
let modelOptions = {};          // any other Ollama options: repeat_penalty, num_predict, ...
function parseKeepAlive(v) {
  const s = String(v ?? '').trim();
  if (!s) return null;
  return /^-?\d+$/.test(s) ? Number(s) : s;      // Ollama reads a string only with a unit ("5m")
}

function setThink(body, reasoning) {
  const level = thoughtLevels[reasoning];
  if (level != null) body.think = level === 'none' ? false : level;
}

/* ---------- request + stream (both endpoints) ---------- */
async function readStream(res, ev, out, log) {
  const reader = res.body.getReader();
  const dec = new TextDecoder();
  let buf = '';
  while (true) {
    const { value, done } = await reader.read();
    if (done || ev.aborted) break;
    buf += dec.decode(value, { stream: true });
    buf = parseChunk(buf, ev, out, log);
  }
  if (ev.aborted) return;
  parseChunk(buf + dec.decode() + '\n', ev, out, log);   // a last line without a line break
}

const TOOL_HINT = 'You have real tools. For the current date or time, news, web pages and other facts that may have changed, ' +
  'call a tool before answering, even if not asked to. Never invent a tool result: writing a call as text does nothing. ' +
  'Earlier replies in the history do not show the calls that were made for them. If a tool fails, say so.';

function startStream(url, body) {
  if (keepAlive !== null) body.keep_alive = keepAlive;
  body.options = { ...body.options, ...modelOptions, ...(numCtx && { num_ctx: numCtx }) };
  let toolset = null;
  async function addTools() {
    if (!body.messages) return;                                   // tools need /api/chat
    await tools.ready();
    toolset = tools.load();
    if (!toolset.list.length) return;
    body.tools = toolset.list;
    // our own "tool was called" lines must not reach the model: it starts typing them instead of calling
    for (const m of body.messages) m.content = m.content.replace(/`(🔧|⚠️|📄|🖼)[^`\n]*`\n?/g, '');
    body.messages.unshift({ role: 'system', content: TOOL_HINT + toolset.hint });
  }
  const ev = new EventEmitter();
  const signal = makeAbortable(ev);
  watchServer(ev);
  let log = { packet() {}, close() {} };
  ev.once('end',   () => log.close('end'));
  ev.once('error', e => log.close('error: ' + e.message));
  const abort = ev.abort;
  ev.abort = () => { abort(); log.close('cancelled'); };
  const out = makeEmitter(ev);

  const post = () => longFetch(url, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal
  });
  // a model without tools or thinking rejects the parameter: repeat the request without it
  async function request() {
    let res = await post();
    while (res.status === 400) {
      const why = await res.text();
      log.packet({ http_status: 400, body: why });
      if (body.tools && /tools/i.test(why)) { delete body.tools; out.note('`⚠️ this model has no tool support`\n'); }
      else if ('think' in body && /think|reasoning/i.test(why)) delete body.think;
      else throw new Error('HTTP 400: ' + why.slice(0, 300));
      res = await post();
    }
    await checkOk(res);
    return res;
  }

  (async () => {
    await addTools();
    if (ev.aborted) return;
    log = packetLog.open(url, body);
    let retries = 2, lastCalls = '', repeats = 0;
    const think = body.think;                                   // the person's thought level
    const restoreThink = () => { if (think === undefined) delete body.think; else body.think = think; };
    for (let step = 1; ; step++) {
      await readStream(await request(), ev, out, log);
      const turn = out.takeTurn();
      const { stats, ...reply } = turn;
      if (ev.aborted) break;
      // say why a reply ends early instead of just stopping
      if (/^length/.test(stats || '')) {
        const used = (stats.match(/\d+(?= \+ reply)|\d+(?= tokens)/g) || []).reduce((a, n) => a + Number(n), 0);
        out.note(numCtx && used >= numCtx - 16
          ? `\n\`⚠️ the context is full (num_ctx ${numCtx}): clear the chat, or raise num_ctx\`\n`
          : `\n\`⚠️ the reply was cut by the length limit (${stats})\`\n`);
      }
      // gemma4 and others sometimes only think about a call and stop: ask again
      const typed = /^`?🔧 [\w-]+ \{/m.test(reply.content);            // a call written as text: nothing was run
      if (toolset?.list.length && !reply.tool_calls.length && (typed || !reply.content.trim())) {
        // cut by num_predict (too long thinking): ask again without thinking; a full context cannot be retried
        const cut = /^length/.test(stats || '');
        const used = (/prompt (\d+) \+ reply (\d+)/.exec(stats || '') || []).slice(1).reduce((a, n) => a + Number(n), 0);
        const again = retries-- > 0 && !(numCtx && used >= numCtx - 16);
        if (again && cut) body.think = false;
        out.note(`\n\`⚠️ ${typed ? 'the call above is only text, no tool was run' : 'no answer and no tool call'} (${stats || 'stream cut'})${again ? ', asking again' : ''}\`\n`);
        if (!again) break;
        body.messages.push({ role: 'assistant', content: '', thinking: reply.thinking },
          { role: 'user', content: cut
            ? 'Your reply was too long and was cut. Do not deliberate: make the next tool call now, for a small part of the work (a few files at most).'
            : 'You stopped without an answer. If you need a tool, emit the tool call now; otherwise answer.' });
        if (cut) delete body.messages.at(-2).thinking;          // the long thoughts are not sent back
        continue;
      }
      if (!reply.tool_calls.length || !body.tools) break;
      retries = 3;                              // the limit is for failures in a row, not per reply
      restoreThink();
      // a long job must not fill the context: forget old tool results and old thoughts
      const used = Number(/prompt (\d+)/.exec(stats || '')?.[1]) || 0;
      if (numCtx && used > numCtx * 0.7) {
        body.messages.filter(m => m.role === 'tool').slice(0, -4).forEach(m => { m.content = '[old result removed to save context]'; });
        body.messages.filter(m => m.thinking).slice(0, -2).forEach(m => { delete m.thinking; });
        log.packet({ compacted: true, prompt_tokens: used });
      }
      body.messages.push({ role: 'assistant', ...reply });
      const images = [];                     // pictures the tools want the model to see
      for (const call of turn.tool_calls) {
        const { name, arguments: args } = call.function;
        out.note(`\n\`🔧 ${name} ${JSON.stringify(args || {}).replace(/`/g, "'").slice(0, 200)}\`\n`);
        const shown = [];                      // prompts and settings for the person, not for the model
        // pictures and tracks of an MCP tool are shown in the chat, each one once: a series sends them
        // one by one as they are ready ("_" is encoded so markdown leaves it alone)
        const listed = new Set();
        const showFiles = text => {
          if (!name.includes('__') || ev.aborted) return;
          for (const url of text.match(/https?:\/\/[^\s),]+\/view\?[^\s),]+|chat-image:[\w.%-]+|chat-audio:[\w.%-]+/g) || []) {
            if (listed.has(url)) continue;
            listed.add(url);
            out.note(`\`${url.startsWith('chat-audio:') ? '🎵' : '🖼'} ${url.replace(/_/g, '%5F')}\`\n`);
          }
        };
        const result = await toolset.run(name, args, signal, images, shown, freeFor(body.model, signal), showFiles);
        if (ev.aborted) return;
        if (result.startsWith('Error:')) out.note(`\`⚠️ ${result.replace(/`/g, "'")}\`\n`);
        for (const block of shown) out.note(block);
        showFiles(result);
        log.packet({ tool: name, result_chars: result.length, start: result.slice(0, 200) });
        body.messages.push({ role: 'tool', tool_name: name, content: result });
      }
      if (images.length) {
        body.messages.forEach(m => { if (m.fromTool) delete m.images; });      // only the newest, to save context
        body.messages.push({ role: 'user', content: 'The pictures from the tools, in order.', images, fromTool: true });
      }
      // exactly the same calls again and again: the model is stuck, whatever the step limit is
      const calls = JSON.stringify(reply.tool_calls.map(c => [c.function.name, c.function.arguments]));
      repeats = calls === lastCalls ? repeats + 1 : 1;
      lastCalls = calls;
      const stuck = repeats >= 5;
      if (stuck || step === toolset.maxSteps) {                          // last round: answer with what is there
        delete body.tools;
        out.note(`\n\`⚠️ ${stuck ? 'the same call was repeated 5 times' : `tool step limit reached (max_steps ${step})`}. Write "continue" to go on\`\n`);
        body.messages.push({ role: 'user', content: (stuck ? 'You keep repeating the same call' : 'The tool step limit is reached') + ', no more tools in this reply. ' +
          'Say in the language of the conversation what is done and what is left.' });
      }
    }
    if (!ev.aborted) out.finish();
  })().catch(e => { if (!ev.aborted) ev.emit('error', explainError(e, ev.startedAt)); });

  return ev;
}

/* ---------- chat stream ---------- */
function askStream(model, prompt, temperature = 0.7, images = [], reasoning = 1) {
  const body = { model, stream: true, messages: [{ role: 'user', content: prompt, images }], options: { temperature } };
  setThink(body, reasoning);
  return startStream(baseUrl + '/api/chat', body);
}

/* ---------- generate stream ---------- */
function generateStream(model, prompt, temperature = 0.7, images = [], reasoning = 1) {
  const body = { model, prompt, images, stream: true, options: { temperature } };
  setThink(body, reasoning);
  return startStream(baseUrl + '/api/generate', body);
}

module.exports = { configure, configureRules, getBaseUrl, resolveBaseUrl, isServerUp, ensureModel, askStream, generateStream, isLoaded, load, unload, freeFor };
