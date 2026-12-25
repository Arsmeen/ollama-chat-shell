/*
 * Optional log of the packets received from Ollama (config.json -> log_packets).
 * One JSON Lines file per request. A logging problem never breaks the chat.
 */
const fs = require('fs');
const path = require('path');

let enabled = false, dir = './packet_logs', maxFiles = 50;

function configure(cfg = {}) {
  enabled  = cfg.log_packets === true;
  dir      = cfg.log_dir || './packet_logs';
  maxFiles = Math.max(1, Number(cfg.log_max_files) || 50);
}

const NONE = { packet() {}, close() {} };

// the prompt (with the whole history) and the images are replaced by their size
function summary(body) {
  const size = s => `<${String(s ?? '').length} chars>`;
  const out = { ...body };
  if ('prompt' in out) out.prompt = size(out.prompt);
  if (out.images) out.images = out.images.map(size);
  if (out.messages) out.messages = out.messages.map(m =>
    ({ ...m, content: size(m.content), images: (m.images || []).map(size) }));
  return out;
}

function prune() {
  const files = fs.readdirSync(dir).filter(f => /^packets_.*\.jsonl$/.test(f)).sort();
  for (const f of files.slice(0, Math.max(0, files.length - maxFiles + 1))) fs.unlinkSync(path.join(dir, f));
}

function open(url, body) {
  if (!enabled) return NONE;
  try {
    fs.mkdirSync(dir, { recursive: true });
    prune();
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const file = fs.createWriteStream(path.join(dir, `packets_${stamp}.jsonl`), { flags: 'a' });
    file.on('error', e => console.warn('[packet-log]', e.message));
    const started = Date.now();
    let closed = false;
    const write = o => { if (!closed) file.write(JSON.stringify({ ms: Date.now() - started, ...o }) + '\n'); };
    write({ time: new Date().toISOString(), url, request: summary(body) });
    return {
      packet: data => write({ packet: data }),
      close(result) { if (closed) return; write({ result }); closed = true; file.end(); }
    };
  } catch (e) {
    console.warn('[packet-log]', e.message);
    return NONE;
  }
}

module.exports = { configure, open };
