/* eslint-disable node/no-unsupported-features/node-builtins */
const fetch = global.fetch;                 // ← built-in fetch, no node-fetch
const { EventEmitter } = require('events');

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

function configure(cfg = {}) {
  baseUrl = resolveBaseUrl(cfg);
  agent = makeAgent(Number(cfg.ollama_timeout_sec ?? 0));
  return baseUrl;
}
function getBaseUrl()   { return baseUrl; }

/* ---------- helpers ---------- */
// function parseChatChunk(buf, ev) {
//   buf = buf.replace(/\r/g, '');
//   const lines = buf.split('\n');
//   let rest = lines.pop();
//   for (const ln of lines) {
//     if (!ln.startsWith('data:')) continue;
//     const p = ln.slice(5).trim();
//     if (p === '[DONE]') { ev.emit('end'); continue; }
//     try {
//       const j = JSON.parse(p);
//       const tok = j.choices?.[0]?.delta?.content;
//       if (tok) ev.emit('token', tok);
//     } catch {}
//   }
//   return rest;
// }
let inReason = false;      // whether a ```thoughts ... endthouts``` block is currently open
function parseChatChunk(buf, ev) {
  buf = buf.replace(/\r/g, '');
  const lines = buf.split('\n');
  let rest = lines.pop();

  for (const ln of lines) {
    if (!ln.startsWith('data:')) continue;
    const p = ln.slice(5).trim();
    if (p === '[DONE]') {
      if (inReason) {               // close it if it was left open
        ev.emit('token', '\nendthouts```\n');
        inReason = false;
      }
      ev.emit('end');
      continue;
    }

    try {
      const j = JSON.parse(p);
      const delta = j.choices?.[0]?.delta || {};

      const reasoning = delta.reasoning ?? delta.reasoning_content;   // ollama / llama.cpp, vLLM, DeepSeek API
      if (reasoning) {
        if (!inReason) {            // first reasoning chunk
          ev.emit('token', '```thoughts\n');
          inReason = true;
        }
        ev.emit('token', reasoning);
        continue;                   // don't mix reasoning with regular content
      }

      // reached regular content while reasoning was open — close the block
      if (inReason) {
        ev.emit('token', '\nendthouts```\n');
        inReason = false;
      }

      if (delta.content) ev.emit('token', delta.content);
    } catch { /* skip broken chunks */ }
  }
  return rest;
}

function parseGenerateChunk(buf, ev) {
  buf = buf.replace(/\r/g, '');
  const lines = buf.split('\n');
  let rest = lines.pop();
  for (const ln of lines) {
    if (!ln.trim()) continue;
    try {
      const j = JSON.parse(ln.trim());
      if (j.done) { ev.emit('end'); continue; }
      if (j.response) ev.emit('token', j.response);
    } catch {}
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
  let msg = (e && e.message) ? e.message : String(e);
  if (c) msg += ' — ' + [c.code, c.name !== 'Error' ? c.name : '', c.message].filter(Boolean).join(': ');
  return new Error(`${msg} (after ${Math.round((Date.now() - startedAt) / 1000)} s)`);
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
  return ac.signal;
}

/* --- helper for any endpoint --- */
function streamResponse(res, parser, ev) {
  // WHATWG-stream
  if (typeof res.body.getReader === 'function') {
    const reader = res.body.getReader();
    const dec = new TextDecoder(); let buf = '';
    (async () => {
      while (true) {
        const { value, done } = await reader.read();
        if (done || ev.aborted) break;
        const chunk = dec.decode(value, { stream: true });
        // LOG every chunk:
        //console.log('[ollama raw chunk]', chunk);
        buf += chunk;
        buf = parser(buf, ev);
      }
      if (!ev.aborted) ev.emit('end');
    })().catch(e => { if (!ev.aborted) ev.emit('error', explainError(e, ev.startedAt)); });
  } else {
    // Node-stream (.on)
    let buf = '';
    res.body.on('data', c => { buf += c.toString('utf8'); buf = parser(buf, ev); });
    res.body.on('end', () => ev.emit('end'));
    res.body.on('error', e => ev.emit('error', e));
  }
}

/* ---------- chat stream ---------- */
function askStream(model, prompt, temperature = 0.7, images = [], reasoning = 1) {
  const ev = new EventEmitter();
  inReason = false;                       // state must not leak over from the previous answer
  // if the stream was cut without [DONE] while a thoughts block is open — close it
  ev.on('end', () => {
    if (inReason) { inReason = false; ev.emit('token', '\nendthouts```\n'); }
  });
  const signal = makeAbortable(ev);
  const body = JSON.stringify({
    model, stream: true, temperature,
    messages: [{ role: 'user', content: prompt, images, reasoning: String(reasoning) }]
  });

  longFetch(baseUrl + '/v1/chat/completions', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body, signal
  })
    .then(checkOk)
    .then(res => streamResponse(res, parseChatChunk, ev))
    .catch(e  => { if (!ev.aborted) ev.emit('error', explainError(e, ev.startedAt)); });

  return ev;
}

/* ---------- generate stream ---------- */
function generateStream(model, prompt, temperature = 0.7, images = [], reasoning = 1) {
  const ev = new EventEmitter();
  const signal = makeAbortable(ev);
  const body = JSON.stringify({ model, prompt, images, temperature, stream: true, reasoning: String(reasoning) });

  longFetch(baseUrl + '/api/generate', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body, signal
  })
    .then(checkOk)
    .then(res => streamResponse(res, parseGenerateChunk, ev))
    .catch(e  => { if (!ev.aborted) ev.emit('error', explainError(e, ev.startedAt)); });

  return ev;
}

module.exports = { configure, getBaseUrl, resolveBaseUrl, isServerUp, ensureModel, askStream, generateStream };
